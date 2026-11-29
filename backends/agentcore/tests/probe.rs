use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_agentcore::probe::{
    GatewayClient, GatewayReply, Probe, ProbeConfig, ProbeError, ProbeInput,
    run_token_from_headers,
};
use http::{HeaderMap, HeaderValue};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
struct FakeGateway {
    calls: Arc<Mutex<Vec<(String, Value)>>>,
}

impl GatewayClient for FakeGateway {
    async fn send(&self, token: &str, request: Value) -> Result<GatewayReply, ProbeError> {
        self.calls
            .lock()
            .expect("calls")
            .push((token.to_owned(), request.clone()));
        let body = match (
            request.get("method").and_then(Value::as_str),
            request.pointer("/params/name").and_then(Value::as_str),
        ) {
            (Some("tools/list"), _) => json!({
                "jsonrpc": "2.0",
                "id": 1,
                "result": { "tools": [] }
            }),
            (Some("tools/call"), Some("configured-target___allowed")) => json!({
                "jsonrpc": "2.0",
                "id": 2,
                "result": { "called": true }
            }),
            (Some("tools/call"), Some("configured-target___refused")) => json!({
                "jsonrpc": "2.0",
                "id": 3,
                "error": { "code": -32001, "message": "This tool call is not authorized." }
            }),
            _ => return Err(ProbeError::Gateway),
        };
        Ok(GatewayReply { status: 200, body })
    }
}

fn token() -> String {
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256","typ":"JWT"}"#);
    let payload =
        URL_SAFE_NO_PAD.encode(json!({ "run": "run-1", "envelope": "envelope-1" }).to_string());
    format!("{header}.{payload}.test-signature")
}

fn probe(gateway: FakeGateway) -> Probe<FakeGateway> {
    Probe::new(
        ProbeConfig::new(
            "https://gateway.example.invalid",
            "configured-target___allowed",
            "configured-target___refused",
        )
        .expect("valid probe configuration"),
        gateway,
    )
}

fn input() -> ProbeInput {
    serde_json::from_value(json!({
        "attemptId": "attempt-1",
        "policySnapshotRef": { "id": "policy-1" }
    }))
    .expect("valid probe input")
}

#[tokio::test]
async fn calls_configured_tools_in_order_and_returns_ordered_run_events() {
    let gateway = FakeGateway::default();
    let observed = gateway.calls.clone();

    let batch = probe(gateway)
        .run(
            &token(),
            input(),
        )
        .await
        .expect("probe completes");

    let calls = observed.lock().expect("calls");
    assert_eq!(calls.len(), 3);
    assert!(calls.iter().all(|(seen, _)| seen == &token()));
    assert_eq!(calls[0].1.pointer("/method"), Some(&json!("tools/list")));
    assert_eq!(
        calls[1].1.pointer("/params/name"),
        Some(&json!("configured-target___allowed"))
    );
    assert_eq!(
        calls[2].1.pointer("/params/name"),
        Some(&json!("configured-target___refused"))
    );
    assert_eq!(batch.pointer("/attemptId"), Some(&json!("attempt-1")));
    assert_eq!(batch.pointer("/events/0/eventType"), Some(&json!("step")));
    assert_eq!(
        batch.pointer("/events/0/payload/phase"),
        Some(&json!("completed"))
    );
    assert_eq!(
        batch.pointer("/events/1/payload/toolName"),
        Some(&json!("configured-target___allowed"))
    );
    assert_eq!(
        batch.pointer("/events/1/payload/decision/effect"),
        Some(&json!("allow"))
    );
    assert_eq!(
        batch.pointer("/events/1/payload/outcome/status"),
        Some(&json!("succeeded"))
    );
    assert_eq!(
        batch.pointer("/events/2/payload/toolName"),
        Some(&json!("configured-target___refused"))
    );
    assert_eq!(
        batch.pointer("/events/2/payload/decision/effect"),
        Some(&json!("deny"))
    );
    assert_eq!(
        batch.pointer("/events/2/payload/outcome/status"),
        Some(&json!("notExecuted"))
    );
    assert_eq!(
        batch.pointer("/events/2/payload/decision/policySnapshotRef/id"),
        Some(&json!("policy-1"))
    );
}

#[test]
fn reads_the_exact_runtime_handoff_header() {
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-amzn-bedrock-agentcore-runtime-custom-run-token",
        HeaderValue::from_static("run-token"),
    );

    assert_eq!(run_token_from_headers(&headers), "run-token");
}

#[tokio::test]
async fn refuses_a_missing_handoff_token_before_any_gateway_call() {
    let gateway = FakeGateway::default();
    let observed = gateway.calls.clone();

    let result = probe(gateway)
        .run(
            "",
            input(),
        )
        .await;

    assert_eq!(result, Err(ProbeError::InvalidRunToken));
    assert!(observed.lock().expect("calls").is_empty());
}

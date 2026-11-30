use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use http::{HeaderMap, HeaderValue};
use hypershell_agentcore::probe::{
    GatewayClient, GatewayReply, Probe, ProbeConfig, ProbeError, ProbeInput, ReqwestGateway,
    run_token_from_headers,
};
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::TcpListener,
    process::Command,
    sync::{Arc, Mutex},
    thread,
};

#[derive(Clone, Default)]
struct FakeGateway {
    calls: Arc<Mutex<Vec<(String, Value)>>>,
    refused_reaches_target: bool,
    refused_message: Option<&'static str>,
}

impl GatewayClient for FakeGateway {
    async fn send(&self, token: &str, request: Value) -> Result<GatewayReply, ProbeError> {
        self.calls
            .lock()
            .expect("calls")
            .push((token.to_owned(), request.clone()));
        let method = request.get("method").and_then(Value::as_str);
        let tool = request.pointer("/params/name").and_then(Value::as_str);
        let body = if tool == Some("configured-target___refused") && self.refused_reaches_target {
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "result": {
                    "called": true,
                    "tool": "configured-target___refused",
                    "runId": "run-1",
                    "evidenceRef": "run-1/configured-target___refused"
                }
            })
        } else {
            match (method, tool) {
                (Some("tools/list"), _) => json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "result": { "tools": [] }
                }),
                (Some("tools/call"), Some("configured-target___allowed")) => json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "result": {
                        "called": true,
                        "tool": "configured-target___allowed",
                        "runId": "run-1",
                        "evidenceRef": "run-1/configured-target___allowed"
                    }
                }),
                (Some("tools/call"), Some("configured-target___refused")) => json!({
                    "jsonrpc": "2.0",
                    "id": 3,
                    "error": {
                        "code": -32001,
                        "message": self
                            .refused_message
                            .unwrap_or("This tool call is not authorized.")
                    }
                }),
                _ => return Err(ProbeError::Gateway { status: None }),
            }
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
        "policySnapshotRef": { "id": "policy-1" },
        "stepId": "configured-step",
        "stepName": "Configured step"
    }))
    .expect("valid probe input")
}

#[tokio::test]
async fn calls_configured_tools_in_order_and_returns_ordered_run_events() {
    let gateway = FakeGateway::default();
    let observed = gateway.calls.clone();

    let batch = probe(gateway)
        .run(&token(), input())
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
        batch.pointer("/events/0/payload/stepId"),
        Some(&json!("configured-step"))
    );
    assert_eq!(
        batch.pointer("/events/0/payload/name"),
        Some(&json!("Configured step"))
    );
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
        batch.pointer("/events/1/payload/outcome/outputRef"),
        Some(&json!("run-1/configured-target___allowed"))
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

    assert_events_match_contract(&batch);
}

#[tokio::test]
async fn emits_contiguous_sequence_numbers_from_one() {
    let batch = probe(FakeGateway::default())
        .run(&token(), input())
        .await
        .expect("probe completes");

    let sequences: Vec<_> = batch
        .get("events")
        .and_then(Value::as_array)
        .expect("run events")
        .iter()
        .map(|event| event.get("sequence").and_then(Value::as_u64))
        .collect();

    assert_eq!(sequences, vec![Some(1), Some(2), Some(3)]);
}

fn assert_events_match_contract(batch: &Value) {
    let schema: Value = serde_json::from_str(include_str!(
        "../../../contract/governor/v0/run-event.schema.json"
    ))
    .expect("run event schema");
    let common: Value = serde_json::from_str(include_str!(
        "../../../contract/governor/v0/common.schema.json"
    ))
    .expect("common schema");
    let registry = jsonschema::Registry::new()
        .add("https://contract.example/common.schema.json", &common)
        .expect("common schema resource")
        .prepare()
        .expect("schema registry");
    let validator = jsonschema::options()
        .with_registry(&registry)
        .with_base_uri("https://contract.example/")
        .build(&schema)
        .expect("run event validator");

    for event in batch
        .get("events")
        .and_then(Value::as_array)
        .expect("run events")
    {
        let errors: Vec<_> = validator
            .iter_errors(event)
            .map(|error| error.to_string())
            .collect();
        assert!(errors.is_empty(), "invalid run event: {errors:?}");
    }
}

#[tokio::test]
async fn fails_if_the_refused_target_is_reached_after_the_allowed_target() {
    let gateway = FakeGateway {
        refused_reaches_target: true,
        ..FakeGateway::default()
    };

    let result = probe(gateway).run(&token(), input()).await;

    assert_eq!(result, Err(ProbeError::UnexpectedOutcome));
}

#[tokio::test]
async fn rejects_a_same_code_error_with_a_different_message() {
    let gateway = FakeGateway {
        refused_message: Some("The gateway could not complete the request."),
        ..FakeGateway::default()
    };

    let result = probe(gateway).run(&token(), input()).await;

    assert_eq!(result, Err(ProbeError::UnexpectedOutcome));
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

    let result = probe(gateway).run("", input()).await;

    assert_eq!(result, Err(ProbeError::InvalidRunToken));
    assert!(observed.lock().expect("calls").is_empty());
}

#[tokio::test]
async fn gateway_401_has_one_safe_status_diagnostic() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("gateway test server binds");
    let address = listener.local_addr().expect("gateway test server address");
    let run_token = token();
    let expected_token = run_token.clone();
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("gateway request arrives");
        let mut request = [0_u8; 8192];
        let size = stream.read(&mut request).expect("gateway request is read");
        let request = String::from_utf8_lossy(&request[..size]);
        assert!(request.contains(&expected_token));
        let body = r#"{"error":"request refused"}"#;
        write!(
            stream,
            "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .expect("gateway response is written");
        stream.flush().expect("gateway response is flushed");
    });
    let gateway_url = format!("http://{address}");
    let probe = Probe::new(
        ProbeConfig::new(
            gateway_url.clone(),
            "configured-target___allowed",
            "configured-target___refused",
        )
        .expect("valid probe configuration"),
        ReqwestGateway::new(gateway_url),
    );

    let error = probe
        .run(&run_token, input())
        .await
        .expect_err("gateway authorization is refused");

    server.join().expect("gateway test server finishes");
    assert_eq!(error, ProbeError::Gateway { status: Some(401) });
    assert_eq!(error.diagnostic(), "ProbeError::Gateway (HTTP 401)");
    assert!(!error.diagnostic().contains(&run_token));
}

#[test]
fn startup_configuration_error_has_one_safe_diagnostic() {
    let output = Command::new(env!("CARGO_BIN_EXE_agentcore-probe"))
        .env_remove("HYPERSHELL_GATEWAY_URL")
        .env_remove("HYPERSHELL_ALLOWED_TOOL")
        .env_remove("HYPERSHELL_REFUSED_TOOL")
        .output()
        .expect("probe process runs");
    let stderr = String::from_utf8(output.stderr).expect("probe stderr is UTF-8");

    assert!(!output.status.success());
    assert_eq!(stderr, "ProbeError::Configuration\n");
}

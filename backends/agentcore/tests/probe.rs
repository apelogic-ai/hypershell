use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use http::{HeaderMap, HeaderValue};
use hypershell_agentcore::probe::{
    GatewayClient, GatewayReply, Probe, ProbeConfig, ProbeDelay, ProbeError, ProbeInput,
    ReqwestGateway, RunTokenRefusal, run_token_from_headers, runtime_handoff_evidence,
};
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{Arc, Mutex},
    thread,
};

#[derive(Clone, Default)]
struct FakeGateway {
    calls: Arc<Mutex<Vec<(String, Value)>>>,
    allowed_is_error: bool,
    refused_reaches_target: bool,
    refused_message: Option<&'static str>,
    refuse_allowed_from_call: Option<usize>,
}

impl GatewayClient for FakeGateway {
    async fn send(&self, token: &str, request: Value) -> Result<GatewayReply, ProbeError> {
        let allowed_call_number = {
            let mut calls = self.calls.lock().expect("calls");
            calls.push((token.to_owned(), request.clone()));
            calls
                .iter()
                .filter(|(_, call)| {
                    call.pointer("/params/name").and_then(Value::as_str)
                        == Some("configured-target___allowed")
                })
                .count()
        };
        let method = request.get("method").and_then(Value::as_str);
        let tool = request.pointer("/params/name").and_then(Value::as_str);
        let body = if tool == Some("configured-target___allowed")
            && self
                .refuse_allowed_from_call
                .is_some_and(|first| allowed_call_number >= first)
        {
            json!({
                "jsonrpc": "2.0",
                "id": request.get("id"),
                "error": {
                    "code": -32001,
                    "message": "This tool call is not authorized."
                }
            })
        } else if tool == Some("configured-target___refused") && self.refused_reaches_target {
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
                        "isError": self.allowed_is_error,
                        "content": [{
                            "type": "text",
                            "text": r#"{"called":true,"evidenceRef":"run-1/configured-target___allowed","runId":"run-1","tool":"configured-target___allowed"}"#
                        }]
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

#[derive(Clone, Default)]
struct ImmediateDelay {
    sleeps: Arc<Mutex<Vec<u64>>>,
}

impl ProbeDelay for ImmediateDelay {
    async fn sleep(&self, seconds: u64) {
        self.sleeps.lock().expect("sleeps").push(seconds);
    }
}

fn token() -> String {
    token_with_payload(json!({ "run": "run-1", "authority": "sha256:authority" }))
}

fn token_with_payload(payload: Value) -> String {
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256","typ":"JWT"}"#);
    let payload = URL_SAFE_NO_PAD.encode(payload.to_string());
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

fn repeating_input() -> ProbeInput {
    serde_json::from_value(json!({
        "attemptId": "attempt-1",
        "policySnapshotRef": { "id": "policy-1" },
        "stepId": "configured-step",
        "stepName": "Configured step",
        "repeatedCall": {
            "toolName": "configured-target___allowed",
            "intervalSeconds": 2,
            "durationSeconds": 20
        }
    }))
    .expect("valid repeating probe input")
}

#[tokio::test]
async fn stops_repeating_after_the_first_refused_result() {
    let gateway = FakeGateway {
        refuse_allowed_from_call: Some(3),
        ..FakeGateway::default()
    };
    let observed = gateway.calls.clone();
    let delay = ImmediateDelay::default();
    let sleeps = delay.sleeps.clone();
    let probe = Probe::with_delay(
        ProbeConfig::new(
            "https://gateway.example.invalid",
            "configured-target___allowed",
            "configured-target___refused",
        )
        .expect("valid probe configuration"),
        gateway,
        delay,
    );

    let result = probe
        .run(&token(), repeating_input())
        .await
        .expect("repeating probe completes");

    let calls = observed.lock().expect("calls");
    assert_eq!(calls.len(), 3);
    assert!(calls.iter().all(|(_, call)| {
        call.pointer("/params/name") == Some(&json!("configured-target___allowed"))
    }));
    assert_eq!(*sleeps.lock().expect("sleeps"), vec![2, 2]);
    assert_eq!(
        result.pointer("/calls/0"),
        Some(&json!({
            "sequence": 1,
            "toolName": "configured-target___allowed",
            "decision": "allowed"
        }))
    );
    assert_eq!(result.pointer("/calls/1/decision"), Some(&json!("allowed")));
    assert_eq!(result.pointer("/calls/2/decision"), Some(&json!("refused")));
}

#[tokio::test]
async fn refuses_a_zero_repeating_interval_before_calling_the_gateway() {
    let gateway = FakeGateway::default();
    let observed = gateway.calls.clone();
    let mut value = serde_json::to_value(repeating_input()).expect("probe input JSON");
    value["repeatedCall"]["intervalSeconds"] = json!(0);
    let input = serde_json::from_value(value).expect("input shape");

    let result = probe(gateway).run(&token(), input).await;

    assert_eq!(result, Err(ProbeError::Input));
    assert!(observed.lock().expect("calls").is_empty());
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
async fn rejects_a_wrapped_target_error() {
    let gateway = FakeGateway {
        allowed_is_error: true,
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

#[test]
fn records_only_safe_runtime_handoff_evidence() {
    let run_token = token();
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-amzn-bedrock-agentcore-runtime-custom-run-token",
        HeaderValue::from_str(&run_token).expect("run token header"),
    );
    headers.insert(
        "x-amzn-bedrock-agentcore-runtime-session-id",
        HeaderValue::from_static("provider-session"),
    );

    let evidence = runtime_handoff_evidence(&headers);

    assert_eq!(
        evidence,
        json!({
            "event": "runtimeAdmissionHandoff",
            "allowlistedHeaderNames": [
                "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token"
            ],
            "launcherSubjectPresent": false,
            "runClaimMatchesRuntimeSession": false
        })
    );
    let serialized = evidence.to_string();
    assert!(!serialized.contains(&run_token));
    assert!(!serialized.contains("provider-session"));
}

#[test]
fn runtime_handoff_evidence_reports_missing_and_mismatched_inputs() {
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-amzn-bedrock-agentcore-runtime-session-id",
        HeaderValue::from_static("provider-session"),
    );

    assert_eq!(
        runtime_handoff_evidence(&headers),
        json!({
            "event": "runtimeAdmissionHandoff",
            "allowlistedHeaderNames": [],
            "launcherSubjectPresent": false,
            "runClaimMatchesRuntimeSession": false
        })
    );
}

#[test]
fn runtime_handoff_reads_a_complete_launcher_subject_from_the_token() {
    let run_token = token_with_payload(json!({
        "run": "run-1",
        "authority": "sha256:authority",
        "agent": "agent-token",
        "harness": "harness-token"
    }));
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-amzn-bedrock-agentcore-runtime-custom-run-token",
        HeaderValue::from_str(&run_token).expect("run token header"),
    );

    let evidence = runtime_handoff_evidence(&headers);

    assert_eq!(evidence["launcherSubjectPresent"], true);
    assert!(!evidence.to_string().contains("agent-token"));
    assert!(!evidence.to_string().contains("harness-token"));
}

#[tokio::test]
async fn refuses_a_missing_handoff_token_before_any_gateway_call() {
    let gateway = FakeGateway::default();
    let observed = gateway.calls.clone();

    let error = probe(gateway)
        .run("", input())
        .await
        .expect_err("empty run token is refused");

    assert_eq!(
        error,
        ProbeError::InvalidRunToken {
            reason: RunTokenRefusal::Empty,
        }
    );
    assert_eq!(error.diagnostic(), "ProbeError::InvalidRunToken (empty)");
    assert!(observed.lock().expect("calls").is_empty());
}

#[tokio::test]
async fn names_the_failed_run_token_check_without_logging_the_token() {
    let cases = [
        (
            "not-a-token".to_owned(),
            RunTokenRefusal::Malformed,
            "ProbeError::InvalidRunToken (malformed)",
        ),
        (
            "test-header.e30.".to_owned(),
            RunTokenRefusal::Malformed,
            "ProbeError::InvalidRunToken (malformed)",
        ),
        (
            token_with_payload(json!({ "authority": "sha256:authority" })),
            RunTokenRefusal::MissingRunClaim,
            "ProbeError::InvalidRunToken (missing run claim)",
        ),
        (
            token_with_payload(json!({ "run": "run-1" })),
            RunTokenRefusal::MissingAuthorityClaim,
            "ProbeError::InvalidRunToken (missing authority claim)",
        ),
        (
            token_with_payload(json!({
                "run": "run-1",
                "authority": "sha256:authority",
                "agent": "agent-token"
            })),
            RunTokenRefusal::IncompleteLauncherSubject,
            "ProbeError::InvalidRunToken (incomplete launcher subject)",
        ),
    ];

    for (run_token, reason, expected_diagnostic) in cases {
        let gateway = FakeGateway::default();
        let observed = gateway.calls.clone();
        let error = probe(gateway)
            .run(&run_token, input())
            .await
            .expect_err("invalid run token is refused");

        assert_eq!(error, ProbeError::InvalidRunToken { reason });
        assert_eq!(error.diagnostic(), expected_diagnostic);
        assert!(!error.diagnostic().contains(&run_token));
        assert!(observed.lock().expect("calls").is_empty());
    }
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

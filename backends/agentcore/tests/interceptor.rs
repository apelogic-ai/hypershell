use aws_lc_rs::{
    encoding::{AsDer, PublicKeyX509Der},
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_agentcore::interceptor::{
    AuthorityStore, CallRecorder, HeldRunAuthority, Interceptor, RECORD_TIMEOUT, StoreError,
    ToolVerdict, ToolVerdictEffect,
};
use hypershell_agentcore::run_status::RunState;
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

const KEY_ID: &str = "run-token-key";
const ISSUER: &str = "https://issuer.example.invalid";
const AUDIENCE: &str = "tool-gateway-audience";
const GRANT_DIGEST: &str = "sha256:grant-example";
const RUNTIME_ARN: &str =
    "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/runtime-example";
const OTHER_RUNTIME_ARN: &str =
    "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/other-runtime";

#[derive(Clone)]
struct MemoryStore(Option<HeldRunAuthority>);

impl AuthorityStore for MemoryStore {
    async fn held_authority(&self, _run_id: &str) -> Result<Option<HeldRunAuthority>, StoreError> {
        Ok(self.0.clone())
    }
}

fn stored(grant_digest: &str) -> HeldRunAuthority {
    stored_in_state(grant_digest, RunState::Admitted)
}

fn stored_in_state(grant_digest: &str, state: RunState) -> HeldRunAuthority {
    HeldRunAuthority {
        grant_digest: grant_digest.to_owned(),
        runtime_arn: RUNTIME_ARN.to_owned(),
        caller_principal: "arn:aws:iam::123456789012:role/runtime-caller".to_owned(),
        agent_id: None,
        harness_id: None,
        state,
        created_at: 1_800_000_000,
        updated_at: 1_800_000_000,
        expires_at: i64::MAX,
        allowed_tools: vec!["allowed-tool".to_owned()],
    }
}

#[derive(Clone)]
struct ObservedStore(Arc<Mutex<HeldRunAuthority>>);

impl AuthorityStore for ObservedStore {
    async fn held_authority(&self, _run_id: &str) -> Result<Option<HeldRunAuthority>, StoreError> {
        Ok(Some(self.0.lock().expect("authority lock").clone()))
    }
}

fn token_fixture() -> (Vec<u8>, String) {
    token_with_claims(json!({
        "run": "run-1",
        "runtime": RUNTIME_ARN,
        "authority": GRANT_DIGEST,
        "iss": ISSUER,
        "aud": ["runtime-audience", AUDIENCE],
    }))
}

fn token_with_claims(mut claims: Value) -> (Vec<u8>, String) {
    let key = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).expect("test run token key");
    let public_key: PublicKeyX509Der = key.public_key().as_der().expect("public key DER");
    let header =
        URL_SAFE_NO_PAD.encode(json!({ "alg": "ES256", "typ": "JWT", "kid": KEY_ID }).to_string());
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock")
        .as_secs();
    let claims = claims.as_object_mut().expect("claims object");
    claims.insert("iat".to_owned(), json!(now));
    // A test may give its own expiry; otherwise the token is good for five minutes.
    claims
        .entry("exp".to_owned())
        .or_insert_with(|| json!(now + 300));
    let payload = URL_SAFE_NO_PAD.encode(Value::Object(claims.clone()).to_string());
    let signing_input = format!("{header}.{payload}");
    let der = key
        .sign(&SystemRandom::new(), signing_input.as_bytes())
        .expect("test signature");
    (
        public_key.as_ref().to_vec(),
        format!("{signing_input}.{}", URL_SAFE_NO_PAD.encode(der.as_ref())),
    )
}

fn interceptor(public_key: Vec<u8>, store: MemoryStore) -> Interceptor<MemoryStore> {
    Interceptor::new(KEY_ID, public_key, ISSUER, AUDIENCE, store)
        .expect("valid interceptor configuration")
}

fn call_event(token: &str, tool: &str) -> Value {
    json!({
        "mcp": {
            "gatewayRequest": {
                "headers": {
                    "Authorization": format!("Bearer {token}")
                },
                "body": {
                    "jsonrpc": "2.0",
                    "id": 7,
                    "method": "tools/call",
                    "params": {
                        "name": tool,
                        "arguments": {
                            "text": "hello",
                            "_hypershell": {
                                "runId": "forged-run"
                            }
                        }
                    }
                }
            }
        }
    })
}

fn event_with_method(token: &str, method: &str) -> Value {
    let mut event = call_event(token, "allowed-tool");
    *event
        .pointer_mut("/mcp/gatewayRequest/body/method")
        .expect("method") = json!(method);
    event
}

fn response_event(token: &str, tool: &str, body: Value) -> Value {
    let mut event = call_event(token, tool);
    event["mcp"]["gatewayResponse"] = json!({
        "statusCode": 200,
        "body": body,
    });
    event
}

#[tokio::test]
async fn admits_an_allowed_tool_and_overwrites_trusted_arguments() {
    let (public_key, token) = token_fixture();
    let interceptor = interceptor(public_key, MemoryStore(Some(stored(GRANT_DIGEST))));

    let output = interceptor
        .handle(call_event(&token, "allowed-tool"))
        .await
        .expect("request is handled");

    let body = output
        .pointer("/mcp/transformedGatewayRequest/body")
        .expect("transformed request body");
    assert_eq!(
        body.pointer("/params/arguments/text"),
        Some(&json!("hello"))
    );
    assert_eq!(
        body.pointer("/params/arguments/_hypershell"),
        Some(&json!({ "runId": "run-1" }))
    );
}

#[tokio::test]
async fn admits_a_tool_after_response_without_changing_the_response_time() {
    let (public_key, token) = token_fixture();
    let mut authority = stored_in_state(GRANT_DIGEST, RunState::Responded);
    authority.updated_at = 1_800_000_050;
    let stored = Arc::new(Mutex::new(authority));
    let interceptor = Interceptor::new(
        KEY_ID,
        public_key,
        ISSUER,
        AUDIENCE,
        ObservedStore(Arc::clone(&stored)),
    )
    .expect("valid interceptor configuration");

    let output = interceptor
        .handle(call_event(&token, "allowed-tool"))
        .await
        .expect("responded run still admits tools");

    assert!(output.pointer("/mcp/transformedGatewayRequest").is_some());
    assert_eq!(
        stored.lock().expect("authority lock").updated_at,
        1_800_000_050
    );
}

#[tokio::test]
async fn refuses_a_tool_not_in_the_held_list() {
    let (public_key, token) = token_fixture();
    let interceptor = interceptor(public_key, MemoryStore(Some(stored(GRANT_DIGEST))));

    let output = interceptor
        .handle(call_event(&token, "other-tool"))
        .await
        .expect("refusal is a gateway response");

    assert_eq!(
        output.pointer("/mcp/transformedGatewayResponse/body/error/message"),
        Some(&json!("This tool call is not authorized."))
    );
}

#[tokio::test]
async fn refuses_every_tool_for_a_run_granted_no_tools() {
    let (public_key, token) = token_fixture();
    let mut held = stored(GRANT_DIGEST);
    held.allowed_tools = Vec::new();
    let interceptor = interceptor(public_key, MemoryStore(Some(held)));

    for tool in ["allowed-tool", "other-tool", ""] {
        let output = interceptor
            .handle(call_event(&token, tool))
            .await
            .expect("refusal is a gateway response");

        assert_eq!(
            output.pointer("/mcp/transformedGatewayResponse/body/error/message"),
            Some(&json!("This tool call is not authorized.")),
            "{tool}"
        );
    }
}

#[tokio::test]
async fn allows_tools_list_for_a_held_run() {
    let (public_key, token) = token_fixture();
    let interceptor = interceptor(public_key, MemoryStore(Some(stored(GRANT_DIGEST))));

    let output = interceptor
        .handle(event_with_method(&token, "tools/list"))
        .await
        .expect("discovery passes through");

    assert_eq!(
        output.pointer("/mcp/transformedGatewayRequest/body/method"),
        Some(&json!("tools/list"))
    );
}

#[tokio::test]
async fn refuses_an_unknown_run() {
    let (public_key, token) = token_fixture();
    let interceptor = interceptor(public_key, MemoryStore(None));

    let output = interceptor
        .handle(call_event(&token, "allowed-tool"))
        .await
        .expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_other_protocol_methods() {
    let (public_key, token) = token_fixture();
    let interceptor = interceptor(public_key, MemoryStore(Some(stored(GRANT_DIGEST))));

    let output = interceptor
        .handle(event_with_method(&token, "resources/list"))
        .await
        .expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_a_missing_authorization_header() {
    let (public_key, token) = token_fixture();
    let interceptor = interceptor(public_key, MemoryStore(Some(stored(GRANT_DIGEST))));
    let mut event = call_event(&token, "allowed-tool");
    event
        .pointer_mut("/mcp/gatewayRequest/headers")
        .and_then(Value::as_object_mut)
        .expect("headers")
        .remove("Authorization");

    let output = interceptor.handle(event).await.expect("fails closed");
    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_a_malformed_bearer_token() {
    let (public_key, token) = token_fixture();
    let interceptor = interceptor(public_key, MemoryStore(Some(stored(GRANT_DIGEST))));
    let mut event = call_event(&token, "allowed-tool");
    *event
        .pointer_mut("/mcp/gatewayRequest/headers/Authorization")
        .expect("authorization") = json!("Bearer not-a-jwt");

    let output = interceptor.handle(event).await.expect("fails closed");
    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_a_token_not_bound_to_the_held_digest() {
    let (public_key, token) = token_fixture();
    let interceptor = interceptor(public_key, MemoryStore(Some(stored("sha256:other-grant"))));

    let output = interceptor
        .handle(call_event(&token, "allowed-tool"))
        .await
        .expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_a_token_whose_launcher_subject_differs_from_held_authority() {
    let (public_key, token) = token_with_claims(json!({
        "run": "run-1",
        "runtime": RUNTIME_ARN,
        "authority": GRANT_DIGEST,
        "agent": "agent-token",
        "harness": "harness-token",
        "iss": ISSUER,
        "aud": ["runtime-audience", AUDIENCE],
    }));
    let mut authority = stored(GRANT_DIGEST);
    authority.agent_id = Some("agent-held".to_owned());
    authority.harness_id = Some("harness-token".to_owned());
    let interceptor = interceptor(public_key, MemoryStore(Some(authority)));

    let output = interceptor
        .handle(call_event(&token, "allowed-tool"))
        .await
        .expect("mismatched subject fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_a_token_for_another_runtime() {
    let (public_key, token) = token_fixture();
    let interceptor = Interceptor::new(
        KEY_ID,
        public_key,
        ISSUER,
        AUDIENCE,
        MemoryStore(Some(HeldRunAuthority {
            grant_digest: GRANT_DIGEST.to_owned(),
            runtime_arn: OTHER_RUNTIME_ARN.to_owned(),
            caller_principal: "arn:aws:iam::123456789012:role/runtime-caller".to_owned(),
            agent_id: None,
            harness_id: None,
            state: RunState::Admitted,
            created_at: 1_800_000_000,
            updated_at: 1_800_000_000,
            expires_at: i64::MAX,
            allowed_tools: vec!["allowed-tool".to_owned()],
        })),
    )
    .expect("other runtime interceptor");

    let output = interceptor
        .handle(call_event(&token, "allowed-tool"))
        .await
        .expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_tools_after_a_terminal_state_is_recorded() {
    for state in [RunState::Completed, RunState::Failed] {
        let (public_key, token) = token_fixture();
        let mut authority = stored(GRANT_DIGEST);
        authority.state = state;
        let interceptor = interceptor(public_key, MemoryStore(Some(authority)));

        let output = interceptor
            .handle(call_event(&token, "allowed-tool"))
            .await
            .expect("terminal run fails closed");

        assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
    }
}

#[tokio::test]
async fn refuses_a_token_from_another_issuer() {
    let (public_key, token) = token_with_claims(json!({
        "run": "run-1",
        "runtime": RUNTIME_ARN,
        "authority": GRANT_DIGEST,
        "iss": "https://other-issuer.example.invalid",
        "aud": [AUDIENCE],
    }));
    let interceptor = interceptor(public_key, MemoryStore(Some(stored(GRANT_DIGEST))));

    let output = interceptor
        .handle(call_event(&token, "allowed-tool"))
        .await
        .expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_a_token_for_another_audience() {
    let (public_key, token) = token_with_claims(json!({
        "run": "run-1",
        "runtime": RUNTIME_ARN,
        "authority": GRANT_DIGEST,
        "iss": ISSUER,
        "aud": ["other-audience"],
    }));
    let interceptor = interceptor(public_key, MemoryStore(Some(stored(GRANT_DIGEST))));

    let output = interceptor
        .handle(call_event(&token, "allowed-tool"))
        .await
        .expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_a_token_without_an_audience() {
    let (public_key, token) = token_with_claims(json!({
        "run": "run-1",
        "runtime": RUNTIME_ARN,
        "authority": GRANT_DIGEST,
        "iss": ISSUER,
    }));
    let interceptor = interceptor(public_key, MemoryStore(Some(stored(GRANT_DIGEST))));

    let output = interceptor
        .handle(call_event(&token, "allowed-tool"))
        .await
        .expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

/// Remembers what was recorded; can be told to fail or to take far longer than the record bound.
#[derive(Clone, Default)]
struct Recorded {
    verdicts: Arc<Mutex<Vec<(String, ToolVerdict)>>>,
    fail: bool,
    slow: bool,
}

impl CallRecorder for Recorded {
    async fn record(&self, run_id: &str, verdict: &ToolVerdict) -> Result<(), StoreError> {
        if self.slow {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
        if self.fail {
            return Err(StoreError);
        }
        self.verdicts
            .lock()
            .expect("verdicts")
            .push((run_id.to_owned(), verdict.clone()));
        Ok(())
    }
}

fn recording(
    public_key: Vec<u8>,
    store: MemoryStore,
    recorder: Recorded,
) -> Interceptor<MemoryStore, Recorded> {
    interceptor(public_key, store).with_recorder(recorder)
}

#[tokio::test]
async fn replaces_a_consent_url_response_and_records_only_an_ask_for_the_tool() {
    let (public_key, token) = token_fixture();
    let recorder = Recorded::default();
    let interceptor = recording(
        public_key,
        MemoryStore(Some(stored(GRANT_DIGEST))),
        recorder.clone(),
    );
    let private_url = "https://consent.example.invalid/session/private-value";

    let output = interceptor
        .handle(response_event(
            &token,
            "allowed-tool",
            json!({
                "jsonrpc": "2.0",
                "id": 7,
                "error": {
                    "code": -32042,
                    "message": "Open the consent page.",
                    "data": { "elicitations": [{ "url": private_url }] }
                }
            }),
        ))
        .await
        .expect("response is handled");

    assert_eq!(
        output,
        json!({
            "interceptorOutputVersion": "1.0",
            "mcp": { "transformedGatewayResponse": {
                "statusCode": 200,
                "body": {
                    "jsonrpc": "2.0",
                    "id": 7,
                    "error": {
                        "code": -32001,
                        "message": "Consent is required before this tool can run."
                    }
                }
            }}
        })
    );
    let verdicts = recorder.verdicts.lock().unwrap().clone();
    assert_eq!(verdicts.len(), 1);
    assert_eq!(verdicts[0].0, "run-1");
    assert_eq!(verdicts[0].1.tool_name, "allowed-tool");
    assert_eq!(verdicts[0].1.effect, ToolVerdictEffect::Ask);
    assert_eq!(verdicts[0].1.reason, "Consent is required.");
    assert!(!format!("{output:?}{verdicts:?}").contains(private_url));
}

#[tokio::test]
async fn passes_other_responses_and_records_one_allow_for_each_original_call() {
    let (public_key, token) = token_fixture();
    let recorder = Recorded::default();
    let interceptor = recording(
        public_key,
        MemoryStore(Some(stored(GRANT_DIGEST))),
        recorder.clone(),
    );
    let responses = [
        json!({
            "jsonrpc": "2.0", "id": 7,
            "error": { "code": -32042, "data": { "elicitations": [{ "message": "No URL" }] } }
        }),
        json!({
            "jsonrpc": "2.0", "id": 7,
            "error": { "code": -32000, "data": { "elicitations": [{ "url": "https://example.invalid" }] } }
        }),
        json!({
            "jsonrpc": "2.0", "id": 7,
            "result": { "content": [{ "type": "text", "text": "https://example.invalid" }] }
        }),
    ];

    for body in responses {
        let output = interceptor
            .handle(response_event(&token, "allowed-tool", body))
            .await
            .expect("response passes");
        assert_eq!(
            output,
            json!({ "interceptorOutputVersion": "1.0", "mcp": {} })
        );
    }
    let verdicts = recorder.verdicts.lock().unwrap();
    assert_eq!(verdicts.len(), 3);
    assert!(verdicts.iter().all(|(run, verdict)| run == "run-1"
        && verdict.tool_name == "allowed-tool"
        && verdict.effect == ToolVerdictEffect::Allow));
}

#[tokio::test]
async fn an_unverified_or_mismatched_response_cannot_record_an_ask_or_leak_its_url() {
    let (public_key, token) = token_fixture();
    let (_, foreign_token) = token_fixture();
    let recorder = Recorded::default();
    let consent = json!({
        "jsonrpc": "2.0", "id": 7,
        "error": {
            "code": -32042,
            "data": { "elicitations": [{ "url": "https://consent.example.invalid/private" }] }
        }
    });
    let cases = [
        recording(
            public_key.clone(),
            MemoryStore(Some(stored(GRANT_DIGEST))),
            recorder.clone(),
        )
        .handle(response_event(
            &foreign_token,
            "allowed-tool",
            consent.clone(),
        ))
        .await
        .unwrap(),
        recording(
            public_key,
            MemoryStore(Some(stored("sha256:other-grant"))),
            recorder.clone(),
        )
        .handle(response_event(&token, "allowed-tool", consent))
        .await
        .unwrap(),
    ];

    for output in cases {
        assert_eq!(
            output.pointer("/mcp/transformedGatewayResponse/body/error/message"),
            Some(&json!("This tool call is not authorized."))
        );
        assert!(!output.to_string().contains("https://"));
    }
    assert!(recorder.verdicts.lock().unwrap().is_empty());
}

#[tokio::test]
async fn records_each_tool_verdict_of_a_verified_run_and_never_its_arguments() {
    let (public_key, token) = token_fixture();
    let recorder = Recorded::default();
    let interceptor = recording(
        public_key,
        MemoryStore(Some(stored(GRANT_DIGEST))),
        recorder.clone(),
    );

    let allowed_request = interceptor
        .handle(call_event(&token, "allowed-tool"))
        .await
        .unwrap();
    let allowed = interceptor
        .handle(response_event(
            &token,
            "allowed-tool",
            json!({ "jsonrpc": "2.0", "id": 7, "result": { "content": [] } }),
        ))
        .await
        .unwrap();
    let refused_request = interceptor
        .handle(call_event(&token, "other-tool"))
        .await
        .unwrap();
    let refused = interceptor
        .handle(response_event(
            &token,
            "other-tool",
            json!({
                "jsonrpc": "2.0", "id": 7,
                "error": { "code": -32001, "message": "This tool call is not authorized." }
            }),
        ))
        .await
        .unwrap();
    assert!(
        allowed_request
            .pointer("/mcp/transformedGatewayRequest")
            .is_some()
    );
    assert_eq!(
        allowed,
        json!({ "interceptorOutputVersion": "1.0", "mcp": {} })
    );
    assert!(
        refused_request
            .pointer("/mcp/transformedGatewayResponse")
            .is_some()
    );
    assert!(refused.pointer("/mcp/transformedGatewayResponse").is_some());

    let verdicts = recorder.verdicts.lock().unwrap().clone();
    assert_eq!(
        verdicts
            .iter()
            .map(|(run, verdict)| (
                run.as_str(),
                verdict.tool_name.as_str(),
                verdict.effect,
                verdict.reason.as_str()
            ))
            .collect::<Vec<_>>(),
        [
            (
                "run-1",
                "allowed-tool",
                ToolVerdictEffect::Allow,
                "The tool is in the run's tools."
            ),
            (
                "run-1",
                "other-tool",
                ToolVerdictEffect::Deny,
                "Not in this run's tools."
            ),
        ]
    );
    // The call's arguments ("hello") never reach a record.
    assert!(!format!("{verdicts:?}").contains("hello"));
}

#[tokio::test]
async fn records_nothing_without_a_verified_run_or_for_discovery() {
    let (public_key, token) = token_fixture();
    let (_, foreign_token) = token_fixture();
    let recorder = Recorded::default();
    let interceptor = recording(
        public_key.clone(),
        MemoryStore(Some(stored(GRANT_DIGEST))),
        recorder.clone(),
    );
    // A token signed by another key, no token, and discovery: nothing is recorded.
    interceptor
        .handle(call_event(&foreign_token, "allowed-tool"))
        .await
        .unwrap();
    let mut unsigned = call_event(&token, "allowed-tool");
    unsigned["mcp"]["gatewayRequest"]["headers"] = json!({});
    interceptor.handle(unsigned).await.unwrap();
    interceptor
        .handle(event_with_method(&token, "tools/list"))
        .await
        .unwrap();
    // A correctly signed token that has expired: refused, and nothing is recorded.
    let expired_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock")
        .as_secs()
        - 600;
    let (expired_key, expired_token) = token_with_claims(json!({
        "run": "run-1",
        "runtime": RUNTIME_ARN,
        "authority": GRANT_DIGEST,
        "iss": ISSUER,
        "aud": ["runtime-audience", AUDIENCE],
        "exp": expired_at,
    }));
    let expired = recording(
        expired_key,
        MemoryStore(Some(stored(GRANT_DIGEST))),
        recorder.clone(),
    );
    let refused = expired
        .handle(call_event(&expired_token, "allowed-tool"))
        .await
        .unwrap();
    assert!(refused.pointer("/mcp/transformedGatewayResponse").is_some());
    // A run the authority table doesn't hold: nothing is recorded either.
    let unknown = recording(public_key, MemoryStore(None), recorder.clone());
    unknown
        .handle(call_event(&token, "allowed-tool"))
        .await
        .unwrap();
    assert!(recorder.verdicts.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_failed_or_slow_record_never_changes_or_holds_the_decision() {
    let (public_key, token) = token_fixture();
    for recorder in [
        Recorded {
            fail: true,
            ..Recorded::default()
        },
        Recorded {
            slow: true,
            ..Recorded::default()
        },
    ] {
        let interceptor = recording(
            public_key.clone(),
            MemoryStore(Some(stored(GRANT_DIGEST))),
            recorder,
        );
        let started = std::time::Instant::now();
        let allowed = interceptor
            .handle(response_event(
                &token,
                "allowed-tool",
                json!({ "jsonrpc": "2.0", "id": 7, "result": { "content": [] } }),
            ))
            .await
            .unwrap();
        let refused = interceptor
            .handle(response_event(
                &token,
                "other-tool",
                json!({
                    "jsonrpc": "2.0", "id": 7,
                    "error": { "code": -32001, "message": "This tool call is not authorized." }
                }),
            ))
            .await
            .unwrap();
        assert_eq!(
            allowed,
            json!({ "interceptorOutputVersion": "1.0", "mcp": {} })
        );
        assert!(refused.pointer("/mcp/transformedGatewayResponse").is_some());
        // Two decisions, each waiting at most the record bound.
        assert!(started.elapsed() < RECORD_TIMEOUT * 2 + std::time::Duration::from_millis(400));
    }
}

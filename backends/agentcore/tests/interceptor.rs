use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_agentcore::interceptor::{
    AuthorityStore, HeldRunAuthority, Interceptor, StoreError,
};
use hypershell_governor_core::authority::canonicalize_json;
use serde_json::{Value, json};

#[derive(Clone)]
struct MemoryStore(Option<HeldRunAuthority>);

impl AuthorityStore for MemoryStore {
    async fn held_authority(&self, _run_id: &str) -> Result<Option<HeldRunAuthority>, StoreError> {
        Ok(self.0.clone())
    }
}

fn stored(flow_grant: Value) -> HeldRunAuthority {
    HeldRunAuthority {
        flow_grant,
        current_step: "step-1".to_owned(),
    }
}

fn fixture(tools_by_step: Value) -> (Value, String) {
    let signer = Ed25519KeyPair::generate().expect("test signing key");
    let signed = json!({
        "grantId": "grant-1",
        "backendRef": { "id": "backend-1" },
        "workflowDigest": "sha256:workflow",
        "principal": { "subjectRef": "subject-1" },
        "toolsByStep": tools_by_step,
        "loopBounds": {},
        "spendCap": { "amount": "1.00", "currency": "USD" },
        "policySequence": 1,
        "notAfter": "2099-01-01T00:00:00Z"
    });
    let canonical = canonicalize_json(&signed).expect("canonical authority");
    let signature = URL_SAFE_NO_PAD.encode(signer.sign(canonical.as_bytes()).as_ref());
    let public_keys = json!({
        "test-key": {
            "kty": "OKP",
            "crv": "Ed25519",
            "x": URL_SAFE_NO_PAD.encode(signer.public_key().as_ref())
        }
    });
    let grant = json!({
        "apiVersion": "v0",
        "kind": "FlowGrant",
        "metadata": {
            "id": "grant-1",
            "generation": 1,
            "resourceVersion": "version-1"
        },
        "spec": {
            "signed": signed,
            "signature": {
                "algorithm": "Ed25519",
                "keyId": "test-key",
                "value": signature
            }
        },
        "status": { "observedGeneration": 0, "conditions": [] }
    });
    (grant, public_keys.to_string())
}

fn call_event(tool: &str) -> Value {
    call_event_with_claims(tool, json!({ "run": "run-1", "envelope": "envelope-1" }))
}

fn call_event_with_claims(tool: &str, claims: Value) -> Value {
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256","typ":"JWT"}"#);
    let payload = URL_SAFE_NO_PAD.encode(claims.to_string());
    let token = format!("{header}.{payload}.test-signature");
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
                                "runId": "forged-run",
                                "stepId": "forged-step",
                                "envelope": "forged-envelope"
                            }
                        }
                    }
                }
            }
        }
    })
}

fn event_with_method(method: &str) -> Value {
    let mut event = call_event("allowed-tool");
    *event
        .pointer_mut("/mcp/gatewayRequest/body/method")
        .expect("method") = json!(method);
    event
}

#[tokio::test]
async fn admits_an_allowed_tool_and_overwrites_trusted_arguments() {
    let (grant, keys) = fixture(json!({ "step-1": ["allowed-tool"] }));
    let interceptor = Interceptor::new("backend-1", &keys, MemoryStore(Some(stored(grant))))
        .expect("valid interceptor configuration");

    let output = interceptor
        .handle(call_event("allowed-tool"))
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
        Some(&json!({
            "runId": "run-1",
            "stepId": "step-1",
            "envelope": "envelope-1"
        }))
    );
}

#[tokio::test]
async fn refuses_a_tool_not_allowed_for_the_verified_step() {
    let (grant, keys) = fixture(json!({ "step-1": ["allowed-tool"] }));
    let interceptor = Interceptor::new("backend-1", &keys, MemoryStore(Some(stored(grant))))
        .expect("valid interceptor configuration");

    let output = interceptor
        .handle(call_event("other-tool"))
        .await
        .expect("refusal is a gateway response");

    assert_eq!(
        output.pointer("/mcp/transformedGatewayResponse/body/error/message"),
        Some(&json!("This tool call is not authorized."))
    );
}

#[tokio::test]
async fn allows_tools_list() {
    let (grant, keys) = fixture(json!({ "step-1": ["allowed-tool"] }));
    let interceptor = Interceptor::new("backend-1", &keys, MemoryStore(Some(stored(grant))))
        .expect("valid interceptor configuration");

    let output = interceptor
        .handle(event_with_method("tools/list"))
        .await
        .expect("discovery passes through");

    assert_eq!(
        output.pointer("/mcp/transformedGatewayRequest/body/method"),
        Some(&json!("tools/list"))
    );
}

#[tokio::test]
async fn refuses_an_unknown_run() {
    let (_grant, keys) = fixture(json!({ "step-1": ["allowed-tool"] }));
    let interceptor = Interceptor::new("backend-1", &keys, MemoryStore(None))
        .expect("valid interceptor configuration");

    let output = interceptor
        .handle(call_event("allowed-tool"))
        .await
        .expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_other_protocol_methods() {
    let (grant, keys) = fixture(json!({ "step-1": ["allowed-tool"] }));
    let interceptor = Interceptor::new("backend-1", &keys, MemoryStore(Some(stored(grant))))
        .expect("valid interceptor configuration");

    let output = interceptor
        .handle(event_with_method("resources/list"))
        .await
        .expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_missing_verified_run_claims() {
    let (grant, keys) = fixture(json!({ "step-1": ["allowed-tool"] }));
    let interceptor = Interceptor::new("backend-1", &keys, MemoryStore(Some(stored(grant))))
        .expect("valid interceptor configuration");
    let event = call_event_with_claims("allowed-tool", json!({ "envelope": "envelope-1" }));

    let output = interceptor.handle(event).await.expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_a_missing_authorization_header() {
    let (grant, keys) = fixture(json!({ "step-1": ["allowed-tool"] }));
    let interceptor = Interceptor::new("backend-1", &keys, MemoryStore(Some(stored(grant))))
        .expect("valid interceptor configuration");
    let mut event = call_event("allowed-tool");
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
    let (grant, keys) = fixture(json!({ "step-1": ["allowed-tool"] }));
    let interceptor = Interceptor::new("backend-1", &keys, MemoryStore(Some(stored(grant))))
        .expect("valid interceptor configuration");
    let mut event = call_event("allowed-tool");
    *event
        .pointer_mut("/mcp/gatewayRequest/headers/Authorization")
        .expect("authorization") = json!("Bearer not-a-jwt");

    let output = interceptor.handle(event).await.expect("fails closed");
    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

#[tokio::test]
async fn refuses_tampered_held_authority() {
    let (mut grant, keys) = fixture(json!({ "step-1": ["allowed-tool"] }));
    *grant
        .pointer_mut("/spec/signed/toolsByStep")
        .expect("toolsByStep") = json!({ "step-1": ["allowed-tool", "other-tool"] });
    let interceptor = Interceptor::new("backend-1", &keys, MemoryStore(Some(stored(grant))))
        .expect("valid interceptor configuration");

    let output = interceptor
        .handle(call_event("other-tool"))
        .await
        .expect("fails closed");

    assert!(output.pointer("/mcp/transformedGatewayResponse").is_some());
}

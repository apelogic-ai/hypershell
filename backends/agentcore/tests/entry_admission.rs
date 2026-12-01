use http::HeaderMap;
use hypershell_agentcore::entry::{
    ActiveGrantSource, CallerIdentity, EntryAdmission, EntryError, RuntimeRunAdmission,
};
use serde_json::{Value, json};
use std::{future::Future, sync::Arc};
use tokio::sync::Mutex;

const RUNTIME_ARN: &str = "arn:aws:bedrock-agentcore:us-east-2:111122223333:runtime/example";
const ENTRY_GATEWAY_ARN: &str = "arn:aws:bedrock-agentcore:us-east-2:111122223333:gateway/example";
type AdmissionCall = (String, String, String, usize);

#[derive(Clone)]
struct StubIdentity {
    result: Result<String, EntryError>,
    gateway_arns: Arc<Mutex<Vec<String>>>,
}

impl CallerIdentity for StubIdentity {
    #[allow(clippy::manual_async_fn)]
    fn caller_principal(
        &self,
        _headers: &HeaderMap,
        gateway_arn: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        let result = self.result.clone();
        let gateway_arns = Arc::clone(&self.gateway_arns);
        let gateway_arn = gateway_arn.to_owned();
        async move {
            gateway_arns.lock().await.push(gateway_arn);
            result
        }
    }
}

#[derive(Clone)]
struct StubGrants(Result<Vec<Value>, EntryError>);

impl ActiveGrantSource for StubGrants {
    fn active_grants(
        &self,
        _runtime_arn: &str,
    ) -> impl Future<Output = Result<Vec<Value>, EntryError>> + Send {
        std::future::ready(self.0.clone())
    }
}

#[derive(Clone)]
struct StubAdmitter {
    result: Result<String, EntryError>,
    calls: Arc<Mutex<Vec<AdmissionCall>>>,
}

impl StubAdmitter {
    fn admitted() -> Self {
        Self {
            result: Ok("signed-run-token".to_owned()),
            calls: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

impl RuntimeRunAdmission for StubAdmitter {
    #[allow(clippy::manual_async_fn)]
    fn admit_run(
        &self,
        run_id: &str,
        flow_grants: &[Value],
        runtime_arn: &str,
        caller_principal: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        let result = self.result.clone();
        let calls = Arc::clone(&self.calls);
        let call = (
            run_id.to_owned(),
            runtime_arn.to_owned(),
            caller_principal.to_owned(),
            flow_grants.len(),
        );
        async move {
            calls.lock().await.push(call);
            result
        }
    }
}

fn event() -> Value {
    json!({
        "http": {
            "gatewayRequest": {
                "path": "/example-target/invocations",
                "httpMethod": "POST",
                "headers": {
                    "authorization": "Bearer caller-forged-token",
                    "content-type": "application/json",
                    "x-amzn-bedrock-agentcore-runtime-session-id": "caller-chosen-session",
                    "x-hypershell-aws-identity": "https://sts.example.invalid",
                    "x-hypershell-entry": "entry-gateway"
                },
                "body": "eyJ0YXNrIjoiZXhhbXBsZSJ9"
            }
        }
    })
}

fn service(
    identity: Result<String, EntryError>,
    grants: Result<Vec<Value>, EntryError>,
    admitter: StubAdmitter,
) -> EntryAdmission<StubIdentity, StubGrants, StubAdmitter> {
    EntryAdmission::new(
        RUNTIME_ARN,
        StubIdentity {
            result: identity,
            gateway_arns: Arc::new(Mutex::new(Vec::new())),
        },
        StubGrants(grants),
        admitter,
    )
}

#[tokio::test]
async fn admits_with_local_grants_and_owns_the_runtime_session() {
    let admitter = StubAdmitter::admitted();
    let calls = Arc::clone(&admitter.calls);
    let output = service(
        Ok("arn:aws:sts::111122223333:assumed-role/example-caller/session".to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        admitter,
    )
    .handle(
        event(),
        "11111111-1111-4111-8111-111111111111",
        ENTRY_GATEWAY_ARN,
    )
    .await;

    assert_eq!(
        output.pointer("/http/transformedGatewayRequest/body"),
        Some(&json!("eyJ0YXNrIjoiZXhhbXBsZSJ9"))
    );
    let headers = output
        .pointer("/http/transformedGatewayRequest/headers")
        .and_then(Value::as_object)
        .expect("transformed headers");
    assert_eq!(
        headers.get("Authorization"),
        Some(&json!("Bearer signed-run-token"))
    );
    assert_eq!(
        headers.get("X-Amzn-Bedrock-AgentCore-Runtime-Session-Id"),
        Some(&json!("11111111-1111-4111-8111-111111111111"))
    );
    assert_eq!(
        headers.get("content-type"),
        Some(&json!("application/json"))
    );
    assert!(
        !headers
            .keys()
            .any(|name| name.eq_ignore_ascii_case("x-hypershell-aws-identity"))
    );
    assert!(
        !headers
            .keys()
            .any(|name| name.eq_ignore_ascii_case("x-hypershell-entry"))
    );
    assert_eq!(
        calls.lock().await.as_slice(),
        [(
            "11111111-1111-4111-8111-111111111111".to_owned(),
            RUNTIME_ARN.to_owned(),
            "arn:aws:sts::111122223333:assumed-role/example-caller/session".to_owned(),
            1,
        )]
    );
}

#[tokio::test]
async fn refuses_before_admission_when_identity_is_invalid() {
    let admitter = StubAdmitter::admitted();
    let calls = Arc::clone(&admitter.calls);
    let output = service(
        Err(EntryError::refused()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        admitter,
    )
    .handle(
        event(),
        "11111111-1111-4111-8111-111111111111",
        ENTRY_GATEWAY_ARN,
    )
    .await;

    assert_eq!(
        output.pointer("/http/transformedGatewayResponse/statusCode"),
        Some(&json!(403))
    );
    assert!(calls.lock().await.is_empty());
}

#[tokio::test]
async fn refuses_before_admission_when_local_grants_are_stale() {
    let admitter = StubAdmitter::admitted();
    let calls = Arc::clone(&admitter.calls);
    let output = service(
        Ok("arn:aws:iam::111122223333:role/example-caller".to_owned()),
        Err(EntryError::refused()),
        admitter,
    )
    .handle(
        event(),
        "11111111-1111-4111-8111-111111111111",
        ENTRY_GATEWAY_ARN,
    )
    .await;

    assert_eq!(
        output.pointer("/http/transformedGatewayResponse/statusCode"),
        Some(&json!(403))
    );
    assert!(calls.lock().await.is_empty());
}

#[tokio::test]
async fn refuses_when_signed_authority_does_not_admit_the_run() {
    let admitter = StubAdmitter {
        result: Err(EntryError::refused()),
        calls: Arc::new(Mutex::new(Vec::new())),
    };
    let output = service(
        Ok("arn:aws:iam::111122223333:role/example-caller".to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        admitter,
    )
    .handle(
        event(),
        "11111111-1111-4111-8111-111111111111",
        ENTRY_GATEWAY_ARN,
    )
    .await;

    assert_eq!(
        output.pointer("/http/transformedGatewayResponse/statusCode"),
        Some(&json!(403))
    );
}

#[tokio::test]
async fn refuses_without_the_gateway_owned_entry_arn() {
    let admitter = StubAdmitter::admitted();
    let calls = Arc::clone(&admitter.calls);
    let output = service(
        Ok("arn:aws:iam::111122223333:role/example-caller".to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        admitter,
    )
    .handle(event(), "11111111-1111-4111-8111-111111111111", "")
    .await;

    assert_eq!(
        output.pointer("/http/transformedGatewayResponse/statusCode"),
        Some(&json!(403))
    );
    assert!(calls.lock().await.is_empty());
}

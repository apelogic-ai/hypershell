use base64::Engine as _;
use http::HeaderMap;
use hypershell_agentcore::{
    admission::{AdmissionError, HeldAuthorityWriter, RunAdmitter, RunTokenSigner},
    entry::{
        ActiveGrantSource, CallerIdentity, EntryAdmission, EntryAdmissionOutcome,
        EntryAdmissionResult, EntryError, HeldRunSource, RunIdGenerator, RuntimeRunAdmission,
    },
    interceptor::HeldRunAuthority,
    run_status::{RunRecord, RunState},
};
use hypershell_governor_core::authority::{AuthorityKeySet, AuthorityVerifier, BackendClock};
use serde_json::{Value, json};
use std::{collections::HashMap, future::Future, sync::Arc};
use tokio::sync::Mutex;

const RUNTIME_ARN: &str = "arn:aws:bedrock-agentcore:us-east-2:111122223333:runtime/example";
const SECOND_RUNTIME_ARN: &str = "arn:aws:bedrock-agentcore:us-east-2:111122223333:runtime/second";
const ENTRY_GATEWAY_ARN: &str = "arn:aws:bedrock-agentcore:us-east-2:111122223333:gateway/example";
const RUN_ID: &str = "11111111-1111-4111-8111-111111111111";
const CALLER: &str = "arn:aws:iam::111122223333:role/example-caller";
type AdmissionCall = (String, String, String, usize);
type LauncherAdmissionCall = (String, String, String, String, String, usize);
type ContinuationCall = (String, String, String);

#[derive(Clone, Copy)]
struct FixedClock;

impl BackendClock for FixedClock {
    fn unix_nanoseconds(&self) -> i128 {
        1_800_000_000_000_000_000
    }
}

#[derive(Clone, Copy)]
struct NeverSigner;

impl RunTokenSigner for NeverSigner {
    fn key_id(&self) -> &str {
        "unused-run-token-key"
    }

    async fn sign(&self, _message: &[u8]) -> Result<Vec<u8>, AdmissionError> {
        Err(AdmissionError::signing())
    }
}

#[derive(Clone, Copy)]
struct NoopAuthorityWriter;

impl HeldAuthorityWriter for NoopAuthorityWriter {
    async fn hold_authority(
        &self,
        _run_id: &str,
        _authority: HeldRunAuthority,
        _expires_at: i64,
    ) -> Result<(), AdmissionError> {
        Ok(())
    }

    async fn delete_authority(
        &self,
        _run_id: &str,
        _caller_principal: &str,
    ) -> Result<(), AdmissionError> {
        Ok(())
    }
}

type RealAdmitter = RunAdmitter<FixedClock, NeverSigner, NoopAuthorityWriter>;

fn real_admitter() -> RealAdmitter {
    let keys = AuthorityKeySet::from_json("{}").expect("empty test key set");
    let verifier = AuthorityVerifier::new(keys, FixedClock, "backend-example".to_owned())
        .expect("authority verifier");
    RunAdmitter::new(
        verifier,
        FixedClock,
        NeverSigner,
        NoopAuthorityWriter,
        "https://issuer.example.invalid",
        ["runtime-audience"],
        300,
        10,
    )
}

struct ContinueHeldRun {
    admitter: RealAdmitter,
    authority: HeldRunAuthority,
}

impl RuntimeRunAdmission for ContinueHeldRun {
    async fn admit_run(
        &self,
        run_id: &str,
        _flow_grants: &[Value],
        _runtime_arn: &str,
        caller_principal: &str,
    ) -> Result<String, EntryError> {
        RuntimeRunAdmission::continue_run(&self.admitter, run_id, &self.authority, caller_principal)
            .await
    }

    async fn continue_run(
        &self,
        run_id: &str,
        authority: &HeldRunAuthority,
        caller_principal: &str,
    ) -> Result<String, EntryError> {
        RuntimeRunAdmission::continue_run(&self.admitter, run_id, authority, caller_principal).await
    }
}

#[derive(Clone)]
struct StubIdentity(Result<String, EntryError>);

impl CallerIdentity for StubIdentity {
    fn caller_principal(
        &self,
        _headers: &HeaderMap,
        _gateway_arn: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        std::future::ready(self.0.clone())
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
struct StubHeld {
    result: Result<Option<HeldRunAuthority>, EntryError>,
    refusals: Arc<Mutex<Vec<(String, RunRecord)>>>,
}

impl StubHeld {
    fn new(result: Result<Option<HeldRunAuthority>, EntryError>) -> Self {
        Self {
            result,
            refusals: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

impl HeldRunSource for StubHeld {
    fn held_run(
        &self,
        _run_id: &str,
    ) -> impl Future<Output = Result<Option<HeldRunAuthority>, EntryError>> + Send {
        std::future::ready(self.result.clone())
    }

    fn record_refused(
        &self,
        run_id: &str,
        record: RunRecord,
    ) -> impl Future<Output = Result<(), EntryError>> + Send {
        let refusals = Arc::clone(&self.refusals);
        let run_id = run_id.to_owned();
        async move {
            refusals.lock().await.push((run_id, record));
            Ok(())
        }
    }
}

#[derive(Clone)]
struct StubRunIds(Result<String, EntryError>);

impl RunIdGenerator for StubRunIds {
    fn new_run_id(&self) -> Result<String, EntryError> {
        self.0.clone()
    }
}

#[derive(Clone)]
struct StubAdmitter {
    result: Result<String, EntryError>,
    calls: Arc<Mutex<Vec<AdmissionCall>>>,
    launcher_calls: Arc<Mutex<Vec<LauncherAdmissionCall>>>,
    continuations: Arc<Mutex<Vec<ContinuationCall>>>,
}

impl StubAdmitter {
    fn admitted() -> Self {
        Self {
            result: Ok("signed-run-token".to_owned()),
            calls: Arc::new(Mutex::new(Vec::new())),
            launcher_calls: Arc::new(Mutex::new(Vec::new())),
            continuations: Arc::new(Mutex::new(Vec::new())),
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

    #[allow(clippy::manual_async_fn)]
    fn admit_launcher_run(
        &self,
        run_id: &str,
        flow_grants: &[Value],
        runtime_arn: &str,
        caller_principal: &str,
        agent_id: &str,
        harness_id: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        let result = self.result.clone();
        let calls = Arc::clone(&self.launcher_calls);
        let call = (
            run_id.to_owned(),
            runtime_arn.to_owned(),
            caller_principal.to_owned(),
            agent_id.to_owned(),
            harness_id.to_owned(),
            flow_grants.len(),
        );
        async move {
            calls.lock().await.push(call);
            result
        }
    }

    #[allow(clippy::manual_async_fn)]
    fn continue_run(
        &self,
        run_id: &str,
        held: &HeldRunAuthority,
        caller_principal: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        let result = self.result.clone();
        let calls = Arc::clone(&self.continuations);
        let call = (
            run_id.to_owned(),
            held.runtime_arn.clone(),
            caller_principal.to_owned(),
        );
        async move {
            calls.lock().await.push(call);
            result
        }
    }
}

fn event_for(target: &str, session_id: Option<&str>) -> Value {
    let mut headers = serde_json::Map::from_iter([
        (
            "authorization".to_owned(),
            json!("Bearer caller-forged-token"),
        ),
        (
            "x-amzn-bedrock-agentcore-runtime-custom-run-token".to_owned(),
            json!("caller-forged-run-token"),
        ),
        (
            "x-hypershell-admission-marker".to_owned(),
            json!("caller-forged-marker"),
        ),
        ("content-type".to_owned(), json!("application/json")),
        (
            "x-hypershell-aws-identity".to_owned(),
            json!("https://sts.example.invalid"),
        ),
        ("x-hypershell-entry".to_owned(), json!("entry-gateway")),
    ]);
    if let Some(session_id) = session_id {
        headers.insert(
            "x-amzn-bedrock-agentcore-runtime-session-id".to_owned(),
            json!(session_id),
        );
    }
    json!({
        "http": {
            "gatewayRequest": {
                "path": format!("/{target}/invocations"),
                "httpMethod": "POST",
                "headers": headers,
                "body": "eyJ0YXNrIjoiZXhhbXBsZSJ9"
            }
        }
    })
}

fn event(session_id: Option<&str>) -> Value {
    event_for("example-target", session_id)
}

fn launcher_event(agent_id: Option<&str>, harness_id: Option<&str>) -> Value {
    let mut event = event(None);
    let headers = event
        .pointer_mut("/http/gatewayRequest/headers")
        .and_then(Value::as_object_mut)
        .expect("request headers");
    if let Some(agent_id) = agent_id {
        headers.insert("x-hypershell-agent-id".to_owned(), json!(agent_id));
    }
    if let Some(harness_id) = harness_id {
        headers.insert("x-hypershell-harness-id".to_owned(), json!(harness_id));
    }
    event
}

fn observed_runtime_target_event() -> Value {
    json!({
        "interceptorInputVersion": "1.0",
        "http": {
            "gatewayRequest": {
                "path": "/example-target/invocations",
                "httpMethod": "POST",
                "headers": {
                    "Host": "gateway.example.invalid",
                    "Content-Length": "24",
                    "Content-Type": "application/json",
                    "Authorization": "caller-authorization",
                    "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token": "caller-forged-run-token",
                    "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id": "caller-session",
                    "X-Hypershell-Aws-Identity": "https://sts.example.invalid",
                    "X-Hypershell-Entry": "entry-gateway"
                },
                "body": "eyJ0YXNrIjoiZXhhbXBsZSJ9"
            },
            "gatewayResponse": null
        }
    })
}

fn held(caller: &str, expires_at: i64) -> HeldRunAuthority {
    HeldRunAuthority {
        grant_digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            .to_owned(),
        runtime_arn: RUNTIME_ARN.to_owned(),
        caller_principal: caller.to_owned(),
        agent_id: None,
        harness_id: None,
        state: RunState::Admitted,
        created_at: 1_800_000_000,
        updated_at: 1_800_000_000,
        expires_at,
        allowed_tools: vec!["allowed-tool".to_owned()],
    }
}

fn service(
    identity: Result<String, EntryError>,
    grants: Result<Vec<Value>, EntryError>,
    existing: Result<Option<HeldRunAuthority>, EntryError>,
    admitter: StubAdmitter,
) -> EntryAdmission<StubIdentity, StubGrants, StubHeld, StubRunIds, StubAdmitter> {
    EntryAdmission::new(
        HashMap::from([("example-target".to_owned(), RUNTIME_ARN.to_owned())]),
        StubIdentity(identity),
        StubGrants(grants),
        StubHeld::new(existing),
        StubRunIds(Ok(RUN_ID.to_owned())),
        admitter,
    )
}

#[tokio::test]
async fn admits_each_configured_runtime_by_gateway_target() {
    let admitter = StubAdmitter::admitted();
    let calls = Arc::clone(&admitter.calls);
    let service = EntryAdmission::new(
        HashMap::from([
            ("example-target".to_owned(), RUNTIME_ARN.to_owned()),
            ("second-target".to_owned(), SECOND_RUNTIME_ARN.to_owned()),
        ]),
        StubIdentity(Ok(CALLER.to_owned())),
        StubGrants(Ok(vec![json!({ "kind": "FlowGrant" })])),
        StubHeld::new(Ok(None)),
        StubRunIds(Ok(RUN_ID.to_owned())),
        admitter,
    );

    let output = service
        .handle(event_for("second-target", None), ENTRY_GATEWAY_ARN)
        .await;

    assert!(
        output
            .pointer(
                "/http/transformedGatewayRequest/headers/X-Amzn-Bedrock-AgentCore-Runtime-Session-Id"
            )
            .is_none()
    );
    assert_eq!(calls.lock().await[0].1, SECOND_RUNTIME_ARN);
}

#[tokio::test]
async fn admits_a_registered_agent_and_harness_through_the_launcher_path() {
    let admitter = StubAdmitter::admitted();
    let direct_calls = Arc::clone(&admitter.calls);
    let launcher_calls = Arc::clone(&admitter.launcher_calls);
    let output = service(
        Ok(CALLER.to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        admitter,
    )
    .handle(
        launcher_event(Some("agent-authorized"), Some("harness-authorized")),
        ENTRY_GATEWAY_ARN,
    )
    .await;

    assert!(output.pointer("/http/transformedGatewayRequest").is_some());
    assert!(direct_calls.lock().await.is_empty());
    let calls = launcher_calls.lock().await;
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].3, "agent-authorized");
    assert_eq!(calls[0].4, "harness-authorized");
}

#[tokio::test]
async fn refuses_a_partial_launcher_subject_before_admission() {
    let admitter = StubAdmitter::admitted();
    let direct_calls = Arc::clone(&admitter.calls);
    let launcher_calls = Arc::clone(&admitter.launcher_calls);
    let output = service(
        Ok(CALLER.to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        admitter,
    )
    .handle(
        launcher_event(Some("agent-authorized"), None),
        ENTRY_GATEWAY_ARN,
    )
    .await;

    assert!(output.pointer("/http/transformedGatewayResponse").is_some());
    assert!(direct_calls.lock().await.is_empty());
    assert!(launcher_calls.lock().await.is_empty());
}

#[tokio::test]
async fn explains_an_empty_launcher_and_agent_tool_overlap() {
    let output = service(
        Ok(CALLER.to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        StubAdmitter {
            result: Err(EntryError::empty_tool_intersection()),
            calls: Arc::new(Mutex::new(Vec::new())),
            launcher_calls: Arc::new(Mutex::new(Vec::new())),
            continuations: Arc::new(Mutex::new(Vec::new())),
        },
    )
    .handle(
        launcher_event(Some("agent-authorized"), Some("harness-authorized")),
        ENTRY_GATEWAY_ARN,
    )
    .await;
    let encoded = output
        .pointer("/http/transformedGatewayResponse/body")
        .and_then(Value::as_str)
        .expect("refusal body");
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .expect("base64 refusal body");
    let body: Value = serde_json::from_slice(&decoded).expect("JSON refusal body");

    assert_eq!(
        body["reason"],
        "The launcher and agent have no tools in common."
    );
}

#[tokio::test]
async fn refuses_a_runtime_target_outside_the_configured_set() {
    let admitter = StubAdmitter::admitted();
    let calls = Arc::clone(&admitter.calls);
    let output = service(
        Ok(CALLER.to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        admitter,
    )
    .handle(event_for("unknown-target", None), ENTRY_GATEWAY_ARN)
    .await;

    assert_eq!(
        output.pointer("/http/transformedGatewayResponse/statusCode"),
        Some(&json!(403))
    );
    assert!(calls.lock().await.is_empty());
}

#[tokio::test]
async fn admits_a_new_governance_run_without_claiming_the_provider_session_id() {
    let admitter = StubAdmitter::admitted();
    let calls = Arc::clone(&admitter.calls);
    let output = service(
        Ok(CALLER.to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        admitter,
    )
    .handle(event(None), ENTRY_GATEWAY_ARN)
    .await;

    let headers = output
        .pointer("/http/transformedGatewayRequest/headers")
        .and_then(Value::as_object)
        .expect("transformed headers");
    assert!(
        !headers
            .keys()
            .any(|name| name.eq_ignore_ascii_case("authorization"))
    );
    assert_eq!(
        headers.get("X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token"),
        Some(&json!("signed-run-token"))
    );
    assert!(!headers.contains_key("X-Hypershell-Admission-Marker"));
    assert!(!headers.contains_key("X-Amzn-Bedrock-AgentCore-Runtime-Session-Id"));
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
            RUN_ID.to_owned(),
            RUNTIME_ARN.to_owned(),
            CALLER.to_owned(),
            1
        )]
    );
}

#[tokio::test]
async fn reports_an_admitted_request_with_only_safe_token_attachment_evidence() {
    let result = service(
        Ok(CALLER.to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        StubAdmitter::admitted(),
    )
    .handle_with_outcome(event(None), ENTRY_GATEWAY_ARN)
    .await;

    assert_eq!(result.outcome(), EntryAdmissionOutcome::Admitted);
    assert!(result.token_header_attached());
    assert_eq!(
        result.safe_diagnostic(),
        "Admission outcome: admitted; token header attached: true."
    );
    assert!(!result.safe_diagnostic().contains("signed-run-token"));
}

#[tokio::test]
async fn reports_no_grant_match_separately_from_a_generic_refusal() {
    let no_match = service(
        Ok(CALLER.to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        StubAdmitter {
            result: Err(EntryError::no_grant_match()),
            calls: Arc::new(Mutex::new(Vec::new())),
            launcher_calls: Arc::new(Mutex::new(Vec::new())),
            continuations: Arc::new(Mutex::new(Vec::new())),
        },
    )
    .handle_with_outcome(event(None), ENTRY_GATEWAY_ARN)
    .await;
    assert_eq!(no_match.outcome(), EntryAdmissionOutcome::NoGrantMatch);
    assert!(!no_match.token_header_attached());
    assert_eq!(
        no_match.safe_diagnostic(),
        "Admission outcome: no grant match; token header attached: false."
    );

    let refused = service(
        Err(EntryError::refused()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        StubAdmitter::admitted(),
    )
    .handle_with_outcome(event(None), ENTRY_GATEWAY_ARN)
    .await;
    assert_eq!(refused.outcome(), EntryAdmissionOutcome::Refused);
    assert!(!refused.token_header_attached());
    assert_eq!(
        refused.safe_diagnostic(),
        "Admission outcome: refused; token header attached: false."
    );
}

#[tokio::test]
async fn reports_a_real_new_run_authority_refusal_as_no_grant_match() {
    let service = EntryAdmission::new(
        HashMap::from([("example-target".to_owned(), RUNTIME_ARN.to_owned())]),
        StubIdentity(Ok(CALLER.to_owned())),
        StubGrants(Ok(Vec::new())),
        StubHeld::new(Ok(None)),
        StubRunIds(Ok(RUN_ID.to_owned())),
        real_admitter(),
    );

    let result = service
        .handle_with_outcome(event(None), ENTRY_GATEWAY_ARN)
        .await;

    assert_eq!(result.outcome(), EntryAdmissionOutcome::NoGrantMatch);
    assert!(!result.token_header_attached());
}

#[tokio::test]
async fn reports_a_real_held_run_authority_refusal_as_no_grant_match() {
    let service = EntryAdmission::new(
        HashMap::from([("example-target".to_owned(), RUNTIME_ARN.to_owned())]),
        StubIdentity(Ok(
            "arn:aws:iam::111122223333:role/different-caller".to_owned()
        )),
        StubGrants(Ok(Vec::new())),
        StubHeld::new(Ok(None)),
        StubRunIds(Ok(RUN_ID.to_owned())),
        ContinueHeldRun {
            admitter: real_admitter(),
            authority: held(CALLER, 1_800_001_000),
        },
    );

    let result = service
        .handle_with_outcome(event(None), ENTRY_GATEWAY_ARN)
        .await;

    assert_eq!(result.outcome(), EntryAdmissionOutcome::NoGrantMatch);
    assert!(!result.token_header_attached());
}

#[test]
fn reports_response_pass_through_without_a_token_header() {
    let result = EntryAdmissionResult::passed_through(json!({
        "interceptorOutputVersion": "1.0",
        "http": {}
    }));

    assert_eq!(result.outcome(), EntryAdmissionOutcome::PassedThrough);
    assert!(!result.token_header_attached());
    assert_eq!(
        result.safe_diagnostic(),
        "Admission outcome: passed through; token header attached: false."
    );
}

#[tokio::test]
async fn returns_the_observed_runtime_target_response_with_only_owned_headers() {
    let output = service(
        Ok(CALLER.to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        StubAdmitter::admitted(),
    )
    .handle(observed_runtime_target_event(), ENTRY_GATEWAY_ARN)
    .await;

    assert_eq!(
        output,
        json!({
            "interceptorOutputVersion": "1.0",
            "http": {
                "transformedGatewayRequest": {
                    "headers": {
                        "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token": "signed-run-token"
                    },
                    "body": "eyJ0YXNrIjoiZXhhbXBsZSJ9"
                }
            }
        })
    );
    let headers = output
        .pointer("/http/transformedGatewayRequest/headers")
        .and_then(Value::as_object)
        .expect("transformed headers");
    assert!(!headers.contains_key("Host"));
    assert!(!headers.contains_key("Content-Length"));
}

#[tokio::test]
async fn ignores_a_caller_supplied_provider_session_when_admitting_a_governance_run() {
    let admitter = StubAdmitter::admitted();
    let calls = Arc::clone(&admitter.calls);
    let output = service(
        Ok(CALLER.to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        admitter,
    )
    .handle(
        event(Some("caller-chosen-session-id-that-is-not-held")),
        ENTRY_GATEWAY_ARN,
    )
    .await;

    assert!(
        output
            .pointer(
                "/http/transformedGatewayRequest/headers/X-Amzn-Bedrock-AgentCore-Runtime-Session-Id"
            )
            .is_none()
    );
    assert_eq!(calls.lock().await[0].0, RUN_ID);
}

#[tokio::test]
async fn never_uses_a_provider_session_id_to_continue_governance_authority() {
    let admitter = StubAdmitter::admitted();
    let continuations = Arc::clone(&admitter.continuations);
    let calls = Arc::clone(&admitter.calls);
    let output = service(
        Ok("arn:aws:sts::111122223333:assumed-role/example-caller/next-session".to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(Some(held(CALLER, i64::MAX))),
        admitter,
    )
    .handle(event(Some(RUN_ID)), ENTRY_GATEWAY_ARN)
    .await;

    assert!(
        output
            .pointer(
                "/http/transformedGatewayRequest/headers/X-Amzn-Bedrock-AgentCore-Runtime-Session-Id"
            )
            .is_none()
    );
    assert_eq!(calls.lock().await[0].0, RUN_ID);
    assert!(continuations.lock().await.is_empty());
}

#[tokio::test]
async fn refuses_before_admission_when_identity_or_local_grants_are_unavailable() {
    for (identity, grants) in [
        (
            Err(EntryError::refused()),
            Ok(vec![json!({ "kind": "FlowGrant" })]),
        ),
        (Ok(CALLER.to_owned()), Err(EntryError::refused())),
    ] {
        let admitter = StubAdmitter::admitted();
        let calls = Arc::clone(&admitter.calls);
        let output = service(identity, grants, Ok(None), admitter)
            .handle(event(None), ENTRY_GATEWAY_ARN)
            .await;

        assert_eq!(
            output.pointer("/http/transformedGatewayResponse/statusCode"),
            Some(&json!(403))
        );
        assert!(calls.lock().await.is_empty());
    }
}

#[tokio::test]
async fn refuses_without_the_gateway_owned_entry_arn_or_a_valid_generated_run_id() {
    let output = service(
        Ok(CALLER.to_owned()),
        Ok(vec![json!({ "kind": "FlowGrant" })]),
        Ok(None),
        StubAdmitter::admitted(),
    )
    .handle(event(None), "")
    .await;
    assert_eq!(
        output.pointer("/http/transformedGatewayResponse/statusCode"),
        Some(&json!(403))
    );

    let output = EntryAdmission::new(
        HashMap::from([("example-target".to_owned(), RUNTIME_ARN.to_owned())]),
        StubIdentity(Ok(CALLER.to_owned())),
        StubGrants(Ok(vec![json!({ "kind": "FlowGrant" })])),
        StubHeld::new(Ok(None)),
        StubRunIds(Ok("too-short".to_owned())),
        StubAdmitter::admitted(),
    )
    .handle(event(None), ENTRY_GATEWAY_ARN)
    .await;
    assert_eq!(
        output.pointer("/http/transformedGatewayResponse/statusCode"),
        Some(&json!(403))
    );
}

#[tokio::test]
async fn records_a_refused_attempt_after_assigning_its_run_id() {
    let held = StubHeld::new(Ok(None));
    let refusals = Arc::clone(&held.refusals);
    let service = EntryAdmission::new(
        HashMap::from([("example-target".to_owned(), RUNTIME_ARN.to_owned())]),
        StubIdentity(Ok(CALLER.to_owned())),
        StubGrants(Ok(vec![json!({ "kind": "FlowGrant" })])),
        held,
        StubRunIds(Ok(RUN_ID.to_owned())),
        StubAdmitter {
            result: Err(EntryError::refused()),
            calls: Arc::new(Mutex::new(Vec::new())),
            launcher_calls: Arc::new(Mutex::new(Vec::new())),
            continuations: Arc::new(Mutex::new(Vec::new())),
        },
    );

    let output = service.handle(event(None), ENTRY_GATEWAY_ARN).await;

    assert_eq!(
        output.pointer("/http/transformedGatewayResponse/statusCode"),
        Some(&json!(403))
    );
    let refusals = refusals.lock().await;
    assert_eq!(refusals.len(), 1);
    assert_eq!(refusals[0].0, RUN_ID);
    assert_eq!(refusals[0].1.agent_ref, RUNTIME_ARN);
    assert_eq!(refusals[0].1.caller_principal, CALLER);
    assert_eq!(refusals[0].1.state, RunState::Refused);
    assert_eq!(refusals[0].1.expires_at, None);
}

#[tokio::test]
async fn records_a_refused_attempt_when_local_grants_are_unavailable() {
    let held = StubHeld::new(Ok(None));
    let refusals = Arc::clone(&held.refusals);
    let service = EntryAdmission::new(
        HashMap::from([("example-target".to_owned(), RUNTIME_ARN.to_owned())]),
        StubIdentity(Ok(CALLER.to_owned())),
        StubGrants(Err(EntryError::refused())),
        held,
        StubRunIds(Ok(RUN_ID.to_owned())),
        StubAdmitter::admitted(),
    );

    service.handle(event(None), ENTRY_GATEWAY_ARN).await;

    let refusals = refusals.lock().await;
    assert_eq!(refusals.len(), 1);
    assert_eq!(refusals[0].0, RUN_ID);
    assert_eq!(refusals[0].1.state, RunState::Refused);
}

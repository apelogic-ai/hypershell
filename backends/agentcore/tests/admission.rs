use aws_lc_rs::{
    encoding::{AsDer, PublicKeyX509Der},
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair, Ed25519KeyPair, KeyPair},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_agentcore::{
    admission::{
        AdmissionError, HeldAuthorityWriter, RunAdmitter, RunTokenSigner, RunTokenVerifier,
        RuntimeSessionStopper, cancel_run,
    },
    interceptor::{AuthorityStore, HeldRunAuthority, Interceptor, StoreError},
    run_status::RunState,
};
use hypershell_governor_core::authority::{
    AuthorityKeySet, AuthorityVerifier, BackendClock, SystemClock, canonicalize_json,
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex},
};

const BACKEND_ID: &str = "backend-example";
const AUTHORITY_KEY_ID: &str = "authority-key";
const RUN_TOKEN_KEY_ID: &str = "run-token-key";
const RUN_TOKEN_ISSUER: &str = "https://issuer.example.invalid";
const RUNTIME_AUDIENCE: &str = "runtime-audience";
const TOOL_AUDIENCE: &str = "tool-gateway-audience";
const RUNTIME_ARN: &str =
    "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/runtime-example";
const ROLE_ARN: &str = "arn:aws:iam::123456789012:role/runtime-caller";
const AGENT_ID: &str = "agent-authorized";
const HARNESS_ID: &str = "harness-authorized";

#[derive(Clone, Copy)]
struct FixedClock;

impl BackendClock for FixedClock {
    fn unix_nanoseconds(&self) -> i128 {
        1_800_000_000_000_000_000
    }
}

#[derive(Clone)]
struct LocalKmsSigner {
    key: Arc<EcdsaKeyPair>,
}

impl LocalKmsSigner {
    fn new() -> Self {
        Self {
            key: Arc::new(
                EcdsaKeyPair::generate(&ECDSA_P256_SHA256_ASN1_SIGNING)
                    .expect("local KMS signing key"),
            ),
        }
    }

    fn public_key_der(&self) -> Vec<u8> {
        let key: PublicKeyX509Der = self.key.public_key().as_der().expect("public key DER");
        key.as_ref().to_vec()
    }
}

impl RunTokenSigner for LocalKmsSigner {
    fn key_id(&self) -> &str {
        RUN_TOKEN_KEY_ID
    }

    fn sign(&self, message: &[u8]) -> impl Future<Output = Result<Vec<u8>, AdmissionError>> + Send {
        let key = Arc::clone(&self.key);
        let message = message.to_vec();
        async move {
            key.sign(&SystemRandom::new(), &message)
                .map(|signature| signature.as_ref().to_vec())
                .map_err(|_| AdmissionError::signing())
        }
    }
}

#[derive(Clone)]
struct InvalidDerSigner;

impl RunTokenSigner for InvalidDerSigner {
    fn key_id(&self) -> &str {
        RUN_TOKEN_KEY_ID
    }

    async fn sign(&self, _message: &[u8]) -> Result<Vec<u8>, AdmissionError> {
        Ok(vec![0x30, 0x00])
    }
}

#[derive(Clone, Default)]
struct MemoryAuthorityStore(Arc<Mutex<Option<HeldRunAuthority>>>);

impl AuthorityStore for MemoryAuthorityStore {
    async fn held_authority(&self, _run_id: &str) -> Result<Option<HeldRunAuthority>, StoreError> {
        Ok(self
            .0
            .lock()
            .expect("authority lock")
            .clone()
            .filter(|authority| authority.state.authorizes_tools()))
    }
}

impl HeldAuthorityWriter for MemoryAuthorityStore {
    async fn hold_authority(
        &self,
        _run_id: &str,
        authority: HeldRunAuthority,
        _expires_at: i64,
    ) -> Result<(), AdmissionError> {
        *self.0.lock().expect("authority lock") = Some(authority);
        Ok(())
    }

    async fn delete_authority(
        &self,
        _run_id: &str,
        caller_principal: &str,
    ) -> Result<(), AdmissionError> {
        let mut held = self.0.lock().expect("authority lock");
        if held
            .as_ref()
            .is_none_or(|authority| authority.caller_principal != caller_principal)
        {
            return Err(AdmissionError::storage());
        }
        let authority = held.as_mut().expect("checked held authority");
        authority.state = RunState::Cancelled;
        Ok(())
    }
}

type StopCall = (String, String, Option<String>);

#[derive(Clone, Default)]
struct RecordingStopper(Arc<Mutex<Vec<StopCall>>>);

impl RuntimeSessionStopper for RecordingStopper {
    async fn stop_session(
        &self,
        runtime_arn: &str,
        run_id: &str,
        qualifier: Option<&str>,
    ) -> Result<(), AdmissionError> {
        self.0.lock().expect("stop lock").push((
            runtime_arn.to_owned(),
            run_id.to_owned(),
            qualifier.map(str::to_owned),
        ));
        Ok(())
    }
}

#[derive(Clone, Default)]
struct FailingStopper(RecordingStopper);

impl RuntimeSessionStopper for FailingStopper {
    async fn stop_session(
        &self,
        runtime_arn: &str,
        runtime_session_id: &str,
        qualifier: Option<&str>,
    ) -> Result<(), AdmissionError> {
        self.0
            .stop_session(runtime_arn, runtime_session_id, qualifier)
            .await?;
        Err(AdmissionError::configuration())
    }
}

fn authority_fixture<C>(clock: C, not_after: &str) -> (AuthorityVerifier<C>, Value)
where
    C: BackendClock,
{
    let signer = Ed25519KeyPair::generate().expect("authority signing key");
    let keys = AuthorityKeySet::from_json(
        &json!({
            AUTHORITY_KEY_ID: {
                "kty": "OKP",
                "crv": "Ed25519",
                "x": URL_SAFE_NO_PAD.encode(signer.public_key().as_ref()),
            }
        })
        .to_string(),
    )
    .expect("authority key set");
    let verifier =
        AuthorityVerifier::new(keys, clock, BACKEND_ID.to_owned()).expect("authority verifier");
    let signed = json!({
        "grantId": "grant-example",
        "backendRef": { "id": BACKEND_ID },
        "workflowDigest": "sha256:workflow",
        "principal": {
            "agentRef": { "id": RUNTIME_ARN },
            "callerPrincipals": [ROLE_ARN]
        },
        "toolsByStep": { "step-example": ["allowed-tool"] },
        "loopBounds": {},
        "spendCap": { "amount": "1.00", "currency": "USD" },
        "policySequence": 1,
        "notAfter": not_after,
    });
    let canonical = canonicalize_json(&signed).expect("canonical grant");
    let signature = URL_SAFE_NO_PAD.encode(signer.sign(canonical.as_bytes()).as_ref());
    let grant = json!({
        "apiVersion": "v0",
        "kind": "FlowGrant",
        "metadata": {
            "id": "grant-example",
            "generation": 1,
            "resourceVersion": "version-example"
        },
        "spec": {
            "signed": signed,
            "signature": {
                "algorithm": "Ed25519",
                "keyId": AUTHORITY_KEY_ID,
                "value": signature
            }
        },
        "status": { "observedGeneration": 0, "conditions": [] }
    });
    (verifier, grant)
}

fn launcher_authority_fixture<C>(clock: C) -> (AuthorityVerifier<C>, Value)
where
    C: BackendClock,
{
    let signer = Ed25519KeyPair::generate().expect("authority signing key");
    let keys = AuthorityKeySet::from_json(
        &json!({
            AUTHORITY_KEY_ID: {
                "kty": "OKP",
                "crv": "Ed25519",
                "x": URL_SAFE_NO_PAD.encode(signer.public_key().as_ref()),
            }
        })
        .to_string(),
    )
    .expect("authority key set");
    let verifier =
        AuthorityVerifier::new(keys, clock, BACKEND_ID.to_owned()).expect("authority verifier");
    let signed = json!({
        "grantId": "grant-launcher",
        "backendRef": { "id": BACKEND_ID },
        "workflowDigest": "sha256:workflow",
        "principal": {
            "agentRef": { "id": AGENT_ID },
            "launcherRef": { "id": RUNTIME_ARN },
            "allowedHarnesses": [HARNESS_ID],
            "callerPrincipals": [ROLE_ARN]
        },
        "toolsByStep": { "step-example": ["allowed-tool", "agent-only-tool"] },
        "launcherToolsByStep": { "step-example": ["allowed-tool", "launcher-only-tool"] },
        "loopBounds": {},
        "spendCap": { "amount": "1.00", "currency": "USD" },
        "policySequence": 1,
        "notAfter": "2099-01-01T00:00:00Z",
    });
    let canonical = canonicalize_json(&signed).expect("canonical grant");
    let signature = URL_SAFE_NO_PAD.encode(signer.sign(canonical.as_bytes()).as_ref());
    let grant = json!({
        "apiVersion": "v0",
        "kind": "FlowGrant",
        "metadata": {
            "id": "grant-launcher",
            "generation": 1,
            "resourceVersion": "version-example"
        },
        "spec": {
            "signed": signed,
            "signature": {
                "algorithm": "Ed25519",
                "keyId": AUTHORITY_KEY_ID,
                "value": signature
            }
        },
        "status": { "observedGeneration": 0, "conditions": [] }
    });
    (verifier, grant)
}

fn call_event(token: &str) -> Value {
    json!({
        "mcp": {
            "gatewayRequest": {
                "headers": { "Authorization": format!("Bearer {token}") },
                "body": {
                    "jsonrpc": "2.0",
                    "id": 7,
                    "method": "tools/call",
                    "params": {
                        "name": "allowed-tool",
                        "arguments": {
                            "text": "hello",
                            "_hypershell": {
                                "runId": "forged-run",
                                "agent": "agent-forged",
                                "harness": "harness-forged"
                            }
                        }
                    }
                }
            }
        }
    })
}

#[tokio::test]
async fn launcher_token_binds_agent_and_harness_and_ignores_forged_request_names() {
    let (authority_verifier, grant) = launcher_authority_fixture(SystemClock);
    let signer = LocalKmsSigner::new();
    let store = MemoryAuthorityStore::default();
    let admitted = RunAdmitter::new(
        authority_verifier,
        SystemClock,
        signer.clone(),
        store.clone(),
        RUN_TOKEN_ISSUER,
        [RUNTIME_AUDIENCE, TOOL_AUDIENCE],
        300,
        120,
    )
    .admit_launcher(
        "run-launcher",
        &[grant],
        RUNTIME_ARN,
        ROLE_ARN,
        AGENT_ID,
        HARNESS_ID,
    )
    .await
    .expect("launcher run is admitted");

    let claims = RunTokenVerifier::new(
        RUN_TOKEN_KEY_ID,
        signer.public_key_der(),
        RUN_TOKEN_ISSUER,
        TOOL_AUDIENCE,
        SystemClock,
    )
    .expect("run token verifier")
    .verify(admitted.token())
    .expect("launcher token verifies");
    assert_eq!(claims.agent_id(), Some(AGENT_ID));
    assert_eq!(claims.harness_id(), Some(HARNESS_ID));

    let held = store
        .held_authority("run-launcher")
        .await
        .expect("store read")
        .expect("held authority");
    assert_eq!(held.agent_id.as_deref(), Some(AGENT_ID));
    assert_eq!(held.harness_id.as_deref(), Some(HARNESS_ID));
    assert_eq!(held.allowed_tools, ["allowed-tool"]);

    let interceptor = Interceptor::new(
        RUN_TOKEN_KEY_ID,
        signer.public_key_der(),
        RUN_TOKEN_ISSUER,
        TOOL_AUDIENCE,
        store,
    )
    .expect("interceptor");
    let output = interceptor
        .handle(call_event(admitted.token()))
        .await
        .expect("the signed token identity, not forged request names, is used");
    assert!(output.pointer("/mcp/transformedGatewayRequest").is_some());
}

#[tokio::test]
async fn mints_a_jose_es256_token_from_a_der_signature() {
    let (authority_verifier, grant) = authority_fixture(FixedClock, "2099-01-01T00:00:00Z");
    let signer = LocalKmsSigner::new();
    let store = MemoryAuthorityStore::default();
    let admitter = RunAdmitter::new(
        authority_verifier,
        FixedClock,
        signer.clone(),
        store.clone(),
        RUN_TOKEN_ISSUER,
        [RUNTIME_AUDIENCE, TOOL_AUDIENCE],
        300,
        120,
    );

    let admitted = admitter
        .admit("run-example", &[grant], RUNTIME_ARN, ROLE_ARN)
        .await
        .expect("run is admitted");

    let signature = admitted.token().rsplit('.').next().expect("JWT signature");
    assert_eq!(
        URL_SAFE_NO_PAD
            .decode(signature)
            .expect("JOSE signature")
            .len(),
        64
    );
    let claims = RunTokenVerifier::new(
        RUN_TOKEN_KEY_ID,
        signer.public_key_der(),
        RUN_TOKEN_ISSUER,
        TOOL_AUDIENCE,
        FixedClock,
    )
    .expect("run token verifier")
    .verify(admitted.token())
    .expect("in-account key verifies token");
    assert_eq!(claims.run_id(), "run-example");
    assert_eq!(claims.grant_digest(), admitted.grant_digest());
    assert_eq!(claims.runtime_arn(), RUNTIME_ARN);
    assert_eq!(claims.agent_id(), None);
    assert_eq!(claims.harness_id(), None);
    assert_eq!(claims.issuer(), RUN_TOKEN_ISSUER);
    assert_eq!(claims.audiences(), [RUNTIME_AUDIENCE, TOOL_AUDIENCE]);
    assert_token_matches_contract(admitted.token());

    let other_key = LocalKmsSigner::new();
    assert!(
        RunTokenVerifier::new(
            RUN_TOKEN_KEY_ID,
            other_key.public_key_der(),
            RUN_TOKEN_ISSUER,
            TOOL_AUDIENCE,
            FixedClock,
        )
        .expect("other verifier")
        .verify(admitted.token())
        .is_err()
    );
    let held = store
        .held_authority("run-example")
        .await
        .expect("store read")
        .expect("held authority");
    assert_eq!(held.grant_digest, admitted.grant_digest());
    assert_eq!(held.runtime_arn, RUNTIME_ARN);
    assert_eq!(held.caller_principal, ROLE_ARN);
    assert_eq!(held.agent_id, None);
    assert_eq!(held.harness_id, None);
    assert_eq!(held.state, RunState::Admitted);
    assert_eq!(held.created_at, 1_800_000_000);
    assert_eq!(held.updated_at, 1_800_000_000);
    assert!(held.expires_at > 0);
    assert_eq!(held.allowed_tools, ["allowed-tool"]);

    let continued = admitter
        .continue_run(
            "run-example",
            &held,
            "arn:aws:sts::123456789012:assumed-role/runtime-caller/next-session",
        )
        .await
        .expect("the same IAM role continues its held run");
    assert!(
        RunTokenVerifier::new(
            RUN_TOKEN_KEY_ID,
            signer.public_key_der(),
            RUN_TOKEN_ISSUER,
            RUNTIME_AUDIENCE,
            FixedClock,
        )
        .expect("run token verifier")
        .verify(continued.token())
        .is_ok()
    );
    assert!(
        admitter
            .continue_run(
                "run-example",
                &held,
                "arn:aws:iam::123456789012:role/other-caller",
            )
            .await
            .is_err()
    );
}

fn assert_token_matches_contract(token: &str) {
    let openapi: Value =
        serde_json::from_str(include_str!("../../../contract/run-api/v0/openapi.json"))
            .expect("run API contract");
    let schema = openapi
        .pointer("/components/schemas/RunTokenClaims")
        .expect("run-token claims schema");
    let payload = token.split('.').nth(1).expect("JWT payload");
    let claims: Value = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(payload)
            .expect("base64url JWT payload"),
    )
    .expect("JWT claims");
    let validator = jsonschema::validator_for(schema).expect("run-token claims validator");
    let errors = validator
        .iter_errors(&claims)
        .map(|error| error.to_string())
        .collect::<Vec<_>>();

    assert!(errors.is_empty(), "invalid run-token claims: {errors:?}");
}

#[tokio::test]
async fn refuses_a_token_lifetime_without_the_full_call_window() {
    let (authority_verifier, grant) = authority_fixture(FixedClock, "2027-01-15T08:02:00Z");
    let result = RunAdmitter::new(
        authority_verifier,
        FixedClock,
        LocalKmsSigner::new(),
        MemoryAuthorityStore::default(),
        RUN_TOKEN_ISSUER,
        [RUNTIME_AUDIENCE, TOOL_AUDIENCE],
        300,
        60,
    )
    .admit("run-example", &[grant], RUNTIME_ARN, ROLE_ARN)
    .await;

    assert_eq!(
        result.expect_err("the token needs more than the sixty-second tail plus the call"),
        AdmissionError::configuration()
    );
}

#[tokio::test]
async fn refuses_a_malformed_der_signature() {
    let (authority_verifier, grant) = authority_fixture(FixedClock, "2099-01-01T00:00:00Z");
    let result = RunAdmitter::new(
        authority_verifier,
        FixedClock,
        InvalidDerSigner,
        MemoryAuthorityStore::default(),
        RUN_TOKEN_ISSUER,
        [RUNTIME_AUDIENCE, TOOL_AUDIENCE],
        300,
        120,
    )
    .admit("run-example", &[grant], RUNTIME_ARN, ROLE_ARN)
    .await;

    assert_eq!(
        result.expect_err("malformed DER is refused"),
        AdmissionError::signing()
    );
}

#[tokio::test]
async fn cancelling_removes_authority_before_stopping_the_session() {
    let (authority_verifier, grant) = authority_fixture(SystemClock, "2099-01-01T00:00:00Z");
    let signer = LocalKmsSigner::new();
    let store = MemoryAuthorityStore::default();
    let admitted = RunAdmitter::new(
        authority_verifier,
        SystemClock,
        signer.clone(),
        store.clone(),
        RUN_TOKEN_ISSUER,
        [RUNTIME_AUDIENCE, TOOL_AUDIENCE],
        300,
        120,
    )
    .admit("run-example", &[grant], RUNTIME_ARN, ROLE_ARN)
    .await
    .expect("run is admitted");
    let interceptor = Interceptor::new(
        RUN_TOKEN_KEY_ID,
        signer.public_key_der(),
        RUN_TOKEN_ISSUER,
        TOOL_AUDIENCE,
        store.clone(),
    )
    .expect("interceptor");
    let allowed = interceptor
        .handle(call_event(admitted.token()))
        .await
        .expect("allowed tool call");
    assert!(allowed.pointer("/mcp/transformedGatewayRequest").is_some());

    let stopper = RecordingStopper::default();
    let runtime_endpoints = HashMap::from([(RUNTIME_ARN.to_owned(), "LIVE".to_owned())]);
    assert!(
        cancel_run(
            &store,
            &stopper,
            "run-example",
            RUNTIME_ARN,
            Some("provider-session"),
            "arn:aws:iam::123456789012:role/other-caller",
            &runtime_endpoints,
        )
        .await
        .is_err()
    );
    assert!(stopper.0.lock().expect("stop lock").is_empty());
    {
        let mut held = store.0.lock().expect("authority lock");
        let authority = held.as_mut().expect("held authority");
        authority.state = RunState::Responded;
        authority.updated_at = 1_800_000_050;
    }
    cancel_run(
        &store,
        &stopper,
        "run-example",
        RUNTIME_ARN,
        Some("provider-session"),
        ROLE_ARN,
        &runtime_endpoints,
    )
    .await
    .expect("run is cancelled");

    let refused = interceptor
        .handle(call_event(admitted.token()))
        .await
        .expect("refusal response");
    assert!(refused.pointer("/mcp/transformedGatewayResponse").is_some());
    assert_eq!(
        store
            .0
            .lock()
            .expect("authority lock")
            .as_ref()
            .expect("cancelled status row remains")
            .state,
        RunState::Cancelled
    );
    assert_eq!(
        *stopper.0.lock().expect("stop lock"),
        vec![(
            RUNTIME_ARN.to_owned(),
            "provider-session".to_owned(),
            Some("LIVE".to_owned())
        )]
    );
}

#[tokio::test]
async fn cancellation_stays_successful_without_a_provider_session_or_when_stop_fails() {
    let runtime_endpoints = HashMap::from([(RUNTIME_ARN.to_owned(), "DEFAULT".to_owned())]);
    for (runtime_session_id, stopper_fails) in [(None, false), (Some("provider-session"), true)] {
        let (authority_verifier, grant) = authority_fixture(SystemClock, "2099-01-01T00:00:00Z");
        let store = MemoryAuthorityStore::default();
        RunAdmitter::new(
            authority_verifier,
            SystemClock,
            LocalKmsSigner::new(),
            store.clone(),
            RUN_TOKEN_ISSUER,
            [RUNTIME_AUDIENCE, TOOL_AUDIENCE],
            300,
            120,
        )
        .admit("run-example", &[grant], RUNTIME_ARN, ROLE_ARN)
        .await
        .expect("run is admitted");

        let recording = RecordingStopper::default();
        let failing = FailingStopper(recording.clone());
        if stopper_fails {
            cancel_run(
                &store,
                &failing,
                "run-example",
                RUNTIME_ARN,
                runtime_session_id,
                ROLE_ARN,
                &runtime_endpoints,
            )
            .await
            .expect("provider stop failure cannot undo governance cancellation");
        } else {
            cancel_run(
                &store,
                &recording,
                "run-example",
                RUNTIME_ARN,
                runtime_session_id,
                ROLE_ARN,
                &runtime_endpoints,
            )
            .await
            .expect("a provider session is optional for governance cancellation");
        }

        assert_eq!(
            store
                .0
                .lock()
                .expect("authority lock")
                .as_ref()
                .expect("cancelled status row remains")
                .state,
            RunState::Cancelled
        );
        assert_eq!(
            recording.0.lock().expect("stop lock").len(),
            usize::from(runtime_session_id.is_some())
        );
        if runtime_session_id.is_some() {
            assert_eq!(
                recording.0.lock().expect("stop lock")[0].2.as_deref(),
                Some("DEFAULT")
            );
        }
    }
}

#[tokio::test]
async fn cancellation_stays_successful_when_the_runtime_endpoint_is_unmapped() {
    let (authority_verifier, grant) = authority_fixture(SystemClock, "2099-01-01T00:00:00Z");
    let store = MemoryAuthorityStore::default();
    RunAdmitter::new(
        authority_verifier,
        SystemClock,
        LocalKmsSigner::new(),
        store.clone(),
        RUN_TOKEN_ISSUER,
        [RUNTIME_AUDIENCE, TOOL_AUDIENCE],
        300,
        120,
    )
    .admit("run-example", &[grant], RUNTIME_ARN, ROLE_ARN)
    .await
    .expect("run is admitted");

    let stopper = RecordingStopper::default();
    cancel_run(
        &store,
        &stopper,
        "run-example",
        RUNTIME_ARN,
        Some("provider-session"),
        ROLE_ARN,
        &HashMap::new(),
    )
    .await
    .expect("an unmapped endpoint cannot prevent governance cancellation");

    assert_eq!(
        store
            .0
            .lock()
            .expect("authority lock")
            .as_ref()
            .expect("cancelled status row remains")
            .state,
        RunState::Cancelled
    );
    assert!(stopper.0.lock().expect("stop lock").is_empty());
}

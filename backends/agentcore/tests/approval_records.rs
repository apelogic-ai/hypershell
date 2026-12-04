use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_agentcore::{
    approval::{
        ApprovalApplication, ApprovalError, ApprovalRecordClient, ApprovalStore,
        HttpApprovalRecordClient, StoredApproval, apply_approval_record, complete_renewal,
        sync_approval_records,
    },
    run_status::{RunRecord, RunState},
    startup::RegistrationSecret,
};
use hypershell_governor_core::{
    authority::{AuthorityKeySet, AuthorityVerifier, BackendClock, canonicalize_json},
    envelope::{DifferenceClassification, ParameterDifference, ParameterValue},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    convert::Infallible,
    future::Future,
    io::{self, Read, Write},
    net::TcpListener,
    sync::{Arc, Mutex},
    thread,
};

const BACKEND_ID: &str = "backend-example";
const KEY_ID: &str = "authority-key";
const RUN_ID: &str = "run-example";
const REQUEST_DIGEST: &str =
    "sha256:1111111111111111111111111111111111111111111111111111111111111111";

#[derive(Clone, Copy)]
struct FixedClock;

impl BackendClock for FixedClock {
    fn unix_nanoseconds(&self) -> i128 {
        1_800_000_000_000_000_000
    }
}

#[derive(Clone, Default)]
struct MemoryStore(Arc<Mutex<HashMap<String, RunRecord>>>);

#[derive(Clone)]
struct StaticClient(Vec<Value>);

impl ApprovalRecordClient for StaticClient {
    type Error = Infallible;

    fn approval_records(
        &self,
        _registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<Value>, Self::Error>> + Send {
        let records = self.0.clone();
        async move { Ok(records) }
    }
}

impl ApprovalStore for MemoryStore {
    fn approval_run(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<RunRecord>, ApprovalError>> + Send {
        let rows = Arc::clone(&self.0);
        let run_id = run_id.to_owned();
        async move { Ok(rows.lock().expect("rows").get(&run_id).cloned()) }
    }

    fn apply_or_replay(
        &self,
        run_id: &str,
        application: ApprovalApplication,
    ) -> impl Future<Output = Result<(), ApprovalError>> + Send {
        let rows = Arc::clone(&self.0);
        let run_id = run_id.to_owned();
        async move {
            let mut rows = rows.lock().expect("rows");
            let row = rows.get_mut(&run_id).ok_or_else(ApprovalError::conflict)?;
            if row.state == RunState::Held
                && row.request_digest.as_deref() == Some(&application.request_digest)
                && row
                    .expires_at
                    .is_some_and(|expiry| expiry > application.updated_at)
            {
                row.state = application.state;
                row.updated_at = application.updated_at;
                row.expires_at = Some(application.expires_at);
                row.approval = Some(application.approval);
                return Ok(());
            }
            if row.state == application.state
                && row.request_digest.as_deref() == Some(&application.request_digest)
                && row.expires_at == Some(application.expires_at)
                && row.approval.as_ref() == Some(&application.approval)
            {
                return Ok(());
            }
            Err(ApprovalError::conflict())
        }
    }
}

fn held_record() -> RunRecord {
    RunRecord {
        agent_ref: "agent-example".to_owned(),
        caller_principal: "caller-example".to_owned(),
        state: RunState::Held,
        created_at: 1_800_000_000,
        updated_at: 1_800_000_000,
        expires_at: Some(1_800_000_600),
        caller: BTreeMap::from([("principal".to_owned(), "caller-example".to_owned())]),
        request_digest: Some(REQUEST_DIGEST.to_owned()),
        differences: vec![ParameterDifference {
            parameter: "open-parameter".to_owned(),
            requested: quantity("15"),
            allowed: Some(quantity("10")),
            ceiling: Some(quantity("20")),
            classification: DifferenceClassification::Approvable,
            approvers: BTreeSet::from(["approver-example".to_owned()]),
            grant: Some(quantity("15")),
        }],
        approval: None,
    }
}

fn quantity(value: &str) -> ParameterValue {
    ParameterValue::Quantity {
        value: value.to_owned(),
        unit: "unit-example".to_owned(),
    }
}

fn fixture() -> (Ed25519KeyPair, AuthorityVerifier<FixedClock>) {
    let signer = Ed25519KeyPair::generate().expect("signer");
    let keys = AuthorityKeySet::from_json(
        &json!({
            KEY_ID: {
                "kty": "OKP",
                "crv": "Ed25519",
                "x": URL_SAFE_NO_PAD.encode(signer.public_key().as_ref()),
            }
        })
        .to_string(),
    )
    .expect("keys");
    let verifier =
        AuthorityVerifier::new(keys, FixedClock, BACKEND_ID.to_owned()).expect("verifier");
    (signer, verifier)
}

#[expect(
    clippy::too_many_arguments,
    reason = "the test fixture exposes each signed field under mutation"
)]
fn approval(
    signer: &Ed25519KeyPair,
    decision: &str,
    run_ref: &str,
    subject_ref: &str,
    request_digest: &str,
    grants: Vec<Value>,
    use_by: i64,
    single_use: bool,
    approval_id: &str,
) -> Value {
    let use_by = jiff::Timestamp::from_second(use_by)
        .expect("use-by")
        .to_string();
    let not_after = jiff::Timestamp::from_second(1_800_000_500)
        .expect("not-after")
        .to_string();
    let signed = json!({
        "approvalId": approval_id,
        "backendRef": { "id": BACKEND_ID },
        "runRef": { "id": run_ref },
        "decisionRequestId": RUN_ID,
        "subjectRef": subject_ref,
        "decision": decision,
        "notAfter": not_after,
        "heldRun": {
            "requestDigest": request_digest,
            "grantedDifferences": grants,
            "approverRef": "approver-example",
            "useBy": use_by,
            "singleUse": single_use
        }
    });
    let canonical = canonicalize_json(&signed).expect("canonical signed approval");
    let signature = URL_SAFE_NO_PAD.encode(signer.sign(canonical.as_bytes()).as_ref());
    json!({
        "apiVersion": "v0",
        "kind": "ApprovalRecord",
        "metadata": {
            "id": approval_id,
            "generation": 1,
            "resourceVersion": format!("{approval_id}-version")
        },
        "spec": {
            "signed": signed,
            "signature": {
                "algorithm": "Ed25519",
                "keyId": KEY_ID,
                "value": signature
            }
        },
        "status": { "observedGeneration": 0, "conditions": [] }
    })
}

fn resign(signer: &Ed25519KeyPair, record: &mut Value) {
    let signed = &record["spec"]["signed"];
    let canonical = canonicalize_json(signed).expect("canonical signed approval");
    record["spec"]["signature"]["value"] =
        json!(URL_SAFE_NO_PAD.encode(signer.sign(canonical.as_bytes()).as_ref()));
}

fn exact_grant(value: &str) -> Vec<Value> {
    vec![json!({
        "parameter": "open-parameter",
        "grant": { "kind": "quantity", "value": value, "unit": "unit-example" }
    })]
}

fn store_with(record: RunRecord) -> MemoryStore {
    MemoryStore(Arc::new(Mutex::new(HashMap::from([(
        RUN_ID.to_owned(),
        record,
    )]))))
}

async fn apply(
    verifier: &AuthorityVerifier<FixedClock>,
    store: &MemoryStore,
    record: Value,
) -> Result<RunRecord, ApprovalError> {
    apply_approval_record(&FixedClock, verifier, store, record).await
}

#[tokio::test]
async fn verifies_stores_and_exactly_replays_approval_or_denial() {
    let (signer, verifier) = fixture();
    let store = store_with(held_record());
    let approved = approval(
        &signer,
        "approved",
        RUN_ID,
        RUN_ID,
        REQUEST_DIGEST,
        exact_grant("15"),
        1_800_000_300,
        true,
        "approval-example",
    );
    let first = apply(&verifier, &store, approved.clone())
        .await
        .expect("approved record");
    assert_eq!(first.state, RunState::Approved);
    assert_eq!(first.updated_at, 1_800_000_000);
    assert_eq!(first.expires_at, Some(1_800_000_300));
    assert!(!first.state.authorizes_tools());
    let stored = first.approval.as_ref().expect("stored approval");
    assert_eq!(stored.id, "approval-example");
    assert_eq!(stored.document, approved);
    assert!(stored.digest.starts_with("sha256:"));
    assert_eq!(
        apply(&verifier, &store, stored.document.clone())
            .await
            .expect("exact replay"),
        first
    );

    let denied_store = store_with(held_record());
    let denied = approval(
        &signer,
        "denied",
        RUN_ID,
        RUN_ID,
        REQUEST_DIGEST,
        vec![],
        1_800_000_300,
        true,
        "denial-example",
    );
    let denied = apply(&verifier, &denied_store, denied)
        .await
        .expect("denied record");
    assert_eq!(denied.state, RunState::Refused);
    assert!(!denied.state.authorizes_tools());
    assert_eq!(denied.approval.expect("stored denial").id, "denial-example");
}

#[tokio::test]
async fn rejects_invalid_or_mismatched_approval_authority() {
    let (signer, verifier) = fixture();
    let mut bad_signature = approval(
        &signer,
        "approved",
        RUN_ID,
        RUN_ID,
        REQUEST_DIGEST,
        exact_grant("15"),
        1_800_000_300,
        true,
        "bad-signature",
    );
    bad_signature["spec"]["signature"]["value"] = json!("invalid");
    let mut wrong_approver = approval(
        &signer,
        "approved",
        RUN_ID,
        RUN_ID,
        REQUEST_DIGEST,
        exact_grant("15"),
        1_800_000_300,
        true,
        "wrong-approver",
    );
    wrong_approver["spec"]["signed"]["heldRun"]["approverRef"] = json!("approver-not-named");
    resign(&signer, &mut wrong_approver);

    let cases = vec![
        bad_signature,
        wrong_approver,
        approval(
            &signer,
            "approved",
            "another-run",
            RUN_ID,
            REQUEST_DIGEST,
            exact_grant("15"),
            1_800_000_300,
            true,
            "wrong-run",
        ),
        approval(
            &signer,
            "approved",
            RUN_ID,
            RUN_ID,
            &format!("sha256:{}", "2".repeat(64)),
            exact_grant("15"),
            1_800_000_300,
            true,
            "wrong-digest",
        ),
        approval(
            &signer,
            "approved",
            RUN_ID,
            RUN_ID,
            REQUEST_DIGEST,
            exact_grant("21"),
            1_800_000_300,
            true,
            "above-ceiling",
        ),
        approval(
            &signer,
            "approved",
            RUN_ID,
            RUN_ID,
            REQUEST_DIGEST,
            vec![],
            1_800_000_300,
            true,
            "missing-grant",
        ),
        approval(
            &signer,
            "approved",
            RUN_ID,
            RUN_ID,
            REQUEST_DIGEST,
            [exact_grant("15"), exact_grant("15")].concat(),
            1_800_000_300,
            true,
            "duplicate-grant",
        ),
        approval(
            &signer,
            "approved",
            RUN_ID,
            RUN_ID,
            REQUEST_DIGEST,
            exact_grant("15"),
            1_800_000_000,
            true,
            "expired-use-by",
        ),
        approval(
            &signer,
            "approved",
            RUN_ID,
            RUN_ID,
            REQUEST_DIGEST,
            exact_grant("15"),
            1_800_000_300,
            false,
            "multiple-use",
        ),
        approval(
            &signer,
            "denied",
            RUN_ID,
            RUN_ID,
            REQUEST_DIGEST,
            exact_grant("15"),
            1_800_000_300,
            true,
            "denied-with-grant",
        ),
    ];

    for record in cases {
        let store = store_with(held_record());
        assert!(apply(&verifier, &store, record).await.is_err());
        let row = store.0.lock().expect("rows")[RUN_ID].clone();
        assert_eq!(row.state, RunState::Held);
        assert!(row.approval.is_none());
    }
}

#[tokio::test]
async fn refuses_expired_non_held_and_conflicting_replays() {
    let (signer, verifier) = fixture();
    let approved = approval(
        &signer,
        "approved",
        RUN_ID,
        RUN_ID,
        REQUEST_DIGEST,
        exact_grant("15"),
        1_800_000_300,
        true,
        "approval-example",
    );

    let mut expired = held_record();
    expired.expires_at = Some(1_800_000_000);
    assert!(
        apply(&verifier, &store_with(expired), approved.clone())
            .await
            .is_err()
    );

    let mut admitted = held_record();
    admitted.state = RunState::Admitted;
    assert!(
        apply(&verifier, &store_with(admitted), approved.clone())
            .await
            .is_err()
    );

    let store = store_with(held_record());
    apply(&verifier, &store, approved)
        .await
        .expect("first approval");
    let same_id_changed_record = approval(
        &signer,
        "approved",
        RUN_ID,
        RUN_ID,
        REQUEST_DIGEST,
        exact_grant("15"),
        1_800_000_400,
        true,
        "approval-example",
    );
    assert!(
        apply(&verifier, &store, same_id_changed_record)
            .await
            .is_err()
    );
    let other = approval(
        &signer,
        "approved",
        RUN_ID,
        RUN_ID,
        REQUEST_DIGEST,
        exact_grant("15"),
        1_800_000_300,
        true,
        "another-approval",
    );
    assert!(apply(&verifier, &store, other).await.is_err());
}

#[test]
fn stored_approval_is_semantically_exact() {
    let approval = StoredApproval {
        id: "approval-example".to_owned(),
        digest: format!("sha256:{}", "1".repeat(64)),
        document: json!({ "kind": "ApprovalRecord" }),
    };
    assert_eq!(approval.clone(), approval);
}

#[tokio::test]
async fn fetches_paginated_approvals_with_governor_identity() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("listener");
    let address = listener.local_addr().expect("address");
    let captured = Arc::new(Mutex::new(Vec::new()));
    let server_capture = Arc::clone(&captured);
    let server = thread::spawn(move || {
        for body in [
            json!({
                "items": [{ "kind": "DiscoveryRequest", "metadata": {} }],
                "continue": "next-page"
            }),
            json!({
                "items": [{
                    "kind": "ApprovalRecord",
                    "marker": "expected",
                    "spec": { "signed": { "heldRun": {} } }
                }]
            }),
        ] {
            let (mut stream, _) = listener.accept().expect("request");
            let mut request = Vec::new();
            let mut buffer = [0_u8; 4096];
            loop {
                let read = stream.read(&mut buffer).expect("read");
                request.extend_from_slice(&buffer[..read]);
                if request.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            server_capture
                .lock()
                .expect("capture")
                .push(String::from_utf8(request).expect("request text"));
            let body = body.to_string();
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            )
            .expect("response");
        }
    });
    let registration = RegistrationSecret {
        backend_credential: "credential-example".to_owned(),
        session_id: "session-example".to_owned(),
        lease_generation: "7".to_owned(),
        backend_id: BACKEND_ID.to_owned(),
    };

    let records = HttpApprovalRecordClient::new(format!("http://{address}"))
        .approval_records(&registration)
        .await
        .expect("approval resources");
    server.join().expect("server");

    assert_eq!(
        records,
        vec![json!({
            "kind": "ApprovalRecord",
            "marker": "expected",
            "spec": { "signed": { "heldRun": {} } }
        })]
    );
    let requests = captured.lock().expect("capture");
    assert_eq!(requests.len(), 2);
    assert!(requests[0].starts_with("GET /api/v1/governor/resources?limit=100 HTTP/1.1"));
    assert!(
        requests[1]
            .starts_with("GET /api/v1/governor/resources?limit=100&continue=next-page HTTP/1.1")
    );
    for request in requests.iter() {
        let lower = request.to_ascii_lowercase();
        assert!(lower.contains("authorization: bearer credential-example"));
        assert!(lower.contains("x-governor-session: session-example"));
        assert!(lower.contains("x-governor-lease-generation: 7"));
        assert!(lower.contains("x-request-id: backend-example-approval-sync"));
    }
}

#[tokio::test]
async fn sync_rejects_one_bad_record_without_blocking_a_valid_decision() {
    let (signer, verifier) = fixture();
    let mut invalid = approval(
        &signer,
        "approved",
        RUN_ID,
        RUN_ID,
        REQUEST_DIGEST,
        exact_grant("15"),
        1_800_000_300,
        true,
        "invalid-approval",
    );
    invalid["spec"]["signature"]["value"] = json!("invalid");
    let valid = approval(
        &signer,
        "approved",
        RUN_ID,
        RUN_ID,
        REQUEST_DIGEST,
        exact_grant("15"),
        1_800_000_300,
        true,
        "approval-example",
    );
    let store = store_with(held_record());
    let registration = RegistrationSecret {
        backend_credential: "credential-example".to_owned(),
        session_id: "session-example".to_owned(),
        lease_generation: "7".to_owned(),
        backend_id: BACKEND_ID.to_owned(),
    };

    assert_eq!(
        sync_approval_records(
            &FixedClock,
            &verifier,
            &registration,
            &StaticClient(vec![invalid, valid]),
            &store,
        )
        .await
        .expect("sync continues"),
        1
    );
    assert_eq!(
        store.0.lock().expect("rows")[RUN_ID].state,
        RunState::Approved
    );
}

#[tokio::test]
async fn signed_approval_and_denial_apply_when_discovery_fails() {
    for (decision, grants, expected_state) in [
        ("approved", exact_grant("15"), RunState::Approved),
        ("denied", vec![], RunState::Refused),
    ] {
        let (signer, verifier) = fixture();
        let record = approval(
            &signer,
            decision,
            RUN_ID,
            RUN_ID,
            REQUEST_DIGEST,
            grants,
            1_800_000_300,
            true,
            &format!("{decision}-example"),
        );
        let store = store_with(held_record());
        let registration = RegistrationSecret {
            backend_credential: "credential-example".to_owned(),
            session_id: "session-example".to_owned(),
            lease_generation: "7".to_owned(),
            backend_id: BACKEND_ID.to_owned(),
        };

        let result = complete_renewal(
            Err(io::Error::other("Inventory discovery failed.").into()),
            async {
                sync_approval_records(
                    &FixedClock,
                    &verifier,
                    &registration,
                    &StaticClient(vec![record]),
                    &store,
                )
                .await
                .map(|_| ())
                .map_err(|error| -> lambda_runtime::Error { error.into() })
            },
        )
        .await;

        assert_eq!(
            result.expect_err("discovery error").to_string(),
            "Inventory discovery failed."
        );
        assert_eq!(store.0.lock().expect("rows")[RUN_ID].state, expected_state);
    }
}

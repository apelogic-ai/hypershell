use hypershell_agentcore::{
    run_admission_report::{
        AdmittedRun, AdmittedRunReporter, AdmittedRunStore, RunReportError, report_admitted_runs,
        report_body,
    },
    startup::RegistrationSecret,
};
use serde_json::json;
use std::{
    future::Future,
    sync::{Arc, Mutex},
};

const INVOKER: &str = "arn:aws:iam::123456789012:role/backend-renewal";
const CALLER: &str = "arn:aws:iam::123456789012:role/customer-caller";

fn registration() -> RegistrationSecret {
    RegistrationSecret {
        backend_id: "backend-one".into(),
        backend_credential: "credential-one".into(),
        session_id: "session-one".into(),
        lease_generation: "1".into(),
    }
}

fn run(run_id: &str, caller: &str, state: &str) -> AdmittedRun {
    AdmittedRun {
        run_id: run_id.into(),
        grant_digest: Some(format!("sha256:{}", "a".repeat(64))),
        agent_ref: "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example".into(),
        harness_id: None,
        caller_principal: caller.into(),
        state: state.into(),
        created_at: 1_765_620_000,
        updated_at: 1_765_620_005,
    }
}

#[derive(Clone, Default)]
struct MemoryStore {
    pending: Arc<Mutex<Vec<AdmittedRun>>>,
    marked: Arc<Mutex<Vec<(String, String, String)>>>,
}

impl AdmittedRunStore for MemoryStore {
    fn pending_reports(
        &self,
    ) -> impl Future<Output = Result<Vec<AdmittedRun>, RunReportError>> + Send {
        let pending = self.pending.lock().expect("pending").clone();
        async move { Ok(pending) }
    }

    fn mark_reported(
        &self,
        run: &AdmittedRun,
        grant_digest: &str,
    ) -> impl Future<Output = Result<(), RunReportError>> + Send {
        let marked = Arc::clone(&self.marked);
        let entry = (
            run.run_id.clone(),
            run.state.clone(),
            grant_digest.to_owned(),
        );
        async move {
            marked.lock().expect("marked").push(entry);
            Ok(())
        }
    }
}

#[derive(Clone, Default)]
struct MemoryReporter {
    sent: Arc<Mutex<Vec<(String, serde_json::Value)>>>,
    refuses: Option<String>,
}

impl AdmittedRunReporter for MemoryReporter {
    fn report(
        &self,
        _registration: &RegistrationSecret,
        run_id: &str,
        body: &serde_json::Value,
    ) -> impl Future<Output = Result<(), RunReportError>> + Send {
        let sent = Arc::clone(&self.sent);
        let entry = (run_id.to_owned(), body.clone());
        let refused = self.refuses.as_deref() == Some(run_id);
        async move {
            sent.lock().expect("sent").push(entry);
            if refused { Err(RunReportError) } else { Ok(()) }
        }
    }
}

#[test]
fn the_report_carries_only_identifiers_the_caller_the_state_and_times() {
    let body = report_body(&run("run-1", CALLER, "running"), "sha256:abc").expect("body");
    assert_eq!(
        body,
        json!({
            "grantDigest": "sha256:abc",
            "agentRef": { "id": "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example" },
            "caller": { "principal": CALLER },
            "state": "running",
            "startedAt": "2025-12-13T10:00:00Z",
            "updatedAt": "2025-12-13T10:00:05Z",
        })
    );
    let mut with_harness = run("run-1", CALLER, "running");
    with_harness.harness_id = Some("harness-1".into());
    assert_eq!(
        report_body(&with_harness, "sha256:abc").expect("body")["harnessId"],
        "harness-1"
    );
}

#[tokio::test]
async fn a_run_is_marked_reported_only_after_the_control_plane_accepts_it() {
    let store = MemoryStore::default();
    store
        .pending
        .lock()
        .expect("pending")
        .push(run("run-1", CALLER, "running"));
    let reporter = MemoryReporter::default();

    report_admitted_runs(&registration(), Some(INVOKER), &store, &reporter)
        .await
        .expect("reports");

    assert_eq!(reporter.sent.lock().expect("sent").len(), 1);
    assert_eq!(
        *store.marked.lock().expect("marked"),
        [(
            "run-1".into(),
            "running".into(),
            format!("sha256:{}", "a".repeat(64))
        )]
    );
}

// A refused report is tried again next time. It must not stop the renewal or hold back the next run.
#[tokio::test]
async fn a_refused_report_is_not_marked_and_does_not_hold_back_the_next_run() {
    let store = MemoryStore::default();
    store.pending.lock().expect("pending").extend([
        run("run-1", CALLER, "running"),
        run("run-2", CALLER, "completed"),
    ]);
    let reporter = MemoryReporter {
        refuses: Some("run-1".into()),
        ..Default::default()
    };

    report_admitted_runs(&registration(), Some(INVOKER), &store, &reporter)
        .await
        .expect("a refused report does not fail the renewal");

    assert_eq!(reporter.sent.lock().expect("sent").len(), 2);
    assert_eq!(
        *store.marked.lock().expect("marked"),
        [(
            "run-2".into(),
            "completed".into(),
            format!("sha256:{}", "a".repeat(64))
        )]
    );
}

// The backend's own test runs are reported by the test-run path, under the request's ID.
#[tokio::test]
async fn the_backends_own_test_runs_and_runs_without_a_grant_digest_are_not_reported() {
    let store = MemoryStore::default();
    let mut no_digest = run("run-3", CALLER, "cancelled");
    no_digest.grant_digest = None;
    store
        .pending
        .lock()
        .expect("pending")
        .extend([run("run-own", INVOKER, "running"), no_digest]);
    let reporter = MemoryReporter::default();

    report_admitted_runs(&registration(), Some(INVOKER), &store, &reporter)
        .await
        .expect("reports");

    assert!(reporter.sent.lock().expect("sent").is_empty());
    assert!(store.marked.lock().expect("marked").is_empty());
}

use hypershell_agentcore::{
    run_stop::{RunCanceller, RunStop, RunStopControl, RunStopError, reconcile_run_stops},
    startup::RegistrationSecret,
};
use std::{
    future::Future,
    sync::{Arc, Mutex},
};

fn registration() -> RegistrationSecret {
    RegistrationSecret {
        backend_id: "backend-one".into(),
        backend_credential: "credential-one".into(),
        session_id: "session-one".into(),
        lease_generation: "1".into(),
    }
}

#[derive(Clone, Default)]
struct MemoryControl {
    pending: Arc<Mutex<Vec<RunStop>>>,
    confirmed: Arc<Mutex<Vec<(String, String)>>>,
}

impl RunStopControl for MemoryControl {
    fn pending_stops(
        &self,
        _registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<RunStop>, RunStopError>> + Send {
        let pending = self.pending.lock().expect("pending lock").clone();
        async move { Ok(pending) }
    }

    fn report_revoked(
        &self,
        _registration: &RegistrationSecret,
        stop: &RunStop,
        confirmed_at: &str,
    ) -> impl Future<Output = Result<(), RunStopError>> + Send {
        let confirmed = Arc::clone(&self.confirmed);
        let run_id = stop.run_id.clone();
        let confirmed_at = confirmed_at.to_owned();
        async move {
            confirmed
                .lock()
                .expect("confirmed lock")
                .push((run_id, confirmed_at));
            Ok(())
        }
    }
}

#[derive(Clone, Default)]
struct MemoryCanceller {
    calls: Arc<Mutex<Vec<String>>>,
    fails: bool,
    fails_for: Option<String>,
}

impl RunCanceller for MemoryCanceller {
    fn cancel(&self, run_id: &str) -> impl Future<Output = Result<(), RunStopError>> + Send {
        let calls = Arc::clone(&self.calls);
        let run_id = run_id.to_owned();
        let fails = self.fails || self.fails_for.as_deref() == Some(run_id.as_str());
        async move {
            calls.lock().expect("calls lock").push(run_id);
            if fails { Err(RunStopError) } else { Ok(()) }
        }
    }
}

fn stop() -> RunStop {
    RunStop {
        run_id: "run-one".into(),
        generation: 2,
        resource_version: "version-two".into(),
    }
}

#[tokio::test]
async fn reports_revoked_only_after_the_backend_confirms_cancellation() {
    let control = MemoryControl::default();
    control.pending.lock().expect("pending lock").push(stop());
    let canceller = MemoryCanceller::default();

    reconcile_run_stops(
        &registration(),
        "2026-12-12T10:01:00Z",
        &control,
        &canceller,
    )
    .await
    .expect("reconciliation");

    assert_eq!(*canceller.calls.lock().expect("calls lock"), ["run-one"]);
    assert_eq!(
        *control.confirmed.lock().expect("confirmed lock"),
        [("run-one".into(), "2026-12-12T10:01:00Z".into())],
    );
}

// A cancellation the backend refuses leaves that run Stopping: revocation is never reported for it. It must not
// stop the renewal either, or every later step on the backend would stall behind one run it cannot cancel.
#[tokio::test]
async fn a_failed_cancellation_never_reports_revocation_and_does_not_block_the_renewal() {
    let control = MemoryControl::default();
    control.pending.lock().expect("pending lock").push(stop());
    let canceller = MemoryCanceller {
        fails: true,
        ..Default::default()
    };

    reconcile_run_stops(
        &registration(),
        "2026-12-12T10:01:00Z",
        &control,
        &canceller,
    )
    .await
    .expect("a refused cancellation does not fail the renewal");
    assert_eq!(*canceller.calls.lock().expect("calls lock"), ["run-one"]);
    assert!(control.confirmed.lock().expect("confirmed lock").is_empty());
}

#[tokio::test]
async fn a_refused_cancellation_does_not_hold_back_the_next_stop() {
    let control = MemoryControl::default();
    control.pending.lock().expect("pending lock").extend([
        stop(),
        RunStop {
            run_id: "run-two".into(),
            ..stop()
        },
    ]);
    let canceller = MemoryCanceller {
        fails_for: Some("run-one".into()),
        ..Default::default()
    };

    reconcile_run_stops(
        &registration(),
        "2026-12-12T10:01:00Z",
        &control,
        &canceller,
    )
    .await
    .expect("reconciliation");

    assert_eq!(
        *canceller.calls.lock().expect("calls lock"),
        ["run-one", "run-two"]
    );
    assert_eq!(
        *control.confirmed.lock().expect("confirmed lock"),
        [("run-two".into(), "2026-12-12T10:01:00Z".into())],
    );
}

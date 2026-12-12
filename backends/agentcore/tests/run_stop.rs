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
}

impl RunCanceller for MemoryCanceller {
    fn cancel(&self, run_id: &str) -> impl Future<Output = Result<(), RunStopError>> + Send {
        let calls = Arc::clone(&self.calls);
        let run_id = run_id.to_owned();
        let fails = self.fails;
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

#[tokio::test]
async fn a_failed_cancellation_never_reports_revocation() {
    let control = MemoryControl::default();
    control.pending.lock().expect("pending lock").push(stop());
    let canceller = MemoryCanceller {
        fails: true,
        ..Default::default()
    };

    assert!(
        reconcile_run_stops(
            &registration(),
            "2026-12-12T10:01:00Z",
            &control,
            &canceller,
        )
        .await
        .is_err()
    );
    assert!(control.confirmed.lock().expect("confirmed lock").is_empty());
}

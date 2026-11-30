#![cfg(unix)]

use serde_json::json;
use std::{
    env, fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
};

static TEST_ID: AtomicU64 = AtomicU64::new(0);

struct TestDir(PathBuf);

impl TestDir {
    fn new() -> Self {
        let path = env::temp_dir().join(format!(
            "hypershell-exit-runner-{}-{}",
            std::process::id(),
            TEST_ID.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).expect("test directory");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).expect("remove test directory");
    }
}

#[test]
fn delayed_refused_target_evidence_cannot_pass_the_exit_runner() {
    let test_dir = TestDir::new();
    let aws = test_dir.path().join("aws");
    fs::write(
        &aws,
        r#"#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  *"lambda get-function-configuration"*)
    if [[ "$*" == *"HYPERSHELL_API_URL"* ]]; then
      echo "https://api.example.invalid"
    else
      echo "configured-tool-function"
    fi
    ;;
  *"lambda invoke"*)
    cp "$FAKE_GOVERNOR_OUTPUT" "${@: -1}"
    echo '{}'
    ;;
  *"logs filter-log-events"*)
    count=0
    [[ -f "$FAKE_LOG_COUNT" ]] && count="$(cat "$FAKE_LOG_COUNT")"
    count="$((count + 1))"
    echo "$count" > "$FAKE_LOG_COUNT"
    if [[ "$count" -eq 1 ]]; then
      printf '%s\n' '{"events":[{"message":"{\"runId\":\"run-1\",\"tool\":\"configured-target___allowed\",\"called\":true}"}]}'
    else
      printf '%s\n' '{"events":[{"message":"{\"runId\":\"run-1\",\"tool\":\"configured-target___allowed\",\"called\":true}"},{"message":"{\"runId\":\"run-1\",\"tool\":\"configured-target___refused\",\"called\":true}"}]}'
    fi
    ;;
  *)
    exit 1
    ;;
esac
"#,
    )
    .expect("fake aws");
    let mut permissions = fs::metadata(&aws).expect("fake aws metadata").permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(&aws, permissions).expect("fake aws permissions");

    let output = json!({
        "runId": "run-1",
        "result": {
            "attemptId": "attempt-1",
            "events": [
                { "eventType": "step", "payload": { "phase": "completed" } },
                {
                    "eventType": "toolCall",
                    "payload": {
                        "toolName": "configured-target___allowed",
                        "decision": { "effect": "allow" },
                        "outcome": {
                            "status": "succeeded",
                            "outputRef": "run-1/configured-target___allowed"
                        }
                    }
                },
                {
                    "eventType": "toolCall",
                    "payload": {
                        "toolName": "configured-target___refused",
                        "decision": { "effect": "deny" },
                        "outcome": {
                            "status": "notExecuted",
                            "outputRef": "run-1/configured-target___refused"
                        }
                    }
                }
            ]
        }
    });
    let output_path = test_dir.path().join("governor-output.json");
    fs::write(&output_path, output.to_string()).expect("governor output");
    let token_path = test_dir.path().join("token");
    fs::write(&token_path, "token").expect("run token");
    let grant_path = test_dir.path().join("grant.json");
    fs::write(&grant_path, "{}").expect("flow grant");

    let path = format!(
        "{}:{}",
        test_dir.path().display(),
        env::var("PATH").expect("PATH")
    );
    let status = Command::new("bash")
        .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/exit-run.sh"))
        .args([
            "--profile",
            "example",
            "--region",
            "example-region",
            "--api-url",
            "https://api.example.invalid",
            "--governor-function",
            "configured-governor",
            "--run-id",
            "run-1",
            "--attempt-id",
            "attempt-1",
            "--current-step",
            "configured-step",
            "--step-name",
            "Configured step",
            "--policy-snapshot-id",
            "policy-1",
            "--run-token-file",
            token_path.to_str().expect("token path"),
            "--flow-grant-file",
            grant_path.to_str().expect("grant path"),
            "--allowed-tool",
            "configured-target___allowed",
            "--refused-tool",
            "configured-target___refused",
        ])
        .env("PATH", path)
        .env("FAKE_GOVERNOR_OUTPUT", output_path)
        .env("FAKE_LOG_COUNT", test_dir.path().join("log-count"))
        .status()
        .expect("run exit check");

    assert!(!status.success(), "delayed refused evidence must fail");
}

fn write_successful_aws(test_dir: &TestDir) -> PathBuf {
    let aws = test_dir.path().join("aws");
    fs::write(
        &aws,
        r#"#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$FAKE_AWS_CALLS"
case "$*" in
  *"lambda get-function-configuration"*)
    echo "https://api.example.invalid"
    ;;
  *"lambda invoke"*)
    cp "$FAKE_GOVERNOR_OUTPUT" "${@: -1}"
    echo '{}'
    ;;
  *)
    exit 1
    ;;
esac
"#,
    )
    .expect("fake aws");
    let mut permissions = fs::metadata(&aws).expect("fake aws metadata").permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(&aws, permissions).expect("fake aws permissions");
    aws
}

fn successful_governor_output(test_dir: &TestDir) -> PathBuf {
    let output = json!({
        "runId": "run-1",
        "result": {
            "attemptId": "attempt-1",
            "events": [
                { "eventType": "step", "payload": { "phase": "completed" } },
                {
                    "eventType": "toolCall",
                    "payload": {
                        "toolName": "configured-target___allowed",
                        "decision": { "effect": "allow" },
                        "outcome": {
                            "status": "succeeded",
                            "outputRef": "run-1/configured-target___allowed"
                        }
                    }
                },
                {
                    "eventType": "toolCall",
                    "payload": {
                        "toolName": "configured-target___refused",
                        "decision": { "effect": "deny" },
                        "outcome": { "status": "notExecuted" }
                    }
                }
            ]
        }
    });
    let path = test_dir.path().join("governor-output.json");
    fs::write(&path, output.to_string()).expect("governor output");
    path
}

fn run_successful_exit(profile: Option<&str>) -> (std::process::ExitStatus, String) {
    let test_dir = TestDir::new();
    write_successful_aws(&test_dir);
    let output_path = successful_governor_output(&test_dir);
    let token_path = test_dir.path().join("token");
    fs::write(&token_path, "token").expect("run token");
    let grant_path = test_dir.path().join("grant.json");
    fs::write(&grant_path, "{}").expect("flow grant");
    let calls_path = test_dir.path().join("aws-calls");

    let path = format!(
        "{}:{}",
        test_dir.path().display(),
        env::var("PATH").expect("PATH")
    );
    let mut command = Command::new("bash");
    command.arg(concat!(env!("CARGO_MANIFEST_DIR"), "/exit-run.sh"));
    if let Some(profile) = profile {
        command.args(["--profile", profile]);
    }
    let status = command
        .args([
            "--region",
            "example-region",
            "--api-url",
            "https://api.example.invalid",
            "--governor-function",
            "configured-governor",
            "--run-id",
            "run-1",
            "--attempt-id",
            "attempt-1",
            "--current-step",
            "configured-step",
            "--step-name",
            "Configured step",
            "--policy-snapshot-id",
            "policy-1",
            "--run-token-file",
            token_path.to_str().expect("token path"),
            "--flow-grant-file",
            grant_path.to_str().expect("grant path"),
            "--allowed-tool",
            "configured-target___allowed",
            "--refused-tool",
            "configured-target___refused",
        ])
        .env("PATH", path)
        .env("FAKE_AWS_CALLS", &calls_path)
        .env("FAKE_GOVERNOR_OUTPUT", output_path)
        .status()
        .expect("run exit check");
    let calls = fs::read_to_string(calls_path).unwrap_or_default();
    (status, calls)
}

#[test]
fn named_profile_is_forwarded_to_every_aws_call() {
    let (status, calls) = run_successful_exit(Some("example"));

    assert!(status.success(), "profile-backed exit should pass");
    assert_eq!(
        calls.lines().count(),
        2,
        "expected configuration and invoke calls"
    );
    assert!(
        calls
            .lines()
            .all(|call| call.starts_with("--profile example ")),
        "every AWS call must use the requested profile: {calls}"
    );
}

#[test]
fn omitted_profile_uses_environment_credentials() {
    let (status, calls) = run_successful_exit(None);

    assert!(status.success(), "environment-backed exit should pass");
    assert_eq!(
        calls.lines().count(),
        2,
        "expected configuration and invoke calls"
    );
    assert!(
        !calls.contains("--profile"),
        "AWS calls must omit --profile: {calls}"
    );
    assert!(
        calls
            .lines()
            .all(|call| call.starts_with("--region example-region ")),
        "AWS calls must retain the configured region: {calls}"
    );
}

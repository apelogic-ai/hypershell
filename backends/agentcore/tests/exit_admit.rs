#![cfg(unix)]

use serde_json::json;
use std::{
    env, fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
};

static TEST_ID: AtomicU64 = AtomicU64::new(0);

struct TestDir(PathBuf);

impl TestDir {
    fn new() -> Self {
        let path = env::temp_dir().join(format!(
            "hypershell-exit-admit-{}-{}",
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
fn admission_uses_exact_http_arguments_without_token_leaks_and_cleans_up() {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("exit-admit.sh");
    assert!(script.is_file(), "exit admission script must exist");

    let test_dir = TestDir::new();
    let calls = test_dir.path().join("curl-calls");
    write_executable(
        &test_dir.path().join("curl"),
        r#"#!/usr/bin/env bash
set -euo pipefail
{
  printf 'CALL\0'
  printf '%s\0' "$@"
  printf 'END\0'
} >> "$FAKE_CURL_CALLS"
output=""
previous=""
for argument in "$@"; do
  if [[ "$previous" == "--output" ]]; then
    output="$argument"
  fi
  previous="$argument"
done
[[ -n "$output" ]]
case "${!#}" in
  *"oidc.example.test"*) printf '%s' '{"value":"api-oidc-token"}' > "$output" ;;
  *) printf '%s' '{"runToken":"run-token","run":{"metadata":{"id":"run-1"},"spec":{"attemptId":"attempt-1"}}}' > "$output" ;;
esac
"#,
    );
    write_executable(
        &test_dir.path().join("aws"),
        r#"#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  *"lambda get-function-configuration"*) echo "https://api.example.test" ;;
  *"lambda invoke"*)
    cp "$FAKE_GOVERNOR_OUTPUT" "${@: -1}"
    echo '{}'
    ;;
  *) exit 1 ;;
esac
"#,
    );
    let governor_output = test_dir.path().join("governor-output.json");
    fs::write(
        &governor_output,
        json!({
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
                            "outcome": { "status": "succeeded", "outputRef": "evidence" }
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
        })
        .to_string(),
    )
    .expect("governor output");

    let path = format!(
        "{}:{}",
        test_dir.path().display(),
        env::var("PATH").expect("PATH")
    );
    let output = Command::new("bash")
        .arg(script)
        .env("PATH", path)
        .env("TMPDIR", test_dir.path())
        .env("FAKE_CURL_CALLS", &calls)
        .env("FAKE_GOVERNOR_OUTPUT", governor_output)
        .env("RUN_ADMISSION_REQUEST", r#"{"request":"admit"}"#)
        .env("FLOW_GRANT", "{}")
        .env("API_URL", "https://api.example.test")
        .env("API_OIDC_AUDIENCE", "api-audience")
        .env(
            "ACTIONS_ID_TOKEN_REQUEST_URL",
            "https://oidc.example.test/token?request=1",
        )
        .env("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "request-token")
        .env("GITHUB_RUN_ID", "7")
        .env("GITHUB_RUN_ATTEMPT", "2")
        .env("AWS_REGION", "example-region")
        .env("GOVERNOR_FUNCTION", "configured-governor")
        .env("CURRENT_STEP", "configured-step")
        .env("STEP_NAME", "Configured step")
        .env("POLICY_SNAPSHOT_ID", "policy-1")
        .env("ALLOWED_TOOL", "configured-target___allowed")
        .env("REFUSED_TOOL", "configured-target___refused")
        .output()
        .expect("run admission script");

    assert_success(&output);
    let curl_calls = parse_calls(&fs::read(&calls).expect("curl calls"));
    assert_eq!(curl_calls.len(), 2);
    let exit_dir = Path::new(
        curl_calls[0]
            .iter()
            .skip_while(|argument| argument.as_str() != "--output")
            .nth(1)
            .expect("OIDC output"),
    )
    .parent()
    .expect("exit directory")
    .to_path_buf();
    assert_eq!(
        curl_calls[0],
        [
            "--fail-with-body",
            "--silent",
            "--show-error",
            "--header",
            "Authorization: Bearer request-token",
            "--output",
            &format!("{}/api-oidc-response.json", exit_dir.display()),
            "https://oidc.example.test/token?request=1&audience=api-audience",
        ]
    );
    assert_eq!(
        curl_calls[1],
        [
            "--fail-with-body",
            "--silent",
            "--show-error",
            "--request",
            "POST",
            "--header",
            "Authorization: Bearer api-oidc-token",
            "--header",
            "Content-Type: application/json",
            "--header",
            "Idempotency-Key: exit-7-2",
            "--data-binary",
            &format!("@{}/run-request.json", exit_dir.display()),
            "--output",
            &format!("{}/run-response.json", exit_dir.display()),
            "https://api.example.test/api/v1/runs",
        ]
    );

    let stdout = String::from_utf8(output.stdout).expect("stdout");
    let visible_stdout = stdout
        .lines()
        .filter(|line| !line.starts_with("::add-mask::"))
        .collect::<Vec<_>>()
        .join("\n");
    let stderr = String::from_utf8(output.stderr).expect("stderr");
    for token in ["request-token", "api-oidc-token", "run-token"] {
        assert!(
            !visible_stdout.contains(token),
            "token reached normal stdout"
        );
        assert!(!stderr.contains(token), "token reached stderr");
    }
    assert!(!exit_dir.exists(), "private exit directory must be removed");
}

fn write_executable(path: &Path, contents: &str) {
    fs::write(path, contents).expect("write executable");
    let mut permissions = fs::metadata(path).expect("metadata").permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(path, permissions).expect("executable permissions");
}

fn parse_calls(contents: &[u8]) -> Vec<Vec<String>> {
    let fields: Vec<_> = contents
        .split(|byte| *byte == 0)
        .filter(|field| !field.is_empty())
        .map(|field| String::from_utf8(field.to_vec()).expect("UTF-8 argument"))
        .collect();
    let mut calls = Vec::new();
    let mut call = Vec::new();
    for field in fields {
        match field.as_str() {
            "CALL" => call.clear(),
            "END" => calls.push(std::mem::take(&mut call)),
            _ => call.push(field),
        }
    }
    calls
}

fn assert_success(output: &Output) {
    assert!(
        output.status.success(),
        "script failed\nstdout:\n{}\nstderr:\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

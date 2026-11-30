use std::{fs, path::Path};

fn workflow() -> String {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.github/workflows/governed-exit.yml");
    fs::read_to_string(path).expect("governed exit workflow")
}

#[test]
fn exit_workflow_has_the_minimum_identity_and_data_surface() {
    let workflow = workflow();

    for expected in [
        "workflow_dispatch:",
        "permissions:\n  contents: read\n  id-token: write",
        "vars.HYPERSHELL_API_URL",
        "vars.HYPERSHELL_GITHUB_OIDC_AUDIENCE",
        "secrets.HYPERSHELL_AWS_ROLE_ARN",
        "secrets.HYPERSHELL_GOVERNOR_FUNCTION",
        "secrets.HYPERSHELL_RUN_ADMISSION_REQUEST",
        "secrets.HYPERSHELL_FLOW_GRANT",
        "secrets.HYPERSHELL_CURRENT_STEP",
        "secrets.HYPERSHELL_STEP_NAME",
        "secrets.HYPERSHELL_POLICY_SNAPSHOT_ID",
        "secrets.HYPERSHELL_ALLOWED_TOOL",
        "secrets.HYPERSHELL_REFUSED_TOOL",
    ] {
        assert!(
            workflow.contains(expected),
            "workflow is missing {expected}"
        );
    }

    assert!(
        !workflow.contains("upload-artifact"),
        "exit evidence must not be uploaded"
    );
    assert!(
        !workflow.contains("actions/cache"),
        "exit data must not be cached"
    );
}

#[test]
fn exit_workflow_pins_actions_and_cleans_private_files() {
    let workflow = workflow();
    let action_revisions: Vec<_> = workflow
        .lines()
        .map(str::trim)
        .filter_map(|line| line.strip_prefix("uses: "))
        .map(|action| {
            action
                .split_once('@')
                .expect("action revision")
                .1
                .split_whitespace()
                .next()
                .expect("action SHA")
        })
        .collect();

    assert!(
        !action_revisions.is_empty(),
        "workflow must check out its source"
    );
    assert!(
        action_revisions.iter().all(|revision| revision.len() == 40
            && revision.chars().all(|value| value.is_ascii_hexdigit())),
        "every action must be pinned to a full commit SHA: {action_revisions:?}"
    );
    for expected in [
        "set +x",
        "umask 077",
        "::add-mask::",
        "aws-actions/configure-aws-credentials@45666896f5d8e0f10ae255413f3a4cdd03bdc8f5",
        "mask-aws-account-id: true",
        "if: ${{ always() }}",
        "rm -f",
        "run-token",
        "api-oidc-token",
    ] {
        assert!(
            workflow.contains(expected),
            "workflow is missing {expected}"
        );
    }
}

#[test]
fn exit_workflow_uses_environment_credentials_and_keeps_refusal_inputs() {
    let workflow = workflow();

    assert!(workflow.contains("backends/agentcore/exit-run.sh"));
    assert!(!workflow.contains("--profile"));
    assert!(workflow.contains("--allowed-tool"));
    assert!(workflow.contains("--refused-tool"));
    assert!(workflow.contains("--flow-grant-file"));
}

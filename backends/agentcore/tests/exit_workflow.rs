use std::{collections::BTreeSet, fs, path::Path};

fn workflow() -> String {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.github/workflows/governed-exit.yml");
    fs::read_to_string(path).expect("governed exit workflow")
}

fn top_level_block<'a>(workflow: &'a str, heading: &str) -> Vec<&'a str> {
    let lines: Vec<_> = workflow.lines().collect();
    let start = lines
        .iter()
        .position(|line| *line == heading)
        .unwrap_or_else(|| panic!("missing {heading}"));
    lines[start..]
        .iter()
        .take_while(|line| **line == heading || line.is_empty() || line.starts_with(' '))
        .copied()
        .filter(|line| !line.is_empty())
        .collect()
}

fn run_blocks(workflow: &str) -> Vec<Vec<&str>> {
    let lines: Vec<_> = workflow.lines().collect();
    let mut blocks = Vec::new();
    for (index, line) in lines.iter().enumerate() {
        if line.trim() != "run: |" {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        let block = lines[index + 1..]
            .iter()
            .take_while(|next| {
                next.trim().is_empty() || next.len() - next.trim_start().len() > indent
            })
            .map(|line| line.trim())
            .filter(|line| !line.is_empty())
            .collect();
        blocks.push(block);
    }
    blocks
}

#[test]
fn exit_workflow_has_exactly_one_manual_trigger_and_minimum_permissions() {
    let workflow = workflow();

    assert_eq!(
        top_level_block(&workflow, "on:"),
        ["on:", "  workflow_dispatch:"]
    );
    assert_eq!(
        top_level_block(&workflow, "permissions:"),
        ["permissions:", "  contents: read", "  id-token: write"]
    );
    assert_eq!(
        workflow
            .lines()
            .filter(|line| line.trim() == "permissions:")
            .count(),
        1,
        "jobs must not expand the top-level permission boundary"
    );
}

#[test]
fn exit_workflow_pins_actions_and_keeps_inputs_off_artifacts() {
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

    assert_eq!(
        action_revisions.len(),
        2,
        "only checkout and AWS identity are needed"
    );
    assert!(
        action_revisions.iter().all(|revision| revision.len() == 40
            && revision.chars().all(|value| value.is_ascii_hexdigit())),
        "every action must be pinned to a full commit SHA: {action_revisions:?}"
    );
    for expected in [
        "vars.HYPERSHELL_API_URL",
        "vars.HYPERSHELL_GITHUB_OIDC_AUDIENCE",
        "secrets.HYPERSHELL_AWS_ROLE_ARN",
        "secrets.HYPERSHELL_GOVERNOR_FUNCTION",
        "secrets.HYPERSHELL_RUN_ADMISSION_REQUEST",
        "secrets.HYPERSHELL_FLOW_GRANT",
        "secrets.HYPERSHELL_ALLOWED_TOOL",
        "secrets.HYPERSHELL_REFUSED_TOOL",
        "mask-aws-account-id: true",
    ] {
        assert!(
            workflow.contains(expected),
            "workflow is missing {expected}"
        );
    }
    assert!(!workflow.contains("upload-artifact"));
    assert!(!workflow.contains("actions/cache"));
}

#[test]
fn every_shell_block_disables_xtrace_before_other_commands() {
    let workflow = workflow();
    let blocks = run_blocks(&workflow);

    assert_eq!(
        blocks.len(),
        4,
        "the workflow has four reviewed shell blocks"
    );
    for block in blocks {
        assert_eq!(
            block.first(),
            Some(&"set +x"),
            "xtrace must be disabled first"
        );
        assert!(
            block.contains(&"umask 077"),
            "private files require a restrictive umask"
        );
    }
}

#[test]
fn admission_masks_tokens_before_use_and_never_uses_verbose_curl() {
    let workflow = workflow();
    let admit = run_blocks(&workflow)
        .into_iter()
        .find(|block| {
            block
                .iter()
                .any(|line| line.contains("api-oidc-response.json"))
        })
        .expect("admission block");

    let request_token_lines: Vec<_> = admit
        .iter()
        .filter(|line| line.contains("ACTIONS_ID_TOKEN_REQUEST_TOKEN"))
        .collect();
    assert!(
        request_token_lines
            .first()
            .expect("request token use")
            .contains("::add-mask::"),
        "the request token must be masked before validation or transport"
    );
    for token in ["api_oidc_token", "run_token"] {
        let assignment = admit
            .iter()
            .position(|line| line.starts_with(&format!("{token}=\"")))
            .expect("token assignment");
        let mask = admit
            .iter()
            .position(|line| line.contains(&format!("::add-mask::${{{token}}}")))
            .expect("token mask");
        assert_eq!(
            mask,
            assignment + 1,
            "{token} must be masked immediately after extraction"
        );
    }

    let admit = admit.join("\n");
    assert_eq!(
        admit
            .matches("curl --fail-with-body --silent --show-error")
            .count(),
        2,
        "both HTTP calls must fail closed without verbose output"
    );
    assert!(!admit.contains("curl -v"));
    assert!(!admit.contains("--verbose"));
    assert_eq!(
        admit.matches("--output \"").count(),
        2,
        "both response bodies must go to files"
    );
}

#[test]
fn cleanup_is_always_run_and_removes_the_exact_private_file_set() {
    let workflow = workflow();
    assert!(workflow.contains("if: ${{ always() }}"));
    let cleanup = run_blocks(&workflow)
        .into_iter()
        .find(|block| block.contains(&r"rm -f \"))
        .expect("cleanup block");
    let removed: BTreeSet<_> = cleanup
        .iter()
        .filter_map(|line| line.strip_prefix("\"${HYPERSHELL_EXIT_DIR}/"))
        .map(|line| line.trim_end_matches('\\').trim().trim_end_matches('"'))
        .collect();
    let expected = BTreeSet::from([
        "api-oidc-response.json",
        "api-oidc-token",
        "flow-grant.json",
        "run-request.json",
        "run-response.json",
        "run-token",
    ]);
    assert_eq!(removed, expected);
}

#[test]
fn exit_uses_environment_credentials_and_preserves_refusal_inputs() {
    let workflow = workflow();

    assert!(workflow.contains("backends/agentcore/exit-run.sh"));
    assert!(!workflow.contains("--profile"));
    assert!(workflow.contains("--allowed-tool"));
    assert!(workflow.contains("--refused-tool"));
    assert!(workflow.contains("--flow-grant-file"));
}

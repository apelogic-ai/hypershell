//! Every list and get operation of the pinned AgentCore control SDK has a recorded discovery decision: read (the
//! Governor's discovery role is granted it and discovery uses it), skip (with why), or pending owner (a new read that
//! waits for the owner's decision). When the SDK pin adds an operation, this test fails until the table decides it.

use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    process::Command,
};

const SDK_PACKAGE: &str = "aws-sdk-bedrockagentcorecontrol";
const IAM_PREFIX: &str = "bedrock-agentcore:";

fn workspace() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn repository() -> PathBuf {
    workspace().join("..")
}

/// The list and get operations of the SDK version the workspace pins, from the SDK's own operation modules.
fn sdk_read_operations() -> BTreeSet<String> {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_owned());
    let output = Command::new(cargo)
        .args([
            "metadata",
            "--format-version",
            "1",
            "--locked",
            "--manifest-path",
        ])
        .arg(workspace().join("Cargo.toml"))
        .output()
        .expect("cargo metadata runs");
    assert!(output.status.success(), "cargo metadata succeeds");
    let metadata: Value = serde_json::from_slice(&output.stdout).expect("metadata is JSON");
    let manifest = metadata["packages"]
        .as_array()
        .expect("packages")
        .iter()
        .find(|package| package["name"] == SDK_PACKAGE)
        .and_then(|package| package["manifest_path"].as_str())
        .expect("the AgentCore control SDK is a dependency");
    let operations = Path::new(manifest)
        .parent()
        .expect("package directory")
        .join("src/operation");
    fs::read_dir(&operations)
        .expect("operation modules")
        .filter_map(|entry| {
            let entry = entry.ok()?;
            entry.file_type().ok()?.is_dir().then_some(())?;
            let name = entry.file_name().into_string().ok()?;
            (name.starts_with("list_") || name.starts_with("get_")).then_some(name)
        })
        .collect()
}

fn iam_action(operation: &str) -> String {
    let pascal = operation
        .split('_')
        .map(|word| {
            let mut letters = word.chars();
            letters.next().map_or_else(String::new, |first| {
                first.to_uppercase().chain(letters).collect()
            })
        })
        .collect::<String>();
    format!("{IAM_PREFIX}{pascal}")
}

fn granted_actions() -> BTreeSet<String> {
    let text =
        fs::read_to_string(repository().join("deploy/agentcore/discovery-read-actions.json"))
            .expect("discovery read actions");
    let value: Value = serde_json::from_str(&text).expect("actions are JSON");
    let actions = value
        .as_array()
        .or_else(|| value["actions"].as_array())
        .expect("an action list");
    actions
        .iter()
        .filter_map(Value::as_str)
        .filter(|action| action.starts_with(IAM_PREFIX))
        .map(ToOwned::to_owned)
        .collect()
}

fn decisions() -> BTreeMap<String, (String, String)> {
    let text = fs::read_to_string(repository().join("deploy/agentcore/discovery-coverage.json"))
        .expect("discovery coverage table");
    let table: Value = serde_json::from_str(&text).expect("coverage is JSON");
    let mut decisions = BTreeMap::new();
    for family in table["families"].as_array().expect("families") {
        let decision = family["decision"].as_str().expect("decision").to_owned();
        let why = family["why"].as_str().unwrap_or_default().to_owned();
        let name = family["family"].as_str().expect("family name");
        assert!(
            ["read", "skip", "pending owner"].contains(&decision.as_str()),
            "{name}: unknown decision {decision}"
        );
        assert!(
            decision == "read" || !why.trim().is_empty(),
            "{name}: a skip or pending decision says why"
        );
        for operation in family["operations"].as_array().expect("operations") {
            let operation = operation.as_str().expect("operation name").to_owned();
            let previous = decisions.insert(operation.clone(), (decision.clone(), why.clone()));
            assert!(previous.is_none(), "{operation} is decided once");
        }
    }
    decisions
}

#[test]
fn every_sdk_read_operation_has_exactly_one_discovery_decision() {
    let sdk = sdk_read_operations();
    let decided = decisions().keys().cloned().collect::<BTreeSet<_>>();

    assert!(sdk.len() > 50, "the SDK's operations were found");
    let undecided = sdk.difference(&decided).collect::<Vec<_>>();
    assert!(
        undecided.is_empty(),
        "decide these new SDK operations in deploy/agentcore/discovery-coverage.json: {undecided:?}"
    );
    let unknown = decided.difference(&sdk).collect::<Vec<_>>();
    assert!(unknown.is_empty(), "not SDK operations: {unknown:?}");
}

#[test]
fn read_decisions_match_the_granted_discovery_actions_exactly() {
    let read = decisions()
        .into_iter()
        .filter(|(_, (decision, _))| decision == "read")
        .map(|(operation, _)| iam_action(&operation))
        .collect::<BTreeSet<_>>();
    let granted = granted_actions();

    assert_eq!(
        read, granted,
        "an operation decided as read is granted to discovery, and every granted AgentCore read is decided as read"
    );
}

#[test]
fn operation_names_become_the_documented_iam_actions() {
    assert_eq!(
        iam_action("list_oauth2_credential_providers"),
        "bedrock-agentcore:ListOauth2CredentialProviders"
    );
    assert_eq!(
        iam_action("get_gateway_target"),
        "bedrock-agentcore:GetGatewayTarget"
    );
}

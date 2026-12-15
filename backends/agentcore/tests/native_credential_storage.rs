//! Native credential storage, guarded at build time. A connection's or a person's credential lives only in
//! AgentCore's token vault: a provider is created managed, with its secret passed inline, and no code of ours writes
//! a secret to Secrets Manager or points a provider at an external one. The one exception is a platform secret of our
//! own, the Governor's credential, named in the allowlist below.

use std::fs;
use std::path::{Path, PathBuf};

/// Calls that write a secret to Secrets Manager, or make a provider read its secret from one (an external source).
const FORBIDDEN: &[&str] = &[
    ".create_secret()",
    ".put_secret_value()",
    ".update_secret()",
    ".delete_secret()",
    "CreateSecretCommand",
    "PutSecretValueCommand",
    "UpdateSecretCommand",
    "DeleteSecretCommand",
    "SecretSourceType::External",
    "\"EXTERNAL\"",
];

/// The platform's own secrets, by file and call: the Governor credential, written at registration and enrollment.
const ALLOWLIST: &[(&str, &str)] = &[
    ("backends/agentcore/src/aws.rs", ".put_secret_value()"),
    (
        "apps/api/src/private-enrollment.ts",
        "PutSecretValueCommand",
    ),
];

/// Every forbidden call in one file, as "path: call", except the allowlisted ones.
fn findings(path: &str, contents: &str) -> Vec<String> {
    FORBIDDEN
        .iter()
        .filter(|call| contents.contains(**call))
        .filter(|call| !ALLOWLIST.contains(&(path, **call)))
        .map(|call| format!("{path}: {call}"))
        .collect()
}

fn repository() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// Production sources only: each backend's and app's src, without tests, generated code or build output.
fn sources(directory: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            if ![
                "node_modules",
                "target",
                ".next",
                "generated",
                "tests",
                "test",
            ]
            .contains(&name.as_str())
            {
                sources(&path, found);
            }
        } else if [".rs", ".ts", ".tsx", ".mjs"]
            .iter()
            .any(|extension| name.ends_with(extension))
            && !name.contains(".test.")
        {
            found.push(path);
        }
    }
}

fn production_sources() -> Vec<(String, String)> {
    let root = repository();
    let mut found = Vec::new();
    for parent in ["backends", "apps"] {
        for entry in fs::read_dir(root.join(parent))
            .expect("source directory")
            .flatten()
        {
            sources(&entry.path().join("src"), &mut found);
        }
    }
    found
        .into_iter()
        .map(|path| {
            let relative = path
                .strip_prefix(&root)
                .expect("inside the repository")
                .to_string_lossy()
                .replace('\\', "/");
            let contents = fs::read_to_string(&path).expect("readable source");
            (relative, contents)
        })
        .collect()
}

#[test]
fn no_code_stores_a_credential_outside_the_token_vault() {
    let scanned = production_sources();
    assert!(
        scanned
            .iter()
            .any(|(path, _)| path == "backends/agentcore/src/connection_store.rs"),
        "the scan reaches the connection store"
    );
    let found = scanned
        .iter()
        .flat_map(|(path, contents)| findings(path, contents))
        .collect::<Vec<_>>();
    assert!(
        found.is_empty(),
        "credentials must stay in AgentCore's token vault: {found:#?}"
    );
}

#[test]
fn the_allowlist_names_only_secrets_that_still_exist() {
    let scanned = production_sources();
    for (path, call) in ALLOWLIST {
        assert!(
            scanned
                .iter()
                .any(|(found, contents)| found == path && contents.contains(call)),
            "{path} no longer calls {call}: remove it from the allowlist"
        );
    }
}

#[test]
fn the_guard_catches_a_planted_external_source_or_secret_write() {
    let planted = [
        (
            "backends/agentcore/src/connection_store.rs",
            ".client_secret_source(SecretSourceType::External)",
        ),
        (
            "backends/agentcore/src/connection_store.rs",
            "self.secrets.create_secret().name(name)",
        ),
        (
            "apps/api/src/connections.ts",
            "new PutSecretValueCommand({ SecretId: name })",
        ),
        (
            "apps/api/src/connections.ts",
            "clientSecretSource: \"EXTERNAL\"",
        ),
        // An allowlisted call in any other file is still refused.
        ("backends/agentcore/src/discovery.rs", ".put_secret_value()"),
    ];
    for (path, line) in planted {
        assert!(!findings(path, line).is_empty(), "{path}: {line}");
    }
    // The allowlisted platform secret is not.
    assert!(findings("backends/agentcore/src/aws.rs", ".put_secret_value()").is_empty());
}

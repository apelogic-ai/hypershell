use serde_yaml_ng::{Mapping, Value};
use std::{collections::BTreeSet, fs, path::Path};

fn source() -> String {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.github/workflows/governed-exit.yml");
    fs::read_to_string(path).expect("governed exit workflow")
}

fn parse(source: &str) -> Value {
    serde_yaml_ng::from_str(source).expect("valid workflow YAML")
}

fn mapping(value: &Value) -> &Mapping {
    value.as_mapping().expect("YAML mapping")
}

fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    mapping(value)
        .get(Value::String(key.to_owned()))
        .unwrap_or_else(|| panic!("missing {key}"))
}

fn steps(root: &Value) -> Vec<&Mapping> {
    mapping(get(root, "jobs"))
        .values()
        .flat_map(|job| get(job, "steps").as_sequence().expect("job steps").iter())
        .map(mapping)
        .collect()
}

#[test]
fn identity_boundary_is_exact() {
    let source = source();
    let root = parse(&source);

    let triggers: BTreeSet<_> = mapping(get(&root, "on"))
        .keys()
        .map(|key| key.as_str().expect("trigger name"))
        .collect();
    assert_eq!(triggers, BTreeSet::from(["workflow_dispatch"]));

    let permissions: BTreeSet<_> = mapping(get(&root, "permissions"))
        .iter()
        .map(|(key, value)| {
            (
                key.as_str().expect("permission name"),
                value.as_str().expect("permission access"),
            )
        })
        .collect();
    assert_eq!(
        permissions,
        BTreeSet::from([("contents", "read"), ("id-token", "write")])
    );
    assert!(
        mapping(get(&root, "jobs"))
            .values()
            .all(|job| !mapping(job).contains_key(Value::String("permissions".into())))
    );
}

#[test]
fn actions_are_pinned_and_shell_blocks_fail_closed_without_tracing() {
    let source = source();
    let root = parse(&source);
    let steps = steps(&root);

    let actions: Vec<_> = steps
        .iter()
        .filter_map(|step| {
            step.get(Value::String("uses".into()))
                .and_then(Value::as_str)
        })
        .collect();
    assert_eq!(actions.len(), 2);
    assert!(actions.iter().all(|action| {
        let revision = action.split_once('@').expect("action revision").1;
        revision.len() == 40 && revision.chars().all(|value| value.is_ascii_hexdigit())
    }));

    for forbidden in [
        "set -x",
        "set -o xtrace",
        "bash -x",
        "curl -v",
        "--verbose",
        "--trace",
    ] {
        assert!(
            !source.contains(forbidden),
            "forbidden workflow text: {forbidden}"
        );
    }

    let run_blocks: Vec<_> = steps
        .iter()
        .filter_map(|step| {
            step.get(Value::String("run".into()))
                .and_then(Value::as_str)
        })
        .collect();
    assert_eq!(run_blocks.len(), 4);
    for run in run_blocks {
        let commands: Vec<_> = run
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect();
        assert_eq!(commands.first(), Some(&"set -euo pipefail"));
        assert_eq!(commands.get(1), Some(&"set +x"));

        for (index, command) in commands.iter().enumerate() {
            if !command.starts_with("curl ") {
                continue;
            }
            let curl = commands[index..]
                .iter()
                .take_while(|line| line.ends_with('\\'))
                .chain(
                    commands[index..]
                        .iter()
                        .skip_while(|line| line.ends_with('\\'))
                        .take(1),
                )
                .copied()
                .collect::<Vec<_>>()
                .join("\n");
            assert!(curl.contains("--silent"));
            assert!(curl.contains("--output"));
        }
    }
}

#[test]
fn always_cleanup_removes_exactly_the_private_files() {
    let source = source();
    let root = parse(&source);
    let cleanup = steps(&root)
        .into_iter()
        .find(|step| {
            step.get(Value::String("name".into()))
                .and_then(Value::as_str)
                == Some("Remove private files")
        })
        .expect("cleanup step");
    assert_eq!(
        cleanup
            .get(Value::String("if".into()))
            .and_then(Value::as_str),
        Some("${{ always() }}")
    );

    let run = cleanup
        .get(Value::String("run".into()))
        .and_then(Value::as_str)
        .expect("cleanup shell");
    let mut removing = false;
    let mut removed = BTreeSet::new();
    for line in run.lines().map(str::trim) {
        if line == r"rm -f \" {
            removing = true;
            continue;
        }
        if !removing {
            continue;
        }
        let Some(file) = line.strip_prefix("\"${HYPERSHELL_EXIT_DIR}/") else {
            break;
        };
        removed.insert(file.trim_end_matches('\\').trim().trim_end_matches('"'));
        if !line.ends_with('\\') {
            break;
        }
    }
    assert_eq!(
        removed,
        BTreeSet::from([
            "api-oidc-response.json",
            "api-oidc-token",
            "flow-grant.json",
            "run-request.json",
            "run-response.json",
            "run-token",
        ])
    );
}

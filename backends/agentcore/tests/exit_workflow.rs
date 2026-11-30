use std::{collections::BTreeSet, fs, path::Path};
use yaml_rust2::{Yaml, YamlLoader, yaml::Hash};

fn source() -> String {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.github/workflows/governed-exit.yml");
    fs::read_to_string(path).expect("governed exit workflow")
}

fn parse(source: &str) -> Yaml {
    let mut documents = YamlLoader::load_from_str(source).expect("valid workflow YAML");
    assert_eq!(documents.len(), 1);
    documents.remove(0)
}

fn mapping(value: &Yaml) -> &Hash {
    value.as_hash().expect("YAML mapping")
}

fn get<'a>(value: &'a Yaml, key: &str) -> &'a Yaml {
    mapping(value)
        .get(&Yaml::String(key.to_owned()))
        .unwrap_or_else(|| panic!("missing {key}"))
}

fn steps(root: &Yaml) -> Vec<&Hash> {
    mapping(get(root, "jobs"))
        .values()
        .flat_map(|job| get(job, "steps").as_vec().expect("job steps").iter())
        .map(mapping)
        .collect()
}

#[test]
fn identity_boundary_is_exact() {
    let root = parse(&source());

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
            .all(|job| !mapping(job).contains_key(&Yaml::String("permissions".into())))
    );
}

#[test]
fn workflow_only_wires_pinned_actions_and_the_exit_script() {
    let source = source();
    let root = parse(&source);
    let steps = steps(&root);

    let actions: Vec<_> = steps
        .iter()
        .filter_map(|step| {
            step.get(&Yaml::String("uses".into()))
                .and_then(Yaml::as_str)
        })
        .collect();
    assert_eq!(actions.len(), 2);
    assert!(actions.iter().all(|action| {
        let revision = action.split_once('@').expect("action revision").1;
        revision.len() == 40 && revision.chars().all(|value| value.is_ascii_hexdigit())
    }));

    let commands: Vec<_> = steps
        .iter()
        .filter_map(|step| step.get(&Yaml::String("run".into())).and_then(Yaml::as_str))
        .collect();
    assert_eq!(
        commands,
        ["bash backends/agentcore/exit-admit.sh"],
        "the workflow must leave token handling and cleanup to the reviewed script"
    );
    assert!(!source.contains("curl"));
    assert!(!source.contains("ACTIONS_ID_TOKEN_REQUEST_TOKEN"));
}

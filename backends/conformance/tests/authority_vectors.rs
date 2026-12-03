use hypershell_governor_conformance::AuthorityScenario;
use serde_json::Value;

const VECTOR_DIRECTORY: &str = "../../../contract/governor/v0/vectors/authority/";
const PUBLIC_KEYS: &str = include_str!(concat!(
    "../../../contract/governor/v0/vectors/authority/",
    "public-keys.json"
));
const DIGESTS: &str = include_str!(concat!(
    "../../../contract/governor/v0/vectors/authority/",
    "digests.json"
));
const FLOW_GRANT: &str = include_str!(concat!(
    "../../../contract/governor/v0/vectors/authority/",
    "flow-grant.json"
));
const BUDGET_LEASE: &str = include_str!(concat!(
    "../../../contract/governor/v0/vectors/authority/",
    "budget-lease.json"
));
const APPROVAL_RECORD: &str = include_str!(concat!(
    "../../../contract/governor/v0/vectors/authority/",
    "approval-record.json"
));
const HELD_RUN_APPROVAL_RECORD: &str = include_str!(concat!(
    "../../../contract/governor/v0/vectors/authority/",
    "held-run-approval-record.json"
));
const RENEWAL_FRESHNESS: &str = include_str!(concat!(
    "../../../contract/governor/v0/vectors/authority/",
    "renewal-freshness.json"
));

#[test]
fn verifies_api_authority_vectors_and_digests() {
    let scenario = AuthorityScenario::with_key_set(PUBLIC_KEYS, "backend-vector")
        .expect("vector key set is valid");
    let digests: Value = serde_json::from_str(DIGESTS).expect("vector digests are valid JSON");

    let flow_grant = scenario
        .verify_flow_grant(FLOW_GRANT)
        .expect("FlowGrant vector is accepted");
    assert_eq!(flow_grant.digest(), digest(&digests, "flow-grant.json"));

    let mut budget_lease = scenario
        .verify_budget_lease(BUDGET_LEASE)
        .expect("BudgetLease vector is accepted");
    assert_eq!(budget_lease.digest(), digest(&digests, "budget-lease.json"));

    let approval_record = scenario
        .verify_approval_record(APPROVAL_RECORD, "vector-run", "vector-step")
        .expect("ApprovalRecord vector is accepted");
    assert_eq!(
        approval_record.digest(),
        digest(&digests, "approval-record.json")
    );

    scenario
        .apply_renewal_response(RENEWAL_FRESHNESS, std::slice::from_mut(&mut budget_lease))
        .expect("freshness vector with an explicit empty flowGrants array is accepted");
}

#[test]
fn verifies_held_run_approval_vector_and_refuses_a_changed_grant() {
    let scenario = AuthorityScenario::with_key_set(PUBLIC_KEYS, "backend-vector")
        .expect("vector key set is valid");
    let digests: Value = serde_json::from_str(DIGESTS).expect("vector digests are valid JSON");

    let approval_record = scenario
        .verify_approval_record(
            HELD_RUN_APPROVAL_RECORD,
            "vector-held-run",
            "vector-held-run-hold",
        )
        .expect("held-run ApprovalRecord vector is accepted");
    assert_eq!(
        approval_record.digest(),
        digest(&digests, "held-run-approval-record.json")
    );

    let mut tampered: Value =
        serde_json::from_str(HELD_RUN_APPROVAL_RECORD).expect("vector is valid JSON");
    *tampered
        .pointer_mut("/spec/signed/heldRun/grantedDifferences/0/grant/value")
        .expect("vector grants a quantity") = Value::String("999.00".to_owned());
    scenario
        .verify_approval_record(
            &tampered.to_string(),
            "vector-held-run",
            "vector-held-run-hold",
        )
        .expect_err("a changed grant fails signature verification");
}

fn digest<'a>(digests: &'a Value, name: &str) -> &'a str {
    digests
        .get(name)
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("{VECTOR_DIRECTORY}{name} digest is missing"))
}

use hypershell_governor_conformance::AuthorityScenario;
use serde_json::json;

const FLOW_GRANT_VALID: &str =
    include_str!("../../../contract/governor/v0/examples/flow-grant.valid.json");
const FLOW_GRANT_TAMPERED: &str =
    include_str!("../../../contract/governor/v0/examples/flow-grant.tampered.invalid.json");
const FLOW_GRANT_NONCANONICAL: &str = include_str!(
    "../../../contract/governor/v0/examples/flow-grant.noncanonical-base64url.invalid.json"
);
const FLOW_GRANT_EXPIRED: &str =
    include_str!("../../../contract/governor/v0/examples/flow-grant.expired.invalid.json");
const BUDGET_LEASE_VALID: &str =
    include_str!("../../../contract/governor/v0/examples/budget-lease.valid.json");
const BUDGET_LEASE_OVER_CAP: &str =
    include_str!("../../../contract/governor/v0/examples/budget-lease.over-cap.invalid.json");
const BUDGET_LEASE_WRONG_CURRENCY: &str = include_str!(
    "../../../contract/governor/v0/examples/budget-lease.currency-mismatch.invalid.json"
);
const APPROVAL_RECORD_VALID: &str =
    include_str!("../../../contract/governor/v0/examples/approval-record.valid.json");
const APPROVAL_RECORD_WRONG_RUN: &str = include_str!(
    "../../../contract/governor/v0/examples/approval-record.run-mismatch.invalid.json"
);

#[test]
fn verifies_each_signed_authority_kind() {
    let scenario = AuthorityScenario::new();

    scenario
        .verify_flow_grant(FLOW_GRANT_VALID)
        .expect("valid FlowGrant is accepted");
    scenario
        .verify_budget_lease(BUDGET_LEASE_VALID)
        .expect("valid BudgetLease is accepted");
    scenario
        .verify_approval_record(APPROVAL_RECORD_VALID, "run-1", "step-1")
        .expect("valid ApprovalRecord is accepted");
}

#[test]
fn verifies_flow_grant_against_exact_received_signed_json() {
    let scenario = AuthorityScenario::new();

    scenario
        .verify_flow_grant_with_empty_optional_field(false)
        .expect("signed FlowGrant with an explicit optional field is accepted");
    let error = scenario
        .verify_flow_grant_with_empty_optional_field(true)
        .expect_err("tampering after signing is refused");

    assert!(error.is_signature());
}

#[test]
fn verifies_budget_lease_against_exact_received_signed_json() {
    let scenario = AuthorityScenario::new();

    scenario
        .verify_budget_lease_with_empty_optional_field(false)
        .expect("signed BudgetLease with an explicit optional field is accepted");
    let error = scenario
        .verify_budget_lease_with_empty_optional_field(true)
        .expect_err("tampering after signing is refused");

    assert!(error.is_signature());
}

#[test]
fn verifies_approval_record_against_exact_received_signed_json() {
    let scenario = AuthorityScenario::new();

    scenario
        .verify_approval_record_with_empty_optional_field(false, "run-1", "step-1")
        .expect("signed ApprovalRecord with an explicit optional field is accepted");
    let error = scenario
        .verify_approval_record_with_empty_optional_field(true, "run-1", "step-1")
        .expect_err("tampering after signing is refused");

    assert!(error.is_signature());
}

#[test]
fn verifies_renewal_against_exact_received_freshness_json() {
    let scenario = AuthorityScenario::new();
    let mut held = scenario
        .verify_budget_lease(BUDGET_LEASE_VALID)
        .expect("valid BudgetLease is held");

    scenario
        .apply_renewal_with_explicit_empty_flow_grants(&mut held, 300, false)
        .expect("signed freshness with an explicit empty array is accepted");
    let before = held.clone();
    let error = scenario
        .apply_renewal_with_explicit_empty_flow_grants(&mut held, 300, true)
        .expect_err("tampering after signing is refused");

    assert!(error.is_signature());
    assert_eq!(held, before);
}

#[test]
fn refuses_a_bad_signature_without_panicking() {
    let error = AuthorityScenario::new()
        .verify_flow_grant(FLOW_GRANT_TAMPERED)
        .expect_err("tampered signed content is refused");

    assert!(error.is_signature());
}

#[test]
fn refuses_noncanonical_base64url_without_panicking() {
    let error = AuthorityScenario::new()
        .verify_flow_grant(FLOW_GRANT_NONCANONICAL)
        .expect_err("non-canonical signature encoding is refused");

    assert!(error.is_signature());
}

#[test]
fn refuses_an_unknown_key_id_without_panicking() {
    let error = AuthorityScenario::without_keys()
        .verify_flow_grant(FLOW_GRANT_VALID)
        .expect_err("unknown key id is refused");

    assert!(error.is_untrusted_key());
}

#[test]
fn refuses_expired_authority_on_the_backend_clock() {
    let error = AuthorityScenario::new()
        .verify_flow_grant(FLOW_GRANT_EXPIRED)
        .expect_err("expired authority is refused");

    assert!(error.is_expired());
}

#[test]
fn refuses_a_flow_grant_for_another_backend() {
    let error = AuthorityScenario::new()
        .verify_flow_grant_for_another_backend(FLOW_GRANT_VALID)
        .expect_err("FlowGrant for another Backend is refused");

    assert!(error.is_binding());
}

#[test]
fn refuses_a_budget_lease_for_another_backend() {
    let error = AuthorityScenario::new()
        .verify_budget_lease_for_another_backend(BUDGET_LEASE_VALID)
        .expect_err("BudgetLease for another Backend is refused");

    assert!(error.is_binding());
}

#[test]
fn refuses_an_approval_record_for_another_backend() {
    let error = AuthorityScenario::new()
        .verify_approval_record_for_another_backend(APPROVAL_RECORD_VALID, "run-1", "step-1")
        .expect_err("ApprovalRecord for another Backend is refused");

    assert!(error.is_binding());
}

#[test]
fn refuses_a_budget_lease_over_its_cap() {
    let error = AuthorityScenario::new()
        .verify_budget_lease(BUDGET_LEASE_OVER_CAP)
        .expect_err("amount above cap is refused");

    assert!(error.is_budget());
}

#[test]
fn refuses_a_budget_lease_in_the_wrong_currency() {
    let error = AuthorityScenario::new()
        .verify_budget_lease(BUDGET_LEASE_WRONG_CURRENCY)
        .expect_err("currency mismatch is refused");

    assert!(error.is_budget());
}

#[test]
fn accepts_equal_decimal_amounts_in_different_contract_forms() {
    let scenario = AuthorityScenario::new();

    for (amount, cap) in [("10", "10.0"), ("10.0", "10.00"), ("10.00", "10")] {
        scenario
            .verify_budget_values(amount, "USD", cap, "USD")
            .expect("equivalent decimal values are accepted");
    }
}

#[test]
fn refuses_leading_zero_amounts_disallowed_by_the_contract_pattern() {
    let error = AuthorityScenario::new()
        .verify_budget_values("010", "USD", "10", "USD")
        .expect_err("leading zero is refused");

    assert!(error.is_budget());
}

#[test]
fn refuses_negative_amounts_and_caps() {
    let scenario = AuthorityScenario::new();

    for (amount, cap) in [("-1", "10"), ("1", "-10")] {
        let error = scenario
            .verify_budget_values(amount, "USD", cap, "USD")
            .expect_err("negative money is refused");
        assert!(error.is_budget());
    }
}

#[test]
fn refuses_exponents_and_other_malformed_amounts() {
    let scenario = AuthorityScenario::new();

    for value in ["1e1", "10.", ".10", "", "ten"] {
        let error = scenario
            .verify_budget_values(value, "USD", "10", "USD")
            .expect_err("malformed money is refused");
        assert!(error.is_budget());
    }
}

#[test]
fn refuses_an_approval_for_another_run() {
    let error = AuthorityScenario::new()
        .verify_approval_record(APPROVAL_RECORD_WRONG_RUN, "run-1", "step-1")
        .expect_err("another Run is refused");

    assert!(error.is_binding());
}

#[test]
fn refuses_an_approval_for_another_subject() {
    let error = AuthorityScenario::new()
        .verify_approval_record(APPROVAL_RECORD_VALID, "run-1", "step-other")
        .expect_err("another subject is refused");

    assert!(error.is_binding());
}

#[test]
fn canonicalization_matches_the_rfc_8785_sample() {
    let value = json!({
        "numbers": [333_333_333.333_333_3_f64, 1E30_f64, 4.50_f64, 2e-3_f64, 1e-27_f64],
        "string": "€$\u{000f}\nA'B\"\\\"/",
        "literals": [null, true, false]
    });

    let canonical = AuthorityScenario::canonicalize(&value).expect("value is canonicalized");

    assert_eq!(
        canonical,
        "{\"literals\":[null,true,false],\"numbers\":[333333333.3333333,1e+30,4.5,0.002,1e-27],\"string\":\"€$\\u000f\\nA'B\\\"\\\\\\\"/\"}"
    );
}

#[test]
fn signed_renewal_changes_only_local_freshness() {
    let scenario = AuthorityScenario::new();
    let mut held = scenario
        .verify_budget_lease(BUDGET_LEASE_VALID)
        .expect("valid BudgetLease is held");
    let digest = held.digest().to_owned();
    let not_after = held.not_after();

    scenario
        .apply_valid_renewal(&mut held, 300)
        .expect("matching signed freshness is accepted");

    assert_eq!(held.fresh_until(), scenario.now() + 300);
    assert_eq!(held.digest(), digest);
    assert_eq!(held.not_after(), not_after);
}

#[test]
fn mismatched_renewal_makes_no_partial_change() {
    let scenario = AuthorityScenario::new();
    let mut held = scenario
        .verify_budget_lease(BUDGET_LEASE_VALID)
        .expect("valid BudgetLease is held");
    let before = held.clone();

    let error = scenario
        .apply_mismatched_renewal(&mut held, 300)
        .expect_err("mismatched digest is refused");

    assert!(error.is_renewal());
    assert_eq!(held, before);
}

#[test]
fn renewal_for_another_backend_is_refused() {
    let scenario = AuthorityScenario::new();
    let mut held = scenario
        .verify_budget_lease(BUDGET_LEASE_VALID)
        .expect("valid BudgetLease is held");

    let error = scenario
        .apply_renewal_for_another_backend(&mut held, 300)
        .expect_err("freshness for another Backend is refused");

    assert!(error.is_renewal());
}

#[test]
fn renewal_with_a_bad_signature_is_refused() {
    let scenario = AuthorityScenario::new();
    let mut held = scenario
        .verify_budget_lease(BUDGET_LEASE_VALID)
        .expect("valid BudgetLease is held");

    let error = scenario
        .apply_renewal_with_bad_signature(&mut held, 300)
        .expect_err("tampered freshness is refused");

    assert!(error.is_signature());
}

#[test]
fn refuses_a_signature_that_names_another_algorithm() {
    let mut resource: serde_json::Value =
        serde_json::from_str(FLOW_GRANT_VALID).expect("valid fixture");
    resource["spec"]["signature"]["algorithm"] = json!("ES256");

    let error = AuthorityScenario::new()
        .verify_flow_grant(&resource.to_string())
        .expect_err("a signature under another algorithm is refused");

    assert!(error.is_signature());
}

#[test]
fn refuses_published_key_documents_that_are_not_ed25519_public_key_maps() {
    let x = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
    for document in [
        json!([]),
        json!({ "keys": [{ "kid": "key-1", "kty": "OKP", "crv": "Ed25519", "x": x }] }),
        json!({ "": { "kty": "OKP", "crv": "Ed25519", "x": x } }),
        json!({ "key-1": { "kty": "EC", "crv": "P-256", "x": x } }),
        json!({ "key-1": { "kty": "OKP", "crv": "X25519", "x": x } }),
        json!({ "key-1": { "kty": "OKP", "crv": "Ed25519", "x": x, "alg": "ES256" } }),
        json!({ "key-1": { "kty": "OKP", "crv": "Ed25519", "x": x, "d": x } }),
        json!({ "key-1": { "kty": "OKP", "crv": "Ed25519", "x": "c2hvcnQ" } }),
        json!({ "key-1": { "kty": "OKP", "crv": "Ed25519" } }),
    ] {
        assert!(
            AuthorityScenario::with_key_set(&document.to_string(), "backend-1").is_err(),
            "{document} must be refused"
        );
    }
}

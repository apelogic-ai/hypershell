use hypershell_governor_conformance::RunAdmissionScenario;

#[test]
fn admits_a_run_with_valid_grant_and_sufficient_budget() {
    RunAdmissionScenario::new()
        .expect("scenario is prepared")
        .admit("8.0", "USD")
        .expect("matching signed authority admits the Run");
}

#[test]
fn refuses_a_run_after_the_grant_expires_on_the_backend_clock() {
    let error = RunAdmissionScenario::new()
        .expect("scenario is prepared")
        .admit_at_grant_expiry("8.00", "USD")
        .expect_err("expired FlowGrant refuses the Run");

    assert!(error.is_expired());
}

#[test]
fn refuses_a_run_without_a_budget_lease() {
    let error = RunAdmissionScenario::new()
        .expect("scenario is prepared")
        .admit_without_lease("8.00", "USD")
        .expect_err("missing BudgetLease refuses the Run");

    assert!(error.is_budget());
}

#[test]
fn refuses_a_run_over_the_lease_amount() {
    let error = RunAdmissionScenario::new()
        .expect("scenario is prepared")
        .admit("8.01", "USD")
        .expect_err("requested spend above the lease amount refuses the Run");

    assert!(error.is_budget());
}

#[test]
fn refuses_a_run_over_the_flow_grant_spend_cap() {
    let error = RunAdmissionScenario::new()
        .expect("scenario is prepared")
        .admit_with_limits("6.00", "5.00", "8.00")
        .expect_err("requested spend above the FlowGrant cap refuses the Run");

    assert!(error.is_budget());
}

#[test]
fn refuses_a_run_when_request_and_authority_currencies_differ() {
    let error = RunAdmissionScenario::new()
        .expect("scenario is prepared")
        .admit("8.00", "EUR")
        .expect_err("requested currency must match signed authority");

    assert!(error.is_budget());
}

#[test]
fn refuses_a_run_when_grant_and_lease_currencies_differ() {
    let error = RunAdmissionScenario::new()
        .expect("scenario is prepared")
        .admit_with_authority_currencies("8.00", "USD", "EUR", "USD")
        .expect_err("signed grant and lease currencies must match");

    assert!(error.is_budget());
}

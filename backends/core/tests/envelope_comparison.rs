use hypershell_governor_core::envelope::{
    ComparisonOutcome, DifferenceClassification, EnvelopeComparison, EnvelopeParameter,
    EnvelopeParameters, ParameterValue, RequestedParameters, compare_request_to_envelope,
};
use std::collections::{BTreeMap, BTreeSet};

fn quantity(value: &str, unit: &str) -> ParameterValue {
    ParameterValue::Quantity {
        value: value.to_owned(),
        unit: unit.to_owned(),
    }
}

fn set(values: &[&str]) -> ParameterValue {
    ParameterValue::Set {
        values: values.iter().map(|value| (*value).to_owned()).collect(),
    }
}

fn parameter(
    allowance: ParameterValue,
    ceiling: ParameterValue,
    approvers: &[&str],
) -> EnvelopeParameter {
    EnvelopeParameter {
        allowance,
        ceiling,
        approvers: approvers
            .iter()
            .map(|approver| (*approver).to_owned())
            .collect(),
    }
}

fn parameters<const N: usize>(entries: [(&str, EnvelopeParameter); N]) -> EnvelopeParameters {
    entries
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value))
        .collect()
}

fn request<const N: usize>(entries: [(&str, ParameterValue); N]) -> RequestedParameters {
    entries
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value))
        .collect()
}

fn four_parameter_envelope() -> EnvelopeParameters {
    parameters([
        (
            "budget",
            parameter(
                quantity("10.00", "USD"),
                quantity("25.00", "USD"),
                &["finance-reviewer"],
            ),
        ),
        (
            "models",
            parameter(
                set(&["model-a"]),
                set(&["model-a", "model-b", "model-c"]),
                &["model-reviewer"],
            ),
        ),
        (
            "tools",
            parameter(set(&["read"]), set(&["read", "write"]), &["tool-reviewer"]),
        ),
        (
            "ttl",
            parameter(
                quantity("300", "seconds"),
                quantity("900", "seconds"),
                &["runtime-reviewer"],
            ),
        ),
    ])
}

#[test]
fn requests_at_or_below_the_allowance_are_inside() {
    let envelope = four_parameter_envelope();
    let requested = request([
        ("budget", quantity("9.50", "USD")),
        ("models", set(&["model-a"])),
        ("tools", set(&["read"])),
        ("ttl", quantity("300", "seconds")),
    ]);

    let comparison = compare_request_to_envelope(&requested, &envelope);

    assert_eq!(comparison.outcome, ComparisonOutcome::Inside);
    assert!(comparison.differences.is_empty());
}

#[test]
fn requests_above_the_allowance_at_or_below_the_ceiling_are_approvable() {
    let envelope = four_parameter_envelope();
    let requested = request([
        ("budget", quantity("20.00", "USD")),
        ("models", set(&["model-a", "model-b"])),
        ("tools", set(&["read", "write"])),
        ("ttl", quantity("900", "seconds")),
    ]);

    let comparison = compare_request_to_envelope(&requested, &envelope);

    assert_eq!(comparison.outcome, ComparisonOutcome::Approvable);
    assert_eq!(comparison.differences.len(), 4);
    assert!(comparison.differences.iter().all(|difference| {
        difference.classification == DifferenceClassification::Approvable
            && !difference.approvers.is_empty()
    }));
    assert_eq!(comparison.differences[2].parameter, "tools");
    assert_eq!(comparison.differences[2].requested, set(&["read", "write"]));
    assert_eq!(comparison.differences[2].allowed, Some(set(&["read"])));
    assert_eq!(
        comparison.differences[2].ceiling,
        Some(set(&["read", "write"]))
    );
    assert_eq!(
        comparison.differences[2].grant,
        Some(set(&["read", "write"]))
    );
}

#[test]
fn requests_above_the_ceiling_are_classified_above_ceiling() {
    let envelope = four_parameter_envelope();
    let requested = request([
        ("budget", quantity("25.01", "USD")),
        ("models", set(&["model-a", "model-d"])),
        ("tools", set(&["read", "admin"])),
        ("ttl", quantity("901", "seconds")),
    ]);

    let comparison = compare_request_to_envelope(&requested, &envelope);

    assert_eq!(comparison.outcome, ComparisonOutcome::AboveCeiling);
    assert_eq!(comparison.differences.len(), 4);
    assert!(comparison.differences.iter().all(|difference| {
        difference.classification == DifferenceClassification::AboveCeiling
            && difference.approvers.is_empty()
            && difference.allowed.is_some()
            && difference.ceiling.is_some()
            && difference.grant.is_none()
    }));
}

#[test]
fn mixed_requests_retain_every_difference_and_refusal_dominates() {
    let envelope = four_parameter_envelope();
    let requested = request([
        ("budget", quantity("20.00", "USD")),
        ("models", set(&["model-a"])),
        ("tools", set(&["read", "admin"])),
        ("ttl", quantity("300", "seconds")),
    ]);

    let comparison = compare_request_to_envelope(&requested, &envelope);

    assert_eq!(comparison.outcome, ComparisonOutcome::AboveCeiling);
    assert_eq!(comparison.differences.len(), 2);
    assert_eq!(comparison.differences[0].parameter, "budget");
    assert_eq!(
        comparison.differences[0].classification,
        DifferenceClassification::Approvable
    );
    assert_eq!(
        comparison.differences[0].approvers,
        BTreeSet::from(["finance-reviewer".to_owned()])
    );
    assert_eq!(comparison.differences[1].parameter, "tools");
    assert_eq!(
        comparison.differences[1].classification,
        DifferenceClassification::AboveCeiling
    );
    assert!(comparison.differences[1].approvers.is_empty());
}

#[test]
fn the_envelope_allowlist_makes_an_unknown_parameter_above_ceiling() {
    let envelope = four_parameter_envelope();
    let requested = request([("network", set(&["private"]))]);

    let comparison = compare_request_to_envelope(&requested, &envelope);

    assert_eq!(comparison.outcome, ComparisonOutcome::AboveCeiling);
    assert_eq!(comparison.differences.len(), 1);
    let difference = &comparison.differences[0];
    assert_eq!(difference.parameter, "network");
    assert_eq!(
        difference.classification,
        DifferenceClassification::AboveCeiling
    );
    assert_eq!(difference.requested, set(&["private"]));
    assert_eq!(difference.allowed, None);
    assert_eq!(difference.ceiling, None);
    assert_eq!(difference.grant, None);
    assert!(difference.approvers.is_empty());
}

#[test]
fn unit_and_type_mismatches_are_retained_above_ceiling() {
    let envelope = four_parameter_envelope();
    let requested = request([
        ("budget", quantity("10.00", "EUR")),
        ("tools", quantity("1", "tool")),
    ]);

    let comparison = compare_request_to_envelope(&requested, &envelope);

    assert_eq!(comparison.outcome, ComparisonOutcome::AboveCeiling);
    assert_eq!(comparison.differences.len(), 2);
    assert!(comparison.differences.iter().all(|difference| {
        difference.classification == DifferenceClassification::AboveCeiling
            && difference.allowed.is_some()
            && difference.ceiling.is_some()
            && difference.approvers.is_empty()
    }));
}

#[test]
fn inconsistent_envelope_ranges_fail_closed_with_each_difference_retained() {
    let envelope = parameters([
        (
            "descending",
            parameter(
                quantity("10", "credits"),
                quantity("5", "credits"),
                &["reviewer"],
            ),
        ),
        (
            "unit-mismatch",
            parameter(
                quantity("10", "credits"),
                quantity("20", "seconds"),
                &["reviewer"],
            ),
        ),
        (
            "type-mismatch",
            parameter(quantity("10", "credits"), set(&["ten"]), &["reviewer"]),
        ),
    ]);
    let requested = request([
        ("descending", quantity("4", "credits")),
        ("unit-mismatch", quantity("5", "credits")),
        ("type-mismatch", quantity("5", "credits")),
    ]);

    let comparison = compare_request_to_envelope(&requested, &envelope);

    assert_eq!(comparison.outcome, ComparisonOutcome::AboveCeiling);
    assert_eq!(comparison.differences.len(), 3);
    assert!(comparison.differences.iter().all(|difference| {
        difference.classification == DifferenceClassification::AboveCeiling
            && difference.allowed.is_some()
            && difference.ceiling.is_some()
            && difference.approvers.is_empty()
            && difference.grant.is_none()
    }));
}

#[test]
fn malformed_quantities_are_retained_above_ceiling() {
    let envelope = parameters([(
        "quantity",
        parameter(
            quantity("1000", "credits"),
            quantity("2000", "credits"),
            &["reviewer"],
        ),
    )]);

    for malformed in ["1e3", "-1", "01", "1."] {
        let requested = request([("quantity", quantity(malformed, "credits"))]);

        let comparison = compare_request_to_envelope(&requested, &envelope);

        assert_eq!(comparison.outcome, ComparisonOutcome::AboveCeiling);
        assert_eq!(comparison.differences.len(), 1);
        assert_eq!(
            comparison.differences[0].requested,
            quantity(malformed, "credits")
        );
        assert_eq!(
            comparison.differences[0].classification,
            DifferenceClassification::AboveCeiling
        );
    }
}

#[test]
fn an_empty_approver_set_cannot_make_a_difference_approvable() {
    let envelope = parameters([(
        "quantity",
        parameter(quantity("1", "credits"), quantity("2", "credits"), &[]),
    )]);
    let requested = request([("quantity", quantity("2", "credits"))]);

    let comparison = compare_request_to_envelope(&requested, &envelope);

    assert_eq!(comparison.outcome, ComparisonOutcome::AboveCeiling);
    assert_eq!(comparison.differences.len(), 1);
    assert_eq!(
        comparison.differences[0].classification,
        DifferenceClassification::AboveCeiling
    );
    assert!(comparison.differences[0].approvers.is_empty());
    assert_eq!(comparison.differences[0].grant, None);
}

#[test]
fn comparison_results_round_trip_through_json() {
    let envelope = parameters([(
        "budget",
        parameter(
            quantity("10.00", "credits"),
            quantity("20.00", "credits"),
            &["reviewer"],
        ),
    )]);
    let requested = request([("budget", quantity("15.00", "credits"))]);
    let comparison = compare_request_to_envelope(&requested, &envelope);

    let encoded = serde_json::to_value(&comparison).expect("comparison serializes");
    assert_eq!(encoded["outcome"], "approvable");
    assert_eq!(encoded["differences"][0]["parameter"], "budget");
    assert_eq!(encoded["differences"][0]["requested"]["kind"], "quantity");
    assert_eq!(encoded["differences"][0]["requested"]["value"], "15.00");
    assert_eq!(encoded["differences"][0]["requested"]["unit"], "credits");
    assert_eq!(encoded["differences"][0]["classification"], "approvable");
    assert_eq!(
        encoded["differences"][0]["grant"],
        encoded["differences"][0]["requested"]
    );

    let decoded: EnvelopeComparison =
        serde_json::from_value(encoded).expect("comparison deserializes");
    assert_eq!(decoded, comparison);
}

#[test]
fn parameter_names_do_not_select_comparison_behavior() {
    let envelope = parameters([
        (
            "arbitrary-quantity",
            parameter(
                quantity("1", "widgets"),
                quantity("2", "widgets"),
                &["reviewer"],
            ),
        ),
        (
            "arbitrary-set",
            parameter(set(&["one"]), set(&["one", "two"]), &["reviewer"]),
        ),
    ]);
    let requested = BTreeMap::from([
        ("arbitrary-quantity".to_owned(), quantity("2", "widgets")),
        ("arbitrary-set".to_owned(), set(&["one", "two"])),
    ]);

    let comparison = compare_request_to_envelope(&requested, &envelope);

    assert_eq!(comparison.outcome, ComparisonOutcome::Approvable);
    assert_eq!(comparison.differences.len(), 2);
}

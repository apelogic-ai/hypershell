use serde::{Deserialize, Serialize};
use std::{cmp::Ordering, collections::BTreeMap, collections::BTreeSet};

pub type EnvelopeParameters = BTreeMap<String, EnvelopeParameter>;
pub type RequestedParameters = BTreeMap<String, ParameterValue>;

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ParameterValue {
    Quantity { value: String, unit: String },
    Set { values: BTreeSet<String> },
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvelopeParameter {
    pub allowance: ParameterValue,
    pub ceiling: ParameterValue,
    pub approvers: BTreeSet<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvelopeComparison {
    pub outcome: ComparisonOutcome,
    pub differences: Vec<ParameterDifference>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ComparisonOutcome {
    Inside,
    Approvable,
    AboveCeiling,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParameterDifference {
    pub parameter: String,
    pub requested: ParameterValue,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed: Option<ParameterValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ceiling: Option<ParameterValue>,
    pub classification: DifferenceClassification,
    pub approvers: BTreeSet<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grant: Option<ParameterValue>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DifferenceClassification {
    Approvable,
    AboveCeiling,
}

#[must_use]
pub fn compare_request_to_envelope(
    requested: &RequestedParameters,
    envelope: &EnvelopeParameters,
) -> EnvelopeComparison {
    let mut differences = Vec::new();
    let mut outcome = ComparisonOutcome::Inside;

    for (parameter, requested_value) in requested {
        let Some(limit) = envelope.get(parameter) else {
            differences.push(ParameterDifference {
                parameter: parameter.clone(),
                requested: requested_value.clone(),
                allowed: None,
                ceiling: None,
                classification: DifferenceClassification::AboveCeiling,
                approvers: BTreeSet::new(),
                grant: None,
            });
            outcome = ComparisonOutcome::AboveCeiling;
            continue;
        };

        let valid_range = is_at_or_below(&limit.allowance, &limit.ceiling) == Some(true);
        if valid_range && is_at_or_below(requested_value, &limit.allowance) == Some(true) {
            continue;
        }

        let classification = if valid_range
            && !limit.approvers.is_empty()
            && is_at_or_below(requested_value, &limit.ceiling) == Some(true)
        {
            if outcome == ComparisonOutcome::Inside {
                outcome = ComparisonOutcome::Approvable;
            }
            DifferenceClassification::Approvable
        } else {
            outcome = ComparisonOutcome::AboveCeiling;
            DifferenceClassification::AboveCeiling
        };
        let approvers = if classification == DifferenceClassification::Approvable {
            limit.approvers.clone()
        } else {
            BTreeSet::new()
        };
        let grant = (classification == DifferenceClassification::Approvable)
            .then(|| requested_value.clone());
        differences.push(ParameterDifference {
            parameter: parameter.clone(),
            requested: requested_value.clone(),
            allowed: Some(limit.allowance.clone()),
            ceiling: Some(limit.ceiling.clone()),
            classification,
            approvers,
            grant,
        });
    }

    EnvelopeComparison {
        outcome,
        differences,
    }
}

fn is_at_or_below(value: &ParameterValue, limit: &ParameterValue) -> Option<bool> {
    match (value, limit) {
        (
            ParameterValue::Quantity { value, unit },
            ParameterValue::Quantity {
                value: limit,
                unit: limit_unit,
            },
        ) if unit == limit_unit => {
            compare_decimal(value, limit).map(|ordering| ordering != Ordering::Greater)
        }
        (
            ParameterValue::Set { values },
            ParameterValue::Set {
                values: limit_values,
            },
        ) => Some(values.is_subset(limit_values)),
        _ => None,
    }
}

fn compare_decimal(left: &str, right: &str) -> Option<Ordering> {
    let (left_whole, left_fraction) = parse_decimal(left)?;
    let (right_whole, right_fraction) = parse_decimal(right)?;
    let whole = left_whole
        .len()
        .cmp(&right_whole.len())
        .then_with(|| left_whole.cmp(right_whole));
    if whole != Ordering::Equal {
        return Some(whole);
    }
    let width = left_fraction.len().max(right_fraction.len());
    for index in 0..width {
        let left_digit = left_fraction.as_bytes().get(index).copied().unwrap_or(b'0');
        let right_digit = right_fraction
            .as_bytes()
            .get(index)
            .copied()
            .unwrap_or(b'0');
        let ordering = left_digit.cmp(&right_digit);
        if ordering != Ordering::Equal {
            return Some(ordering);
        }
    }
    Some(Ordering::Equal)
}

fn parse_decimal(value: &str) -> Option<(&str, &str)> {
    let (whole, fraction) = value.split_once('.').unwrap_or((value, ""));
    if whole.is_empty()
        || (whole != "0"
            && (whole.starts_with('0') || !whole.bytes().all(|byte| byte.is_ascii_digit())))
        || (whole == "0" && !whole.bytes().all(|byte| byte.is_ascii_digit()))
        || (value.contains('.') && fraction.is_empty())
        || !fraction.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    Some((whole, fraction))
}

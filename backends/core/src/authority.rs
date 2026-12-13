use crate::generated::{ApprovalRecord, AuthorityRenewResponse, BudgetLease, FlowGrant, Money};
use aws_lc_rs::{
    digest::{SHA256, digest},
    signature::{ED25519, UnparsedPublicKey},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use jiff::Timestamp;
use serde::Deserialize;
use serde_json::Value;
use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    error::Error,
    fmt,
    time::{SystemTime, UNIX_EPOCH},
};

const NANOS_PER_SECOND: i128 = 1_000_000_000;

pub trait BackendClock: Send + Sync {
    fn unix_nanoseconds(&self) -> i128;
}

#[derive(Clone, Copy, Debug, Default)]
pub struct SystemClock;

impl BackendClock for SystemClock {
    fn unix_nanoseconds(&self) -> i128 {
        match SystemTime::now().duration_since(UNIX_EPOCH) {
            Ok(duration) => clamp_nanoseconds(duration.as_nanos()),
            Err(error) => -clamp_nanoseconds(error.duration().as_nanos()),
        }
    }
}

fn clamp_nanoseconds(value: u128) -> i128 {
    i128::try_from(value).unwrap_or(i128::MAX)
}

#[derive(Clone, Debug)]
pub struct AuthorityKeySet {
    keys: HashMap<String, [u8; 32]>,
}

impl AuthorityKeySet {
    pub fn from_json(source: &str) -> Result<Self, AuthorityError> {
        let configured: HashMap<String, PublicJwk> =
            serde_json::from_str(source).map_err(|_| AuthorityError::configuration())?;
        let mut keys = HashMap::with_capacity(configured.len());
        for (key_id, jwk) in configured {
            if key_id.is_empty() || jwk.kty != "OKP" || jwk.crv != "Ed25519" {
                return Err(AuthorityError::configuration());
            }
            let decoded = decode_canonical(&jwk.x, 32).ok_or_else(AuthorityError::configuration)?;
            let key = <[u8; 32]>::try_from(decoded.as_slice())
                .map_err(|_| AuthorityError::configuration())?;
            keys.insert(key_id, key);
        }
        Ok(Self { keys })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PublicJwk {
    kty: String,
    crv: String,
    x: String,
}

pub struct AuthorityVerifier<C> {
    keys: AuthorityKeySet,
    clock: C,
    backend_id: String,
}

impl<C> AuthorityVerifier<C>
where
    C: BackendClock,
{
    pub fn new(
        keys: AuthorityKeySet,
        clock: C,
        backend_id: String,
    ) -> Result<Self, AuthorityError> {
        if backend_id.is_empty() {
            return Err(AuthorityError::configuration());
        }
        Ok(Self {
            keys,
            clock,
            backend_id,
        })
    }

    pub fn verify_flow_grant(&self, received: &Value) -> Result<HeldAuthority, AuthorityError> {
        let canonical = self.verify_received_resource(received)?;
        let resource = serde_json::from_value::<FlowGrant>(received.clone())
            .map_err(|_| AuthorityError::invalid())?;
        let signed = &resource.spec.signed;
        self.verify_backend(&signed.backend_ref.id)?;
        validate_money(&signed.spend_cap)?;
        self.hold(
            AuthorityKind::FlowGrant,
            &signed.grant_id,
            &signed.not_after,
            &canonical,
        )
    }

    pub fn verify_budget_lease(&self, received: &Value) -> Result<HeldAuthority, AuthorityError> {
        let canonical = self.verify_received_resource(received)?;
        let resource = serde_json::from_value::<BudgetLease>(received.clone())
            .map_err(|_| AuthorityError::invalid())?;
        let signed = &resource.spec.signed;
        self.verify_backend(&signed.backend_ref.id)?;
        validate_budget(&signed.amount, &signed.cap)?;
        self.hold(
            AuthorityKind::BudgetLease,
            &signed.lease_id,
            &signed.not_after,
            &canonical,
        )
    }

    pub fn verify_approval_record(
        &self,
        received: &Value,
        run_id: &str,
        subject: &str,
    ) -> Result<HeldAuthority, AuthorityError> {
        let canonical = self.verify_received_resource(received)?;
        let resource = serde_json::from_value::<ApprovalRecord>(received.clone())
            .map_err(|_| AuthorityError::invalid())?;
        let signed = &resource.spec.signed;
        self.verify_backend(&signed.backend_ref.id)?;
        if signed.run_ref.id != run_id || signed.subject_ref != subject {
            return Err(AuthorityError::binding());
        }
        self.hold(
            AuthorityKind::ApprovalRecord,
            &signed.approval_id,
            &signed.not_after,
            &canonical,
        )
    }

    pub fn admit_run(
        &self,
        flow_grant: &Value,
        budget_lease: Option<&Value>,
        requested: &Money,
    ) -> Result<AdmittedRunAuthority, AuthorityError> {
        let held_flow_grant = self.verify_flow_grant(flow_grant)?;
        let flow_grant = serde_json::from_value::<FlowGrant>(flow_grant.clone())
            .map_err(|_| AuthorityError::invalid())?;
        let budget_lease = budget_lease.ok_or_else(AuthorityError::budget)?;
        let held_budget_lease = self.verify_budget_lease(budget_lease)?;
        let budget_lease = serde_json::from_value::<BudgetLease>(budget_lease.clone())
            .map_err(|_| AuthorityError::invalid())?;

        validate_money(requested)?;
        let grant_cap = &flow_grant.spec.signed.spend_cap;
        let lease_amount = &budget_lease.spec.signed.amount;
        let lease_cap = &budget_lease.spec.signed.cap;
        if requested.currency != grant_cap.currency
            || requested.currency != lease_amount.currency
            || requested.currency != lease_cap.currency
            || !is_within_cap(&requested.amount, &grant_cap.amount)
            || !is_within_cap(&requested.amount, &lease_amount.amount)
        {
            return Err(AuthorityError::budget());
        }

        Ok(AdmittedRunAuthority {
            flow_grant: held_flow_grant,
            budget_lease: held_budget_lease,
        })
    }

    pub fn admit_runtime_run(
        &self,
        flow_grants: &[Value],
        runtime_arn: &str,
        caller_principal: &str,
    ) -> Result<AdmittedRuntimeAuthority, AuthorityError> {
        let caller_role =
            normalize_iam_principal(caller_principal).ok_or_else(AuthorityError::binding)?;
        let caller_role = iam_role_identity(&caller_role).ok_or_else(AuthorityError::binding)?;
        self.admit_matching_runtime_run(flow_grants, |resource| {
            if !runtime_and_caller_match(resource, runtime_arn, caller_role) {
                return None;
            }
            let allowed_tools = one_allowed_tool_list(resource)?;
            Some(RunGrantMatch {
                requested_no_tools: allowed_tools.is_empty(),
                allowed_tools,
                agent_id: None,
                harness_id: None,
            })
        })
    }

    pub fn admit_launcher_run(
        &self,
        flow_grants: &[Value],
        launcher_arn: &str,
        caller_principal: &str,
        agent_id: &str,
        harness_id: &str,
    ) -> Result<AdmittedRuntimeAuthority, AuthorityError> {
        if launcher_arn.is_empty() || agent_id.is_empty() || harness_id.is_empty() {
            return Err(AuthorityError::binding());
        }
        let caller_role =
            normalize_iam_principal(caller_principal).ok_or_else(AuthorityError::binding)?;
        let caller_role = iam_role_identity(&caller_role).ok_or_else(AuthorityError::binding)?;
        self.admit_matching_runtime_run(flow_grants, |resource| {
            launcher_grant_match(resource, launcher_arn, caller_role, agent_id, harness_id)
        })
    }

    fn admit_matching_runtime_run(
        &self,
        flow_grants: &[Value],
        mut match_grant: impl FnMut(&FlowGrant) -> Option<RunGrantMatch>,
    ) -> Result<AdmittedRuntimeAuthority, AuthorityError> {
        let mut selected: Option<(u64, String, HeldAuthority, RunGrantMatch)> = None;
        let mut matching_expired = false;

        for received in flow_grants {
            let Ok(resource) = serde_json::from_value::<FlowGrant>(received.clone()) else {
                continue;
            };
            let Some(matched) = match_grant(&resource) else {
                continue;
            };
            let held = match self.verify_flow_grant(received) {
                Ok(held) => held,
                Err(error) if error.is_expired() => {
                    matching_expired = true;
                    continue;
                }
                Err(_) => continue,
            };
            let sequence = resource.spec.signed.policy_sequence.get();
            let grant_id = resource.spec.signed.grant_id;
            let replaces_selected = selected
                .as_ref()
                .is_none_or(|current| (sequence, grant_id.as_str()) > (current.0, &current.1));
            if replaces_selected {
                selected = Some((sequence, grant_id, held, matched));
            }
        }

        let Some((_, grant_id, flow_grant, matched)) = selected else {
            return Err(if matching_expired {
                AuthorityError::expired()
            } else {
                AuthorityError::binding()
            });
        };
        // A launcher run whose requested tools share nothing with the launcher is refused; a run granted no tools
        // at all is admitted, and its run token allows no tool call.
        if matched.agent_id.is_some()
            && matched.allowed_tools.is_empty()
            && !matched.requested_no_tools
        {
            return Err(AuthorityError::empty_tool_intersection());
        }
        Ok(AdmittedRuntimeAuthority {
            grant_id,
            flow_grant,
            allowed_tools: matched.allowed_tools,
            agent_id: matched.agent_id,
            harness_id: matched.harness_id,
        })
    }

    pub fn apply_renewal(
        &self,
        received: &Value,
        held: &mut [HeldAuthority],
    ) -> Result<(), AuthorityError> {
        let freshness_object = received
            .pointer("/freshness")
            .and_then(Value::as_object)
            .ok_or_else(AuthorityError::renewal)?;
        let key_id = freshness_object
            .get("keyId")
            .and_then(Value::as_str)
            .ok_or_else(AuthorityError::signature)?;
        let signature = freshness_object
            .get("signature")
            .and_then(Value::as_str)
            .ok_or_else(AuthorityError::signature)?;
        let mut signed = freshness_object.clone();
        signed
            .remove("signature")
            .ok_or_else(AuthorityError::renewal)?;
        let canonical =
            canonical_bytes(&Value::Object(signed)).map_err(|_| AuthorityError::renewal())?;
        self.verify_detached(key_id, signature, &canonical)?;

        let response = serde_json::from_value::<AuthorityRenewResponse>(received.clone())
            .map_err(|_| AuthorityError::renewal())?;
        let freshness = &response.freshness;
        if freshness.backend_id != self.backend_id {
            return Err(AuthorityError::renewal());
        }

        let mut matched = Vec::new();
        if let Some(reference) = &freshness.budget_lease {
            matched.push(find_authority(
                held,
                AuthorityKind::BudgetLease,
                &reference.id,
                &reference.digest,
            )?);
        }
        for reference in &freshness.flow_grants {
            matched.push(find_authority(
                held,
                AuthorityKind::FlowGrant,
                &reference.id,
                &reference.digest,
            )?);
        }
        matched.sort_unstable();
        if matched.windows(2).any(|indices| indices[0] == indices[1]) {
            return Err(AuthorityError::renewal());
        }

        let lifetime = i128::from(freshness.valid_for_seconds.get())
            .checked_mul(NANOS_PER_SECOND)
            .ok_or_else(AuthorityError::renewal)?;
        let fresh_until = self
            .clock
            .unix_nanoseconds()
            .checked_add(lifetime)
            .ok_or_else(AuthorityError::renewal)?;
        for index in matched {
            held[index].fresh_until_ns = fresh_until;
        }
        Ok(())
    }

    fn verify_received_resource(&self, received: &Value) -> Result<Vec<u8>, AuthorityError> {
        let signed = received
            .pointer("/spec/signed")
            .ok_or_else(AuthorityError::signature)?;
        let signature = received
            .pointer("/spec/signature")
            .and_then(Value::as_object)
            .ok_or_else(AuthorityError::signature)?;
        if signature.get("algorithm").and_then(Value::as_str) != Some("Ed25519") {
            return Err(AuthorityError::signature());
        }
        let key_id = signature
            .get("keyId")
            .and_then(Value::as_str)
            .ok_or_else(AuthorityError::signature)?;
        let value = signature
            .get("value")
            .and_then(Value::as_str)
            .ok_or_else(AuthorityError::signature)?;
        let canonical = canonical_bytes(signed).map_err(|_| AuthorityError::signature())?;
        self.verify_detached(key_id, value, &canonical)?;
        Ok(canonical)
    }

    fn verify_detached(
        &self,
        key_id: &str,
        signature: &str,
        message: &[u8],
    ) -> Result<(), AuthorityError> {
        let key = self
            .keys
            .keys
            .get(key_id)
            .ok_or_else(AuthorityError::untrusted_key)?;
        let signature = decode_canonical(signature, 64).ok_or_else(AuthorityError::signature)?;
        UnparsedPublicKey::new(&ED25519, key)
            .verify(message, &signature)
            .map_err(|_| AuthorityError::signature())
    }

    fn verify_backend(&self, backend_id: &str) -> Result<(), AuthorityError> {
        if backend_id == self.backend_id {
            Ok(())
        } else {
            Err(AuthorityError::binding())
        }
    }

    fn hold(
        &self,
        kind: AuthorityKind,
        id: &str,
        not_after: &str,
        canonical: &[u8],
    ) -> Result<HeldAuthority, AuthorityError> {
        let not_after_ns = not_after
            .parse::<Timestamp>()
            .map_err(|_| AuthorityError::expired())?
            .as_nanosecond();
        let now = self.clock.unix_nanoseconds();
        if not_after_ns <= now {
            return Err(AuthorityError::expired());
        }
        Ok(HeldAuthority {
            kind,
            id: id.to_owned(),
            digest: signed_digest(canonical),
            not_after_ns,
            fresh_until_ns: now,
        })
    }
}

fn runtime_and_caller_match(
    grant: &FlowGrant,
    runtime_arn: &str,
    caller_role: IamRoleIdentity<'_>,
) -> bool {
    let principal = &grant.spec.signed.principal;
    let runtime_matches = principal
        .agent_ref
        .as_ref()
        .is_some_and(|agent| agent.id == runtime_arn);
    let direct_runtime_shape = principal.launcher_ref.is_none()
        && principal.allowed_harnesses.is_none()
        && grant.spec.signed.launcher_tools_by_step.is_empty();
    let mut caller_matches = false;
    for granted_principal in &principal.caller_principals {
        let Some(granted_role) = iam_role_identity(granted_principal) else {
            return false;
        };
        caller_matches |= granted_role == caller_role;
    }
    runtime_matches && direct_runtime_shape && caller_matches
}

struct RunGrantMatch {
    allowed_tools: Vec<String>,
    agent_id: Option<String>,
    harness_id: Option<String>,
    /// The grant asked for no tools at all (a prompt-only run), as opposed to tools the launcher doesn't share.
    requested_no_tools: bool,
}

fn launcher_grant_match(
    grant: &FlowGrant,
    launcher_arn: &str,
    caller_role: IamRoleIdentity<'_>,
    agent_id: &str,
    harness_id: &str,
) -> Option<RunGrantMatch> {
    let principal = &grant.spec.signed.principal;
    if principal.agent_ref.as_ref()?.id != agent_id
        || principal.launcher_ref.as_ref()?.id != launcher_arn
    {
        return None;
    }
    let harnesses = principal.allowed_harnesses.as_ref()?;
    if harnesses.is_empty()
        || harnesses.iter().any(String::is_empty)
        || harnesses.iter().collect::<HashSet<_>>().len() != harnesses.len()
        || !harnesses.iter().any(|allowed| allowed == harness_id)
    {
        return None;
    }
    if !caller_list_matches(&principal.caller_principals, caller_role) {
        return None;
    }
    let agent_tools = one_allowed_tool_list(grant)?;
    let requested_no_tools = agent_tools.is_empty();
    let launcher_tools = one_tool_list(&grant.spec.signed.launcher_tools_by_step)?;
    let launcher_tools = launcher_tools.iter().collect::<HashSet<_>>();
    let allowed_tools = agent_tools
        .into_iter()
        .filter(|tool| launcher_tools.contains(tool))
        .collect();
    Some(RunGrantMatch {
        allowed_tools,
        requested_no_tools,
        agent_id: Some(agent_id.to_owned()),
        harness_id: Some(harness_id.to_owned()),
    })
}

fn caller_list_matches(callers: &[String], caller_role: IamRoleIdentity<'_>) -> bool {
    let mut matched = false;
    for granted_principal in callers {
        let Some(granted_role) = iam_role_identity(granted_principal) else {
            return false;
        };
        matched |= granted_role == caller_role;
    }
    matched
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct IamRoleIdentity<'a> {
    partition: &'a str,
    account: &'a str,
    role_name: &'a str,
}

fn iam_role_identity(principal: &str) -> Option<IamRoleIdentity<'_>> {
    let mut parts = principal.splitn(6, ':');
    if parts.next()? != "arn" {
        return None;
    }
    let partition = parts.next()?;
    if parts.next()? != "iam" || !parts.next()?.is_empty() {
        return None;
    }
    let account = parts.next()?;
    let resource = parts.next()?;
    let role = resource.strip_prefix("role/")?;
    if role.split('/').any(str::is_empty) {
        return None;
    }
    let role_name = role.rsplit('/').next()?;
    if partition.is_empty() || account.is_empty() || role_name.is_empty() {
        return None;
    }
    Some(IamRoleIdentity {
        partition,
        account,
        role_name,
    })
}

fn one_allowed_tool_list(grant: &FlowGrant) -> Option<Vec<String>> {
    one_tool_list(&grant.spec.signed.tools_by_step)
}

fn one_tool_list(tools_by_step: &serde_json::Map<String, Value>) -> Option<Vec<String>> {
    let mut values = tools_by_step.values();
    let tools = values.next()?.as_array()?;
    if values.next().is_some() {
        return None;
    }
    tools
        .iter()
        .map(|tool| {
            tool.as_str()
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
        })
        .collect()
}

#[must_use]
pub fn normalize_iam_principal(principal: &str) -> Option<String> {
    let mut parts = principal.splitn(6, ':');
    if parts.next()? != "arn" {
        return None;
    }
    let partition = parts.next()?;
    let service = parts.next()?;
    if !parts.next()?.is_empty() {
        return None;
    }
    let account = parts.next()?;
    let resource = parts.next()?;
    if partition.is_empty() || account.is_empty() {
        return None;
    }
    match service {
        "iam" if resource.starts_with("role/") && resource.len() > "role/".len() => {
            Some(principal.to_owned())
        }
        "sts" => {
            let assumed = resource.strip_prefix("assumed-role/")?;
            let (role, session) = assumed.split_once('/')?;
            if role.is_empty() || session.is_empty() || session.contains('/') {
                return None;
            }
            Some(format!("arn:{partition}:iam::{account}:role/{role}"))
        }
        _ => None,
    }
}

fn find_authority(
    held: &[HeldAuthority],
    kind: AuthorityKind,
    id: &str,
    expected_digest: &str,
) -> Result<usize, AuthorityError> {
    let index = held
        .iter()
        .position(|authority| authority.kind == kind && authority.id == id)
        .ok_or_else(AuthorityError::renewal)?;
    if held[index].digest != expected_digest {
        return Err(AuthorityError::renewal());
    }
    Ok(index)
}

fn decode_canonical(value: &str, expected_len: usize) -> Option<Vec<u8>> {
    let decoded = URL_SAFE_NO_PAD.decode(value).ok()?;
    if decoded.len() != expected_len || URL_SAFE_NO_PAD.encode(&decoded) != value {
        return None;
    }
    Some(decoded)
}

fn canonical_bytes(value: &Value) -> Result<Vec<u8>, serde_json::Error> {
    serde_json_canonicalizer::to_vec(value)
}

pub fn canonicalize_json(value: &Value) -> Result<String, AuthorityError> {
    serde_json_canonicalizer::to_string(value).map_err(|_| AuthorityError::signature())
}

fn signed_digest(canonical: &[u8]) -> String {
    let hash = digest(&SHA256, canonical);
    let mut output = String::with_capacity(7 + hash.as_ref().len() * 2);
    output.push_str("sha256:");
    for byte in hash.as_ref() {
        use fmt::Write as _;
        let _ = write!(output, "{byte:02x}");
    }
    output
}

fn validate_budget(amount: &Money, cap: &Money) -> Result<(), AuthorityError> {
    validate_money(amount)?;
    validate_money(cap)?;
    if amount.currency != cap.currency || !is_within_cap(&amount.amount, &cap.amount) {
        return Err(AuthorityError::budget());
    }
    Ok(())
}

fn is_within_cap(amount: &str, cap: &str) -> bool {
    matches!(
        compare_decimal(amount, cap),
        Some(Ordering::Less | Ordering::Equal)
    )
}

fn validate_money(money: &Money) -> Result<(), AuthorityError> {
    if money.currency.len() != 3 || !money.currency.bytes().all(|byte| byte.is_ascii_uppercase()) {
        return Err(AuthorityError::budget());
    }
    parse_decimal(&money.amount)
        .map(|_| ())
        .ok_or_else(AuthorityError::budget)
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
        let order = left_digit.cmp(&right_digit);
        if order != Ordering::Equal {
            return Some(order);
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

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum AuthorityKind {
    FlowGrant,
    BudgetLease,
    ApprovalRecord,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdmittedRunAuthority {
    flow_grant: HeldAuthority,
    budget_lease: HeldAuthority,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdmittedRuntimeAuthority {
    grant_id: String,
    flow_grant: HeldAuthority,
    allowed_tools: Vec<String>,
    agent_id: Option<String>,
    harness_id: Option<String>,
}

impl AdmittedRuntimeAuthority {
    #[must_use]
    pub fn grant_id(&self) -> &str {
        &self.grant_id
    }

    #[must_use]
    pub fn grant_digest(&self) -> &str {
        self.flow_grant.digest()
    }

    #[must_use]
    pub fn not_after(&self) -> i128 {
        self.flow_grant.not_after()
    }

    #[must_use]
    pub fn allowed_tools(&self) -> &[String] {
        &self.allowed_tools
    }

    #[must_use]
    pub fn agent_id(&self) -> Option<&str> {
        self.agent_id.as_deref()
    }

    #[must_use]
    pub fn harness_id(&self) -> Option<&str> {
        self.harness_id.as_deref()
    }
}

impl AdmittedRunAuthority {
    #[must_use]
    pub fn flow_grant(&self) -> &HeldAuthority {
        &self.flow_grant
    }

    #[must_use]
    pub fn budget_lease(&self) -> &HeldAuthority {
        &self.budget_lease
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HeldAuthority {
    kind: AuthorityKind,
    id: String,
    digest: String,
    not_after_ns: i128,
    fresh_until_ns: i128,
}

impl HeldAuthority {
    #[must_use]
    pub fn id(&self) -> &str {
        &self.id
    }

    #[must_use]
    pub fn digest(&self) -> &str {
        &self.digest
    }

    #[must_use]
    pub fn not_after(&self) -> i128 {
        self.not_after_ns.div_euclid(NANOS_PER_SECOND)
    }

    #[must_use]
    pub fn fresh_until(&self) -> i128 {
        self.fresh_until_ns.div_euclid(NANOS_PER_SECOND)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum AuthorityErrorKind {
    Configuration,
    Invalid,
    Signature,
    UntrustedKey,
    Expired,
    Binding,
    Budget,
    Renewal,
    EmptyToolIntersection,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorityError {
    kind: AuthorityErrorKind,
}

impl AuthorityError {
    const fn new(kind: AuthorityErrorKind) -> Self {
        Self { kind }
    }

    const fn configuration() -> Self {
        Self::new(AuthorityErrorKind::Configuration)
    }

    const fn invalid() -> Self {
        Self::new(AuthorityErrorKind::Invalid)
    }

    const fn signature() -> Self {
        Self::new(AuthorityErrorKind::Signature)
    }

    const fn untrusted_key() -> Self {
        Self::new(AuthorityErrorKind::UntrustedKey)
    }

    const fn expired() -> Self {
        Self::new(AuthorityErrorKind::Expired)
    }

    const fn binding() -> Self {
        Self::new(AuthorityErrorKind::Binding)
    }

    const fn budget() -> Self {
        Self::new(AuthorityErrorKind::Budget)
    }

    const fn renewal() -> Self {
        Self::new(AuthorityErrorKind::Renewal)
    }

    const fn empty_tool_intersection() -> Self {
        Self::new(AuthorityErrorKind::EmptyToolIntersection)
    }

    #[must_use]
    pub fn is_signature(&self) -> bool {
        self.kind == AuthorityErrorKind::Signature
    }

    #[must_use]
    pub fn is_untrusted_key(&self) -> bool {
        self.kind == AuthorityErrorKind::UntrustedKey
    }

    #[must_use]
    pub fn is_expired(&self) -> bool {
        self.kind == AuthorityErrorKind::Expired
    }

    #[must_use]
    pub fn is_binding(&self) -> bool {
        self.kind == AuthorityErrorKind::Binding
    }

    #[must_use]
    pub fn is_budget(&self) -> bool {
        self.kind == AuthorityErrorKind::Budget
    }

    #[must_use]
    pub fn is_renewal(&self) -> bool {
        self.kind == AuthorityErrorKind::Renewal
    }

    #[must_use]
    pub fn is_empty_tool_intersection(&self) -> bool {
        self.kind == AuthorityErrorKind::EmptyToolIntersection
    }
}

impl fmt::Display for AuthorityError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self.kind {
            AuthorityErrorKind::Configuration => "The authority key configuration is invalid.",
            AuthorityErrorKind::Invalid => "The signed authority is invalid.",
            AuthorityErrorKind::Signature => "The authority signature is invalid.",
            AuthorityErrorKind::UntrustedKey => "The authority key is not trusted.",
            AuthorityErrorKind::Expired => "The authority has expired.",
            AuthorityErrorKind::Binding => "The authority does not apply to this operation.",
            AuthorityErrorKind::Budget => "The budget authority is invalid.",
            AuthorityErrorKind::Renewal => "The authority renewal does not match held authority.",
            AuthorityErrorKind::EmptyToolIntersection => {
                "The launcher and agent have no tools in common."
            }
        })
    }
}

impl Error for AuthorityError {}

#[cfg(test)]
mod tests {
    use super::is_within_cap;

    #[test]
    fn malformed_decimal_comparison_fails_closed() {
        assert!(!is_within_cap("1e1", "10"));
        assert!(!is_within_cap("10", "1e1"));
    }
}

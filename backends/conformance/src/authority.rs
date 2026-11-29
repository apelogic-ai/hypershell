use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_governor_core::authority::{
    AuthorityError, AuthorityKeySet, AuthorityVerifier, BackendClock, HeldAuthority,
    canonicalize_json,
};
use serde_json::{Map, Value, json};
use std::{error::Error, fmt};

const BACKEND_ID: &str = "backend-1";
const OTHER_BACKEND_ID: &str = "backend-2";
const FIXTURE_KEY_ID: &str = "authority-key-1";
const TEST_KEY_ID: &str = "conformance-key";
const NOW_SECONDS: i128 = 1_794_268_800;
const NANOS_PER_SECOND: i128 = 1_000_000_000;
const PUBLIC_JWK: &str = include_str!("../../../contract/tests/fixtures/authority-public.jwk.json");
const FLOW_GRANT_VALID: &str =
    include_str!("../../../contract/governor/v0/examples/flow-grant.valid.json");
const BUDGET_LEASE_VALID: &str =
    include_str!("../../../contract/governor/v0/examples/budget-lease.valid.json");
const APPROVAL_RECORD_VALID: &str =
    include_str!("../../../contract/governor/v0/examples/approval-record.valid.json");

pub struct AuthorityScenario {
    state: Result<AuthorityState, SetupError>,
}

impl AuthorityScenario {
    #[must_use]
    pub fn new() -> Self {
        Self {
            state: AuthorityState::new(true),
        }
    }

    #[must_use]
    pub fn without_keys() -> Self {
        Self {
            state: AuthorityState::new(false),
        }
    }

    pub fn with_key_set(source: &str, backend_id: &str) -> Result<Self, ScenarioError> {
        let state = AuthorityState::with_key_set(source, backend_id).map_err(|error| {
            ScenarioError::Setup {
                message: error.message,
            }
        })?;
        Ok(Self { state: Ok(state) })
    }

    pub fn verify_flow_grant(&self, source: &str) -> Result<HeldAuthority, ScenarioError> {
        let resource = serde_json::from_str::<Value>(source).map_err(ScenarioError::setup)?;
        Ok(self.state()?.verifier.verify_flow_grant(&resource)?)
    }

    pub fn verify_budget_lease(&self, source: &str) -> Result<HeldAuthority, ScenarioError> {
        let resource = serde_json::from_str::<Value>(source).map_err(ScenarioError::setup)?;
        Ok(self.state()?.verifier.verify_budget_lease(&resource)?)
    }

    pub fn verify_approval_record(
        &self,
        source: &str,
        run_id: &str,
        subject: &str,
    ) -> Result<HeldAuthority, ScenarioError> {
        let resource = serde_json::from_str::<Value>(source).map_err(ScenarioError::setup)?;
        Ok(self
            .state()?
            .verifier
            .verify_approval_record(&resource, run_id, subject)?)
    }

    pub fn verify_flow_grant_for_another_backend(
        &self,
        source: &str,
    ) -> Result<HeldAuthority, ScenarioError> {
        let resource = self.resigned_for_another_backend(source)?;
        Ok(self.state()?.verifier.verify_flow_grant(&resource)?)
    }

    pub fn verify_budget_lease_for_another_backend(
        &self,
        source: &str,
    ) -> Result<HeldAuthority, ScenarioError> {
        let resource = self.resigned_for_another_backend(source)?;
        Ok(self.state()?.verifier.verify_budget_lease(&resource)?)
    }

    pub fn verify_approval_record_for_another_backend(
        &self,
        source: &str,
        run_id: &str,
        subject: &str,
    ) -> Result<HeldAuthority, ScenarioError> {
        let resource = self.resigned_for_another_backend(source)?;
        Ok(self
            .state()?
            .verifier
            .verify_approval_record(&resource, run_id, subject)?)
    }

    pub fn verify_budget_values(
        &self,
        amount: &str,
        amount_currency: &str,
        cap: &str,
        cap_currency: &str,
    ) -> Result<HeldAuthority, ScenarioError> {
        let mut resource =
            serde_json::from_str::<Value>(BUDGET_LEASE_VALID).map_err(ScenarioError::setup)?;
        set_string(&mut resource, "/spec/signed/amount/amount", amount)?;
        set_string(
            &mut resource,
            "/spec/signed/amount/currency",
            amount_currency,
        )?;
        set_string(&mut resource, "/spec/signed/cap/amount", cap)?;
        set_string(&mut resource, "/spec/signed/cap/currency", cap_currency)?;
        self.state()?.sign_resource(&mut resource)?;
        Ok(self.state()?.verifier.verify_budget_lease(&resource)?)
    }

    pub fn verify_flow_grant_with_empty_optional_field(
        &self,
        tampered: bool,
    ) -> Result<HeldAuthority, ScenarioError> {
        let mut resource = self.signed_resource_with_empty_optional_field(
            FLOW_GRANT_VALID,
            "/spec/signed/backendRef",
        )?;
        if tampered {
            set_string(
                &mut resource,
                "/spec/signed/workflowDigest",
                "sha256:tampered",
            )?;
        }
        Ok(self.state()?.verifier.verify_flow_grant(&resource)?)
    }

    pub fn verify_budget_lease_with_empty_optional_field(
        &self,
        tampered: bool,
    ) -> Result<HeldAuthority, ScenarioError> {
        let mut resource = self.signed_resource_with_empty_optional_field(
            BUDGET_LEASE_VALID,
            "/spec/signed/backendRef",
        )?;
        if tampered {
            set_string(&mut resource, "/spec/signed/leaseId", "lease-tampered")?;
        }
        Ok(self.state()?.verifier.verify_budget_lease(&resource)?)
    }

    pub fn verify_approval_record_with_empty_optional_field(
        &self,
        tampered: bool,
        run_id: &str,
        subject: &str,
    ) -> Result<HeldAuthority, ScenarioError> {
        let mut resource = self.signed_resource_with_empty_optional_field(
            APPROVAL_RECORD_VALID,
            "/spec/signed/runRef",
        )?;
        if tampered {
            set_string(&mut resource, "/spec/signed/subjectRef", "step-tampered")?;
        }
        Ok(self
            .state()?
            .verifier
            .verify_approval_record(&resource, run_id, subject)?)
    }

    pub fn canonicalize(value: &Value) -> Result<String, ScenarioError> {
        Ok(canonicalize_json(value)?)
    }

    #[must_use]
    pub const fn now(&self) -> i128 {
        NOW_SECONDS
    }

    pub fn apply_valid_renewal(
        &self,
        held: &mut HeldAuthority,
        seconds: u64,
    ) -> Result<(), ScenarioError> {
        let response = self.renewal(held, seconds, BACKEND_ID, held.digest())?;
        self.apply_response(held, &response)
    }

    pub fn apply_mismatched_renewal(
        &self,
        held: &mut HeldAuthority,
        seconds: u64,
    ) -> Result<(), ScenarioError> {
        let response = self.renewal(held, seconds, BACKEND_ID, "sha256:mismatch")?;
        self.apply_response(held, &response)
    }

    pub fn apply_renewal_for_another_backend(
        &self,
        held: &mut HeldAuthority,
        seconds: u64,
    ) -> Result<(), ScenarioError> {
        let response = self.renewal(held, seconds, OTHER_BACKEND_ID, held.digest())?;
        self.apply_response(held, &response)
    }

    pub fn apply_renewal_with_bad_signature(
        &self,
        held: &mut HeldAuthority,
        seconds: u64,
    ) -> Result<(), ScenarioError> {
        let mut response = self.renewal(held, seconds, BACKEND_ID, held.digest())?;
        set_string(&mut response, "/freshness/signature", "invalid")?;
        self.apply_response(held, &response)
    }

    pub fn apply_renewal_with_explicit_empty_flow_grants(
        &self,
        held: &mut HeldAuthority,
        seconds: u64,
        tampered: bool,
    ) -> Result<(), ScenarioError> {
        let mut response = self.renewal_with_flow_grants(
            held,
            seconds,
            BACKEND_ID,
            held.digest(),
            Some(Vec::new()),
        )?;
        if tampered {
            set_string(&mut response, "/freshness/backendId", OTHER_BACKEND_ID)?;
        }
        self.apply_response(held, &response)
    }

    pub fn apply_renewal_response(
        &self,
        source: &str,
        held: &mut [HeldAuthority],
    ) -> Result<(), ScenarioError> {
        let response = serde_json::from_str::<Value>(source).map_err(ScenarioError::setup)?;
        Ok(self.state()?.verifier.apply_renewal(&response, held)?)
    }

    fn state(&self) -> Result<&AuthorityState, ScenarioError> {
        self.state.as_ref().map_err(|error| ScenarioError::Setup {
            message: error.message,
        })
    }

    fn resigned_for_another_backend(&self, source: &str) -> Result<Value, ScenarioError> {
        let mut resource = serde_json::from_str::<Value>(source).map_err(ScenarioError::setup)?;
        set_string(
            &mut resource,
            "/spec/signed/backendRef/id",
            OTHER_BACKEND_ID,
        )?;
        self.state()?.sign_resource(&mut resource)?;
        Ok(resource)
    }

    fn signed_resource_with_empty_optional_field(
        &self,
        source: &str,
        reference_pointer: &str,
    ) -> Result<Value, ScenarioError> {
        let mut resource = serde_json::from_str::<Value>(source).map_err(ScenarioError::setup)?;
        insert_string(&mut resource, reference_pointer, "resourceVersion", "")?;
        self.state()?.sign_resource(&mut resource)?;
        Ok(resource)
    }

    fn renewal(
        &self,
        held: &HeldAuthority,
        seconds: u64,
        backend_id: &str,
        digest: &str,
    ) -> Result<Value, ScenarioError> {
        self.renewal_with_flow_grants(held, seconds, backend_id, digest, None)
    }

    fn renewal_with_flow_grants(
        &self,
        held: &HeldAuthority,
        seconds: u64,
        backend_id: &str,
        digest: &str,
        flow_grants: Option<Vec<Value>>,
    ) -> Result<Value, ScenarioError> {
        let mut freshness = json!({
            "backendId": backend_id,
            "budgetLease": {
                "id": held.id(),
                "digest": digest,
            },
            "keyId": TEST_KEY_ID,
            "validForSeconds": seconds,
        });
        if let Some(flow_grants) = flow_grants {
            freshness
                .as_object_mut()
                .ok_or_else(ScenarioError::invalid_fixture)?
                .insert("flowGrants".to_owned(), Value::Array(flow_grants));
        }
        let canonical = canonicalize_json(&freshness)?;
        let signature = self.state()?.signer.sign(canonical.as_bytes());
        freshness
            .as_object_mut()
            .ok_or_else(ScenarioError::invalid_fixture)?
            .insert(
                "signature".to_owned(),
                Value::String(URL_SAFE_NO_PAD.encode(signature.as_ref())),
            );
        Ok(json!({ "freshness": freshness }))
    }

    fn apply_response(
        &self,
        held: &mut HeldAuthority,
        response: &Value,
    ) -> Result<(), ScenarioError> {
        Ok(self
            .state()?
            .verifier
            .apply_renewal(response, std::slice::from_mut(held))?)
    }
}

impl Default for AuthorityScenario {
    fn default() -> Self {
        Self::new()
    }
}

struct AuthorityState {
    verifier: AuthorityVerifier<FixedClock>,
    signer: Ed25519KeyPair,
}

impl AuthorityState {
    fn new(trust_fixture_key: bool) -> Result<Self, SetupError> {
        let signer = Ed25519KeyPair::generate().map_err(|_| SetupError::new())?;
        let mut configured = Map::new();
        if trust_fixture_key {
            configured.insert(
                FIXTURE_KEY_ID.to_owned(),
                serde_json::from_str(PUBLIC_JWK).map_err(|_| SetupError::new())?,
            );
        }
        configured.insert(
            TEST_KEY_ID.to_owned(),
            json!({
                "kty": "OKP",
                "crv": "Ed25519",
                "x": URL_SAFE_NO_PAD.encode(signer.public_key().as_ref()),
            }),
        );
        let keys = AuthorityKeySet::from_json(&Value::Object(configured).to_string())
            .map_err(|_| SetupError::new())?;
        let verifier = AuthorityVerifier::new(keys, FixedClock, BACKEND_ID.to_owned())
            .map_err(|_| SetupError::new())?;
        Ok(Self { verifier, signer })
    }

    fn with_key_set(source: &str, backend_id: &str) -> Result<Self, SetupError> {
        let signer = Ed25519KeyPair::generate().map_err(|_| SetupError::new())?;
        let keys = AuthorityKeySet::from_json(source).map_err(|_| SetupError::new())?;
        let verifier = AuthorityVerifier::new(keys, FixedClock, backend_id.to_owned())
            .map_err(|_| SetupError::new())?;
        Ok(Self { verifier, signer })
    }

    fn sign_resource(&self, resource: &mut Value) -> Result<(), ScenarioError> {
        let signed = resource
            .pointer("/spec/signed")
            .ok_or_else(ScenarioError::invalid_fixture)?;
        let canonical = canonicalize_json(signed)?;
        let signature = URL_SAFE_NO_PAD.encode(self.signer.sign(canonical.as_bytes()).as_ref());
        let signature_object = resource
            .pointer_mut("/spec/signature")
            .and_then(Value::as_object_mut)
            .ok_or_else(ScenarioError::invalid_fixture)?;
        signature_object.insert("algorithm".to_owned(), Value::String("Ed25519".to_owned()));
        signature_object.insert("keyId".to_owned(), Value::String(TEST_KEY_ID.to_owned()));
        signature_object.insert("value".to_owned(), Value::String(signature));
        Ok(())
    }
}

#[derive(Clone, Copy)]
struct FixedClock;

impl BackendClock for FixedClock {
    fn unix_nanoseconds(&self) -> i128 {
        NOW_SECONDS * NANOS_PER_SECOND
    }
}

fn set_string(resource: &mut Value, pointer: &str, value: &str) -> Result<(), ScenarioError> {
    let target = resource
        .pointer_mut(pointer)
        .ok_or_else(ScenarioError::invalid_fixture)?;
    *target = Value::String(value.to_owned());
    Ok(())
}

fn insert_string(
    resource: &mut Value,
    pointer: &str,
    key: &str,
    value: &str,
) -> Result<(), ScenarioError> {
    resource
        .pointer_mut(pointer)
        .and_then(Value::as_object_mut)
        .ok_or_else(ScenarioError::invalid_fixture)?
        .insert(key.to_owned(), Value::String(value.to_owned()));
    Ok(())
}

#[derive(Clone, Copy, Debug)]
struct SetupError {
    message: &'static str,
}

impl SetupError {
    const fn new() -> Self {
        Self {
            message: "The conformance authority fixture could not be prepared.",
        }
    }
}

#[derive(Debug)]
pub enum ScenarioError {
    Authority(AuthorityError),
    Setup { message: &'static str },
}

impl ScenarioError {
    fn setup(_error: serde_json::Error) -> Self {
        Self::Setup {
            message: "The conformance authority fixture is invalid.",
        }
    }

    const fn invalid_fixture() -> Self {
        Self::Setup {
            message: "The conformance authority fixture is incomplete.",
        }
    }

    #[must_use]
    pub fn is_signature(&self) -> bool {
        matches!(self, Self::Authority(error) if error.is_signature())
    }

    #[must_use]
    pub fn is_untrusted_key(&self) -> bool {
        matches!(self, Self::Authority(error) if error.is_untrusted_key())
    }

    #[must_use]
    pub fn is_expired(&self) -> bool {
        matches!(self, Self::Authority(error) if error.is_expired())
    }

    #[must_use]
    pub fn is_binding(&self) -> bool {
        matches!(self, Self::Authority(error) if error.is_binding())
    }

    #[must_use]
    pub fn is_budget(&self) -> bool {
        matches!(self, Self::Authority(error) if error.is_budget())
    }

    #[must_use]
    pub fn is_renewal(&self) -> bool {
        matches!(self, Self::Authority(error) if error.is_renewal())
    }
}

impl From<AuthorityError> for ScenarioError {
    fn from(error: AuthorityError) -> Self {
        Self::Authority(error)
    }
}

impl fmt::Display for ScenarioError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Authority(error) => error.fmt(formatter),
            Self::Setup { message } => formatter.write_str(message),
        }
    }
}

impl Error for ScenarioError {}

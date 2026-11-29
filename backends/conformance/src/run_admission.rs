use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_governor_core::{
    authority::{
        AdmittedRunAuthority, AuthorityError, AuthorityKeySet, AuthorityVerifier, BackendClock,
        canonicalize_json,
    },
    generated::Money,
};
use serde_json::{Value, json};
use std::{error::Error, fmt};

const BACKEND_ID: &str = "backend-1";
const KEY_ID: &str = "run-admission-key";
const VALID_NOW_SECONDS: i128 = 1_794_268_800;
const GRANT_EXPIRY_SECONDS: i128 = 1_796_083_200;
const NANOS_PER_SECOND: i128 = 1_000_000_000;

pub struct RunAdmissionScenario {
    signer: Ed25519KeyPair,
    keys: AuthorityKeySet,
}

impl RunAdmissionScenario {
    pub fn new() -> Result<Self, RunAdmissionSetupError> {
        let signer = Ed25519KeyPair::generate().map_err(|_| RunAdmissionSetupError)?;
        let keys = AuthorityKeySet::from_json(
            &json!({
                (KEY_ID): {
                    "kty": "OKP",
                    "crv": "Ed25519",
                    "x": URL_SAFE_NO_PAD.encode(signer.public_key().as_ref()),
                }
            })
            .to_string(),
        )
        .map_err(|_| RunAdmissionSetupError)?;
        Ok(Self { signer, keys })
    }

    pub fn admit(
        &self,
        requested_amount: &str,
        requested_currency: &str,
    ) -> Result<AdmittedRunAuthority, AuthorityError> {
        self.admit_with_authority_currencies(requested_amount, requested_currency, "USD", "USD")
    }

    pub fn admit_with_limits(
        &self,
        requested_amount: &str,
        grant_cap: &str,
        lease_amount: &str,
    ) -> Result<AdmittedRunAuthority, AuthorityError> {
        let (grant, lease) = self.authority_with_limits(grant_cap, lease_amount, "USD", "USD")?;
        self.verifier(VALID_NOW_SECONDS)?.admit_run(
            &grant,
            Some(&lease),
            &money(requested_amount, "USD"),
        )
    }

    pub fn admit_at_grant_expiry(
        &self,
        requested_amount: &str,
        requested_currency: &str,
    ) -> Result<AdmittedRunAuthority, AuthorityError> {
        let (grant, lease) = self.authority("USD", "USD")?;
        self.verifier(GRANT_EXPIRY_SECONDS)?.admit_run(
            &grant,
            Some(&lease),
            &money(requested_amount, requested_currency),
        )
    }

    pub fn admit_without_lease(
        &self,
        requested_amount: &str,
        requested_currency: &str,
    ) -> Result<AdmittedRunAuthority, AuthorityError> {
        let (grant, _) = self.authority("USD", "USD")?;
        self.verifier(VALID_NOW_SECONDS)?.admit_run(
            &grant,
            None,
            &money(requested_amount, requested_currency),
        )
    }

    pub fn admit_with_authority_currencies(
        &self,
        requested_amount: &str,
        requested_currency: &str,
        grant_currency: &str,
        lease_currency: &str,
    ) -> Result<AdmittedRunAuthority, AuthorityError> {
        let (grant, lease) = self.authority(grant_currency, lease_currency)?;
        self.verifier(VALID_NOW_SECONDS)?.admit_run(
            &grant,
            Some(&lease),
            &money(requested_amount, requested_currency),
        )
    }

    fn authority(
        &self,
        grant_currency: &str,
        lease_currency: &str,
    ) -> Result<(Value, Value), AuthorityError> {
        self.authority_with_limits("10.00", "8.00", grant_currency, lease_currency)
    }

    fn authority_with_limits(
        &self,
        grant_cap: &str,
        lease_amount: &str,
        grant_currency: &str,
        lease_currency: &str,
    ) -> Result<(Value, Value), AuthorityError> {
        let grant = self.sign_resource(
            "FlowGrant",
            "flow-grant-1",
            json!({
                "grantId": "flow-grant-1",
                "backendRef": { "id": BACKEND_ID },
                "workflowDigest": "sha256:workflow",
                "principal": { "roleRef": "role-1" },
                "toolsByStep": {},
                "loopBounds": {},
                "spendCap": { "amount": grant_cap, "currency": grant_currency },
                "policySequence": 1,
                "notAfter": "2026-12-01T00:00:00Z",
            }),
        )?;
        let lease = self.sign_resource(
            "BudgetLease",
            "budget-lease-1",
            json!({
                "leaseId": "budget-lease-1",
                "backendRef": { "id": BACKEND_ID },
                "amount": { "amount": lease_amount, "currency": lease_currency },
                "cap": { "amount": "10.00", "currency": lease_currency },
                "notAfter": "2026-12-01T00:00:00Z",
            }),
        )?;
        Ok((grant, lease))
    }

    fn verifier(&self, seconds: i128) -> Result<AuthorityVerifier<FixedClock>, AuthorityError> {
        AuthorityVerifier::new(
            self.keys.clone(),
            FixedClock { seconds },
            BACKEND_ID.to_owned(),
        )
    }

    fn sign_resource(&self, kind: &str, id: &str, signed: Value) -> Result<Value, AuthorityError> {
        let canonical = canonicalize_json(&signed)?;
        let signature = URL_SAFE_NO_PAD.encode(self.signer.sign(canonical.as_bytes()).as_ref());
        Ok(json!({
            "apiVersion": "v0",
            "kind": kind,
            "metadata": {
                "id": id,
                "generation": 1,
                "resourceVersion": "version-1",
            },
            "spec": {
                "signed": signed,
                "signature": {
                    "algorithm": "Ed25519",
                    "keyId": KEY_ID,
                    "value": signature,
                },
            },
            "status": {
                "observedGeneration": 0,
                "conditions": [],
            },
        }))
    }
}

fn money(amount: &str, currency: &str) -> Money {
    Money {
        amount: amount.to_owned(),
        currency: currency.to_owned(),
    }
}

#[derive(Clone, Copy)]
struct FixedClock {
    seconds: i128,
}

impl BackendClock for FixedClock {
    fn unix_nanoseconds(&self) -> i128 {
        self.seconds * NANOS_PER_SECOND
    }
}

#[derive(Debug)]
pub struct RunAdmissionSetupError;

impl fmt::Display for RunAdmissionSetupError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The run admission fixture could not be prepared.")
    }
}

impl Error for RunAdmissionSetupError {}

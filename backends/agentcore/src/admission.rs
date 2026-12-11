use crate::interceptor::HeldRunAuthority;
use crate::run_status::RunState;
use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_governor_core::authority::{
    AdmittedRuntimeAuthority, AuthorityError, AuthorityVerifier, BackendClock,
    normalize_iam_principal,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{collections::HashMap, error::Error, fmt, future::Future};

const NANOS_PER_SECOND: i128 = 1_000_000_000;
const TOKEN_EXPIRY_TAIL_SECONDS: u64 = 60;
const P256_ORDER: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84, 0xf3, 0xb9, 0xca, 0xc2, 0xfc, 0x63, 0x25, 0x51,
];
const P256_HALF_ORDER: [u8; 32] = [
    0x7f, 0xff, 0xff, 0xff, 0x80, 0x00, 0x00, 0x00, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xde, 0x73, 0x7d, 0x56, 0xd3, 0x8b, 0xcf, 0x42, 0x79, 0xdc, 0xe5, 0x61, 0x7e, 0x31, 0x92, 0xa8,
];

pub trait RunTokenSigner: Clone + Send + Sync {
    fn key_id(&self) -> &str;

    fn sign(&self, message: &[u8]) -> impl Future<Output = Result<Vec<u8>, AdmissionError>> + Send;
}

pub trait HeldAuthorityWriter: Clone + Send + Sync {
    fn hold_authority(
        &self,
        run_id: &str,
        authority: HeldRunAuthority,
        expires_at: i64,
    ) -> impl Future<Output = Result<(), AdmissionError>> + Send;

    fn delete_authority(
        &self,
        run_id: &str,
        caller_principal: &str,
    ) -> impl Future<Output = Result<(), AdmissionError>> + Send;
}

pub trait RuntimeSessionStopper: Send + Sync {
    fn stop_session(
        &self,
        runtime_arn: &str,
        runtime_session_id: &str,
        qualifier: Option<&str>,
    ) -> impl Future<Output = Result<(), AdmissionError>> + Send;
}

pub struct RunAdmitter<C, S, W> {
    verifier: AuthorityVerifier<C>,
    clock: C,
    signer: S,
    store: W,
    issuer: String,
    audiences: Vec<String>,
    token_ttl_seconds: u64,
    longest_call_seconds: u64,
}

impl<C, S, W> RunAdmitter<C, S, W>
where
    C: BackendClock + Clone,
    S: RunTokenSigner,
    W: HeldAuthorityWriter,
{
    #[must_use]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        verifier: AuthorityVerifier<C>,
        clock: C,
        signer: S,
        store: W,
        issuer: impl Into<String>,
        audiences: impl IntoIterator<Item = impl Into<String>>,
        token_ttl_seconds: u64,
        longest_call_seconds: u64,
    ) -> Self {
        Self {
            verifier,
            clock,
            signer,
            store,
            issuer: issuer.into(),
            audiences: audiences.into_iter().map(Into::into).collect(),
            token_ttl_seconds,
            longest_call_seconds,
        }
    }

    pub async fn admit(
        &self,
        run_id: &str,
        flow_grants: &[Value],
        runtime_arn: &str,
        caller_principal: &str,
    ) -> Result<AdmittedRuntimeRun, AdmissionError> {
        let required_lifetime = self.required_lifetime(run_id)?;
        let authority = self
            .verifier
            .admit_runtime_run(flow_grants, runtime_arn, caller_principal)
            .map_err(AdmissionError::authority)?;
        self.issue(
            run_id,
            runtime_arn,
            caller_principal,
            authority,
            required_lifetime,
        )
        .await
    }

    pub async fn admit_launcher(
        &self,
        run_id: &str,
        flow_grants: &[Value],
        launcher_arn: &str,
        caller_principal: &str,
        agent_id: &str,
        harness_id: &str,
    ) -> Result<AdmittedRuntimeRun, AdmissionError> {
        let required_lifetime = self.required_lifetime(run_id)?;
        let authority = self
            .verifier
            .admit_launcher_run(
                flow_grants,
                launcher_arn,
                caller_principal,
                agent_id,
                harness_id,
            )
            .map_err(AdmissionError::authority)?;
        self.issue(
            run_id,
            launcher_arn,
            caller_principal,
            authority,
            required_lifetime,
        )
        .await
    }

    fn required_lifetime(&self, run_id: &str) -> Result<u64, AdmissionError> {
        let required_lifetime = self
            .longest_call_seconds
            .checked_add(TOKEN_EXPIRY_TAIL_SECONDS)
            .ok_or_else(AdmissionError::configuration)?;
        if run_id.is_empty()
            || self.issuer.is_empty()
            || self.audiences.is_empty()
            || self.audiences.iter().any(String::is_empty)
            || self.token_ttl_seconds <= required_lifetime
        {
            return Err(AdmissionError::configuration());
        }
        Ok(required_lifetime)
    }

    async fn issue(
        &self,
        run_id: &str,
        runtime_arn: &str,
        caller_principal: &str,
        authority: AdmittedRuntimeAuthority,
        required_lifetime: u64,
    ) -> Result<AdmittedRuntimeRun, AdmissionError> {
        let issued_at = self.clock.unix_nanoseconds().div_euclid(NANOS_PER_SECOND);
        let token_expiry = issued_at
            .checked_add(i128::from(self.token_ttl_seconds))
            .ok_or_else(AdmissionError::configuration)?;
        let expires_at = token_expiry.min(authority.not_after());
        if expires_at
            .checked_sub(issued_at)
            .is_none_or(|lifetime| lifetime <= i128::from(required_lifetime))
        {
            return Err(AdmissionError::configuration());
        }
        let claims = RunTokenClaims::new_with_subject(
            run_id,
            runtime_arn,
            authority.grant_digest(),
            authority.agent_id(),
            authority.harness_id(),
            &self.issuer,
            self.audiences.clone(),
            i64::try_from(issued_at).map_err(|_| AdmissionError::configuration())?,
            i64::try_from(expires_at).map_err(|_| AdmissionError::configuration())?,
        );
        let token = mint_token(&self.signer, &claims).await?;
        self.store
            .hold_authority(
                run_id,
                HeldRunAuthority {
                    grant_digest: authority.grant_digest().to_owned(),
                    runtime_arn: runtime_arn.to_owned(),
                    caller_principal: normalize_iam_principal(caller_principal)
                        .ok_or_else(AdmissionError::authority_refused)?,
                    agent_id: authority.agent_id().map(str::to_owned),
                    harness_id: authority.harness_id().map(str::to_owned),
                    state: RunState::Admitted,
                    created_at: i64::try_from(issued_at)
                        .map_err(|_| AdmissionError::configuration())?,
                    updated_at: i64::try_from(issued_at)
                        .map_err(|_| AdmissionError::configuration())?,
                    expires_at: claims.exp,
                    allowed_tools: authority.allowed_tools().to_vec(),
                },
                claims.exp,
            )
            .await?;
        Ok(AdmittedRuntimeRun {
            token,
            grant_digest: authority.grant_digest().to_owned(),
        })
    }

    pub async fn continue_run(
        &self,
        run_id: &str,
        held: &HeldRunAuthority,
        caller_principal: &str,
    ) -> Result<AdmittedRuntimeRun, AdmissionError> {
        let caller_principal = normalize_iam_principal(caller_principal)
            .ok_or_else(AdmissionError::authority_refused)?;
        let issued_at = self.clock.unix_nanoseconds().div_euclid(NANOS_PER_SECOND);
        let required_lifetime = self
            .longest_call_seconds
            .checked_add(TOKEN_EXPIRY_TAIL_SECONDS)
            .ok_or_else(AdmissionError::configuration)?;
        if run_id.is_empty()
            || held.runtime_arn.is_empty()
            || held.grant_digest.is_empty()
            || held.caller_principal != caller_principal
            || i128::from(held.expires_at)
                .checked_sub(issued_at)
                .is_none_or(|lifetime| lifetime <= i128::from(required_lifetime))
        {
            return Err(AdmissionError::authority_refused());
        }
        let claims = RunTokenClaims::new_with_subject(
            run_id,
            &held.runtime_arn,
            &held.grant_digest,
            held.agent_id.as_deref(),
            held.harness_id.as_deref(),
            &self.issuer,
            self.audiences.clone(),
            i64::try_from(issued_at).map_err(|_| AdmissionError::configuration())?,
            held.expires_at,
        );
        let token = mint_token(&self.signer, &claims).await?;
        Ok(AdmittedRuntimeRun {
            token,
            grant_digest: held.grant_digest.clone(),
        })
    }
}

pub async fn cancel_run<W, T>(
    store: &W,
    stopper: &T,
    run_id: &str,
    runtime_arn: &str,
    runtime_session_id: Option<&str>,
    caller_principal: &str,
    runtime_endpoints: &HashMap<String, String>,
) -> Result<(), AdmissionError>
where
    W: HeldAuthorityWriter,
    T: RuntimeSessionStopper,
{
    let caller_principal =
        normalize_iam_principal(caller_principal).ok_or_else(AdmissionError::authority_refused)?;
    store.delete_authority(run_id, &caller_principal).await?;
    if let (Some(runtime_session_id), Some(qualifier)) = (
        runtime_session_id.filter(|value| !value.is_empty()),
        runtime_endpoints
            .get(runtime_arn)
            .filter(|qualifier| !qualifier.is_empty()),
    ) {
        let _ = stopper
            .stop_session(runtime_arn, runtime_session_id, Some(qualifier))
            .await;
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum UnverifiedRunTokenError {
    Empty,
    Malformed,
}

pub(crate) fn unverified_run_token_claims(
    token: &str,
) -> Result<Map<String, Value>, UnverifiedRunTokenError> {
    if token.is_empty() {
        return Err(UnverifiedRunTokenError::Empty);
    }
    let mut parts = token.split('.');
    let header = parts.next().ok_or(UnverifiedRunTokenError::Malformed)?;
    let payload = parts.next().ok_or(UnverifiedRunTokenError::Malformed)?;
    let signature = parts.next().ok_or(UnverifiedRunTokenError::Malformed)?;
    if header.is_empty() || payload.is_empty() || signature.is_empty() || parts.next().is_some() {
        return Err(UnverifiedRunTokenError::Malformed);
    }
    let payload = decode_segment(payload).map_err(|_| UnverifiedRunTokenError::Malformed)?;
    serde_json::from_slice(&payload).map_err(|_| UnverifiedRunTokenError::Malformed)
}

async fn mint_token<S>(signer: &S, claims: &RunTokenClaims) -> Result<String, AdmissionError>
where
    S: RunTokenSigner,
{
    let header = RunTokenHeader {
        alg: "ES256",
        typ: "JWT",
        kid: signer.key_id(),
    };
    let header = URL_SAFE_NO_PAD
        .encode(serde_json::to_vec(&header).map_err(|_| AdmissionError::configuration())?);
    let payload = URL_SAFE_NO_PAD
        .encode(serde_json::to_vec(claims).map_err(|_| AdmissionError::configuration())?);
    let signing_input = format!("{header}.{payload}");
    let der_signature = signer.sign(signing_input.as_bytes()).await?;
    let signature =
        der_ecdsa_signature_to_jose(&der_signature).ok_or_else(AdmissionError::signing)?;
    Ok(format!(
        "{signing_input}.{}",
        URL_SAFE_NO_PAD.encode(signature)
    ))
}

fn der_ecdsa_signature_to_jose(signature: &[u8]) -> Option<[u8; 64]> {
    let (sequence, remainder) = take_der_value(signature, 0x30)?;
    if !remainder.is_empty() {
        return None;
    }
    let (r, sequence) = take_der_integer(sequence)?;
    let (s, sequence) = take_der_integer(sequence)?;
    if !sequence.is_empty() {
        return None;
    }
    let mut fixed = [0_u8; 64];
    fixed[32 - r.len()..32].copy_from_slice(r);
    fixed[64 - s.len()..].copy_from_slice(s);
    if !valid_p256_scalar(&fixed[..32]) || !valid_p256_scalar(&fixed[32..]) {
        return None;
    }
    if fixed[32..] > P256_HALF_ORDER[..] {
        let normalized = subtract_scalar(&P256_ORDER, &fixed[32..])?;
        fixed[32..].copy_from_slice(&normalized);
    }
    Some(fixed)
}

fn valid_p256_scalar(value: &[u8]) -> bool {
    value.iter().any(|byte| *byte != 0) && value < &P256_ORDER[..]
}

fn subtract_scalar(left: &[u8; 32], right: &[u8]) -> Option<[u8; 32]> {
    let mut output = [0_u8; 32];
    let mut borrow = 0_i16;
    for index in (0..32).rev() {
        let difference = i16::from(left[index]) - i16::from(right[index]) - borrow;
        if difference < 0 {
            output[index] = u8::try_from(difference + 256).ok()?;
            borrow = 1;
        } else {
            output[index] = u8::try_from(difference).ok()?;
            borrow = 0;
        }
    }
    (borrow == 0).then_some(output)
}

fn take_der_integer(input: &[u8]) -> Option<(&[u8], &[u8])> {
    let (mut integer, remainder) = take_der_value(input, 0x02)?;
    if integer.is_empty() {
        return None;
    }
    if integer[0] == 0 {
        if integer.len() == 1 || integer[1] & 0x80 == 0 {
            return None;
        }
        integer = &integer[1..];
    } else if integer[0] & 0x80 != 0 {
        return None;
    }
    (integer.len() <= 32).then_some((integer, remainder))
}

fn take_der_value(input: &[u8], tag: u8) -> Option<(&[u8], &[u8])> {
    let (&actual_tag, input) = input.split_first()?;
    let (&length, input) = input.split_first()?;
    if actual_tag != tag || length & 0x80 != 0 {
        return None;
    }
    let length = usize::from(length);
    (input.len() >= length).then(|| input.split_at(length))
}

#[cfg(test)]
mod signature_tests {
    use super::{P256_HALF_ORDER, der_ecdsa_signature_to_jose};
    use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};

    fn hex(source: &str) -> Vec<u8> {
        source
            .as_bytes()
            .chunks_exact(2)
            .map(|pair| {
                let high = (pair[0] as char).to_digit(16).expect("hex digit");
                let low = (pair[1] as char).to_digit(16).expect("hex digit");
                u8::try_from((high << 4) | low).expect("hex byte")
            })
            .collect()
    }

    #[test]
    fn left_pads_short_der_coordinates() {
        let signature =
            der_ecdsa_signature_to_jose(&hex("3006020101020102")).expect("short DER signature");

        assert_eq!(&signature[..31], &[0; 31]);
        assert_eq!(signature[31], 1);
        assert_eq!(&signature[32..63], &[0; 31]);
        assert_eq!(signature[63], 2);
    }

    #[test]
    fn removes_required_der_sign_padding() {
        let mut der = vec![0x30, 0x26, 0x02, 0x21, 0x00, 0x80];
        der.extend([0; 31]);
        der.extend([0x02, 0x01, 0x01]);

        let signature = der_ecdsa_signature_to_jose(&der).expect("sign-padded DER signature");

        assert_eq!(signature[0], 0x80);
        assert_eq!(&signature[1..32], &[0; 31]);
        assert_eq!(&signature[32..63], &[0; 31]);
        assert_eq!(signature[63], 1);
    }

    #[test]
    fn normalizes_high_s_and_preserves_verification() {
        let public_key = hex(
            "3059301306072a8648ce3d020106082a8648ce3d03010703420004fb3fdb1bb8b3d468d66fd5424dc221487a459b9df69c8f94a678427e5134cb18726567d5f89d2cea507bcef9ddbd00e8063b2ec233f20303a3a1cb395a5d187f",
        );
        let message = hex("63616e6f6e6963616c204553323536207465737420766563746f72");
        let high_s_der = hex(
            "304502204352cb46a5a7c8539aa454a7e2cafe74a0892d79c234bcf86fc5eedd6235df850221008dc7593284d746497f926f7f936c467265af3e8203778556d7d5df27be088a6a",
        );
        let expected = hex(
            "4352cb46a5a7c8539aa454a7e2cafe74a0892d79c234bcf86fc5eedd6235df857238a6cc7b28b9b7806d90806c93b98d5737bc2ba3a0192e1be3eb9b3e5a9ae7",
        );

        let signature = der_ecdsa_signature_to_jose(&high_s_der).expect("high-S DER signature");

        assert_eq!(signature.as_slice(), expected);
        assert!(signature[32..] <= P256_HALF_ORDER[..]);
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, public_key)
            .verify(&message, &signature)
            .expect("normalized signature verifies");
    }
}

pub struct RunTokenVerifier<C> {
    key_id: String,
    public_key_der: Vec<u8>,
    expected_issuer: String,
    expected_audience: String,
    clock: C,
}

impl<C> RunTokenVerifier<C>
where
    C: BackendClock,
{
    pub fn new(
        key_id: impl Into<String>,
        public_key_der: impl Into<Vec<u8>>,
        expected_issuer: impl Into<String>,
        expected_audience: impl Into<String>,
        clock: C,
    ) -> Result<Self, AdmissionError> {
        let key_id = key_id.into();
        let public_key_der = public_key_der.into();
        let expected_issuer = expected_issuer.into();
        let expected_audience = expected_audience.into();
        if key_id.is_empty()
            || public_key_der.is_empty()
            || expected_issuer.is_empty()
            || expected_audience.is_empty()
        {
            return Err(AdmissionError::configuration());
        }
        Ok(Self {
            key_id,
            public_key_der,
            expected_issuer,
            expected_audience,
            clock,
        })
    }

    pub fn verify(&self, token: &str) -> Result<RunTokenClaims, AdmissionError> {
        let mut parts = token.split('.');
        let header_segment = parts.next().ok_or_else(AdmissionError::token)?;
        let payload_segment = parts.next().ok_or_else(AdmissionError::token)?;
        let signature_segment = parts.next().ok_or_else(AdmissionError::token)?;
        if parts.next().is_some() {
            return Err(AdmissionError::token());
        }
        let header: OwnedRunTokenHeader = serde_json::from_slice(&decode_segment(header_segment)?)
            .map_err(|_| AdmissionError::token())?;
        if header.alg != "ES256" || header.typ != "JWT" || header.kid != self.key_id {
            return Err(AdmissionError::token());
        }
        let claims: RunTokenClaims = serde_json::from_slice(&decode_segment(payload_segment)?)
            .map_err(|_| AdmissionError::token())?;
        let signature = decode_segment(signature_segment)?;
        if signature.len() != 64 {
            return Err(AdmissionError::token());
        }
        let signing_input = format!("{header_segment}.{payload_segment}");
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &self.public_key_der)
            .verify(signing_input.as_bytes(), &signature)
            .map_err(|_| AdmissionError::token())?;
        let now = self.clock.unix_nanoseconds().div_euclid(NANOS_PER_SECOND);
        if claims.run.is_empty()
            || claims.runtime.is_empty()
            || claims.authority.is_empty()
            || claims.iss != self.expected_issuer
            || !claims
                .aud
                .iter()
                .any(|audience| audience == &self.expected_audience)
            || i128::from(claims.iat) > now
            || i128::from(claims.exp) <= now
            || claims.exp <= claims.iat
            || !valid_optional_subject(&claims.agent, &claims.harness)
        {
            return Err(AdmissionError::token());
        }
        Ok(claims)
    }
}

fn decode_segment(segment: &str) -> Result<Vec<u8>, AdmissionError> {
    let decoded = URL_SAFE_NO_PAD
        .decode(segment)
        .map_err(|_| AdmissionError::token())?;
    if URL_SAFE_NO_PAD.encode(&decoded) != segment {
        return Err(AdmissionError::token());
    }
    Ok(decoded)
}

fn valid_optional_subject(agent: &Option<String>, harness: &Option<String>) -> bool {
    match (agent.as_deref(), harness.as_deref()) {
        (None, None) => true,
        (Some(agent), Some(harness)) => !agent.is_empty() && !harness.is_empty(),
        _ => false,
    }
}

#[derive(Serialize)]
struct RunTokenHeader<'a> {
    alg: &'static str,
    typ: &'static str,
    kid: &'a str,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OwnedRunTokenHeader {
    alg: String,
    typ: String,
    kid: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RunTokenClaims {
    run: String,
    runtime: String,
    authority: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    harness: Option<String>,
    iss: String,
    aud: Vec<String>,
    iat: i64,
    exp: i64,
}

impl RunTokenClaims {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn new_with_subject(
        run: impl Into<String>,
        runtime: impl Into<String>,
        authority: impl Into<String>,
        agent: Option<&str>,
        harness: Option<&str>,
        issuer: impl Into<String>,
        audiences: impl IntoIterator<Item = impl Into<String>>,
        issued_at: i64,
        expires_at: i64,
    ) -> Self {
        Self {
            run: run.into(),
            runtime: runtime.into(),
            authority: authority.into(),
            agent: agent.map(str::to_owned),
            harness: harness.map(str::to_owned),
            iss: issuer.into(),
            aud: audiences.into_iter().map(Into::into).collect(),
            iat: issued_at,
            exp: expires_at,
        }
    }

    #[must_use]
    pub fn run_id(&self) -> &str {
        &self.run
    }

    #[must_use]
    pub fn runtime_arn(&self) -> &str {
        &self.runtime
    }

    #[must_use]
    pub fn grant_digest(&self) -> &str {
        &self.authority
    }

    #[must_use]
    pub fn agent_id(&self) -> Option<&str> {
        self.agent.as_deref()
    }

    #[must_use]
    pub fn harness_id(&self) -> Option<&str> {
        self.harness.as_deref()
    }

    #[must_use]
    pub fn issuer(&self) -> &str {
        &self.iss
    }

    #[must_use]
    pub fn audiences(&self) -> &[String] {
        &self.aud
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdmittedRuntimeRun {
    token: String,
    grant_digest: String,
}

impl AdmittedRuntimeRun {
    #[must_use]
    pub fn token(&self) -> &str {
        &self.token
    }

    #[must_use]
    pub fn grant_digest(&self) -> &str {
        &self.grant_digest
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum AdmissionErrorKind {
    Authority,
    EmptyToolIntersection,
    Configuration,
    Signing,
    Storage,
    Token,
    Runtime,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AdmissionError {
    kind: AdmissionErrorKind,
}

impl AdmissionError {
    const fn new(kind: AdmissionErrorKind) -> Self {
        Self { kind }
    }

    fn authority(error: AuthorityError) -> Self {
        if error.is_empty_tool_intersection() {
            Self::new(AdmissionErrorKind::EmptyToolIntersection)
        } else {
            Self::new(AdmissionErrorKind::Authority)
        }
    }

    const fn authority_refused() -> Self {
        Self::new(AdmissionErrorKind::Authority)
    }

    pub const fn configuration() -> Self {
        Self::new(AdmissionErrorKind::Configuration)
    }

    pub const fn signing() -> Self {
        Self::new(AdmissionErrorKind::Signing)
    }

    pub const fn storage() -> Self {
        Self::new(AdmissionErrorKind::Storage)
    }

    const fn token() -> Self {
        Self::new(AdmissionErrorKind::Token)
    }

    pub const fn runtime() -> Self {
        Self::new(AdmissionErrorKind::Runtime)
    }

    #[must_use]
    pub const fn is_authority_refusal(&self) -> bool {
        matches!(
            self.kind,
            AdmissionErrorKind::Authority | AdmissionErrorKind::EmptyToolIntersection
        )
    }

    #[must_use]
    pub const fn is_empty_tool_intersection(&self) -> bool {
        matches!(self.kind, AdmissionErrorKind::EmptyToolIntersection)
    }
}

impl fmt::Display for AdmissionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self.kind {
            AdmissionErrorKind::Authority => "No signed authority admits this run.",
            AdmissionErrorKind::EmptyToolIntersection => {
                "The launcher and agent have no tools in common."
            }
            AdmissionErrorKind::Configuration => "The run admission configuration is invalid.",
            AdmissionErrorKind::Signing => "The run token could not be signed.",
            AdmissionErrorKind::Storage => "The held run authority could not be changed.",
            AdmissionErrorKind::Token => "The run token is invalid.",
            AdmissionErrorKind::Runtime => "The runtime session could not be stopped.",
        })
    }
}

impl Error for AdmissionError {}

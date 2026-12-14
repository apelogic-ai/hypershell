//! Opening a connection value that a person submitted for this backend.
//!
//! The value arrives as the contract's version 2 envelope. It is opened only when it is fresh on this backend's
//! own clock, within the contract's size limit, encrypted to a key this install holds in a suite it accepts, and
//! bound to exactly the connection it was delivered for. Nothing here logs, formats or returns a secret, a key
//! or a decrypted byte in an error.

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_governor_core::{SecretString, authority::canonicalize_json};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::{collections::BTreeMap, fmt, future::Future};
use zeroize::Zeroize;

use crate::aws::PublishedEncryptionKey;

const LIMITS: &str = include_str!("../../../contract/governor/v0/connection-value.json");
const SERVICE_MODE: &str = "service";
const DELEGATED_MODE: &str = "delegated";

/// The contract's limits for a connection value: one file, read by the control plane and by this backend.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValueLimits {
    pub max_plaintext_bytes: usize,
    pub freshness_seconds: u64,
    pub clock_tolerance_seconds: u64,
    suites: BTreeMap<String, SuiteParameters>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SuiteParameters {
    recipient_algorithms: Vec<String>,
    data_key_bytes: usize,
    nonce_bytes: usize,
    tag_bytes: usize,
}

impl ValueLimits {
    /// The limits in the contract this Governor was built with.
    ///
    /// # Panics
    /// Never in a released build: the file is part of the source and its shape is covered by tests.
    #[must_use]
    pub fn contract() -> Self {
        serde_json::from_str(LIMITS).expect("the contract's connection value limits")
    }
}

/// The connection a value was delivered for, as this backend knows it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectionSlot {
    pub connection_kind: String,
    pub name: String,
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject_ref: Option<String>,
    /// The non-secret values the connection's system needs, such as the site it reaches. Part of the binding.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub parameters: BTreeMap<String, String>,
    /// The scopes the admin chose for the connection's credential, in their order. Part of the binding when
    /// present, even when empty; absent on a connection made before admins chose scopes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scopes: Option<Vec<String>>,
}

/// The submitted envelope. Unknown members are refused: nothing but the envelope travels with it.
#[derive(Clone, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EncryptedValue {
    format: String,
    version: u64,
    suite: String,
    issued_at: u64,
    recipients: Vec<Recipient>,
    nonce: String,
    ciphertext: String,
}

#[derive(Clone, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Recipient {
    key_id: String,
    algorithm: String,
    encapsulation: String,
}

// An envelope is ciphertext, but nothing gains from printing it either.
impl fmt::Debug for EncryptedValue {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("EncryptedValue(<envelope>)")
    }
}

/// Why a value was not used, in words a person can act on. Every reason is fixed text: none carries any part of
/// the value, its key or what the key service said.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Refusal {
    Malformed,
    UnsupportedSuite,
    UnknownKey,
    WrongAuthorization,
    Expired,
    FromTheFuture,
    TooLarge,
    CannotOpen,
    WrongFields,
    NoTemplate,
    KeyUnusable,
    WrongParameters,
    WrongScopes,
    NotAllowed,
    CannotSetUp,
}

impl Refusal {
    #[must_use]
    pub const fn reason(self) -> &'static str {
        match self {
            Self::Malformed => {
                "The submitted value is not a valid encrypted value. Enter it again."
            }
            Self::UnsupportedSuite => {
                "The submitted value uses an encryption this backend does not accept. Enter it again."
            }
            Self::UnknownKey => {
                "The submitted value was encrypted to a key this backend no longer holds. Enter it again."
            }
            Self::WrongAuthorization => {
                "The submitted value does not match how this connection is authorized. Enter it again."
            }
            Self::Expired => "The submitted value expired before it could be used. Enter it again.",
            Self::FromTheFuture => {
                "The submitted value is dated in the future. Check the clock of the device that submitted it and enter it again."
            }
            Self::TooLarge => "The submitted value is larger than a connection value may be.",
            Self::CannotOpen => {
                "The submitted value could not be opened for this connection. Enter it again."
            }
            Self::WrongFields => {
                "The submitted value does not have the fields this connection needs. Enter it again."
            }
            Self::NoTemplate => "This backend cannot set up connections to this system.",
            Self::WrongParameters => {
                "The connection does not have the settings this system needs. Create it again."
            }
            Self::WrongScopes => {
                "The connection's scopes must be text without spaces, each listed once. Create it again."
            }
            Self::NotAllowed => {
                "This backend is not allowed to set up connections. Ask the backend's operator."
            }
            Self::CannotSetUp => "The connection could not be set up with what was submitted.",
            Self::KeyUnusable => {
                "This backend's key for connection values cannot be used. Ask the backend's operator."
            }
        }
    }
}

/// Why a data key could not be unwrapped.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UnwrapError {
    /// The key service refused this encapsulation: it will never open.
    Refused,
    /// The key service will not let this backend use the key at all: its permission or the key's state.
    KeyUnusable,
    /// The key service could not be reached or answered with a fault: worth trying again.
    Unavailable,
}

/// How opening a value ended when it did not produce the secret.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OpenError {
    /// The value will never be usable.
    Refused(Refusal),
    /// Nothing is wrong with the value; the key service was unavailable.
    TryAgain,
}

impl From<Refusal> for OpenError {
    fn from(refusal: Refusal) -> Self {
        Self::Refused(refusal)
    }
}

/// Unwraps a value's data key with one of the install's keys. The private key stays in the key service.
pub trait DataKeyUnwrapper: Send + Sync {
    fn unwrap_data_key(
        &self,
        key_id: &str,
        algorithm: &str,
        encapsulation: &[u8],
    ) -> impl Future<Output = Result<DataKey, UnwrapError>> + Send;
}

/// A value's data key. It is wiped when dropped and never printed.
pub struct DataKey(Vec<u8>);

impl DataKey {
    #[must_use]
    pub fn new(bytes: Vec<u8>) -> Self {
        Self(bytes)
    }
}

impl Drop for DataKey {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl fmt::Debug for DataKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("<redacted>")
    }
}

/// The opened value: the secret fields by name. Printing it shows the field names only.
pub struct SecretFields(BTreeMap<String, SecretString>);

impl SecretFields {
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.0.keys().map(String::as_str)
    }

    #[must_use]
    pub fn get(&self, name: &str) -> Option<&SecretString> {
        self.0.get(name)
    }
}

impl fmt::Debug for SecretFields {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_list().entries(self.0.keys()).finish()
    }
}

/// The authenticated data for a value: the RFC 8785 canonical JSON of what it is bound to. A delegated
/// connection's user is a member; a service connection has none. A connection's parameters are a member when
/// it has any, and its scopes whenever the admin chose them.
fn authenticated_data(
    value: &EncryptedValue,
    backend_id: &str,
    slot: &ConnectionSlot,
) -> Result<String, Refusal> {
    let mut binding = json!({
        "version": value.version,
        "suite": value.suite,
        "keyIds": value.recipients.iter().map(|recipient| recipient.key_id.as_str()).collect::<Vec<_>>(),
        "backendId": backend_id,
        "connectionKind": slot.connection_kind,
        "name": slot.name,
        "mode": slot.mode,
        "issuedAt": value.issued_at,
    });
    if let Some(subject) = &slot.subject_ref {
        binding["subjectRef"] = Value::String(subject.clone());
    }
    if !slot.parameters.is_empty() {
        binding["parameters"] = json!(slot.parameters);
    }
    if let Some(scopes) = &slot.scopes {
        binding["scopes"] = json!(scopes);
    }
    canonicalize_json(&binding).map_err(|_| Refusal::Malformed)
}

fn decode(text: &str) -> Result<Vec<u8>, Refusal> {
    let bytes = URL_SAFE_NO_PAD
        .decode(text)
        .map_err(|_| Refusal::Malformed)?;
    // Only the canonical spelling of those bytes is accepted.
    if URL_SAFE_NO_PAD.encode(&bytes) == text {
        Ok(bytes)
    } else {
        Err(Refusal::Malformed)
    }
}

/// Opens a submitted value for the connection it was delivered for.
///
/// `now` is this backend's own clock in whole seconds; `keys` are the keys this install publishes. Every check
/// that needs no key runs before the key service is asked for anything.
///
/// # Errors
/// A [`Refusal`] when the value will never be usable, or [`OpenError::TryAgain`] when only the key service
/// failed.
pub async fn open_value(
    value: &EncryptedValue,
    backend_id: &str,
    slot: &ConnectionSlot,
    now: u64,
    limits: &ValueLimits,
    keys: &[PublishedEncryptionKey],
    unwrapper: &impl DataKeyUnwrapper,
) -> Result<SecretFields, OpenError> {
    if value.format != "encrypted" || value.version != 2 {
        return Err(Refusal::Malformed.into());
    }
    // A service value has no user. A delegated value must name the user in its authenticated binding.
    // Unknown modes are not opened merely because they happen to carry either shape.
    let authorization_matches = match slot.mode.as_str() {
        SERVICE_MODE => slot.subject_ref.is_none(),
        DELEGATED_MODE => slot
            .subject_ref
            .as_deref()
            .is_some_and(|subject| !subject.is_empty()),
        _ => false,
    };
    if !authorization_matches {
        return Err(Refusal::WrongAuthorization.into());
    }
    let suite = limits
        .suites
        .get(&value.suite)
        .ok_or(Refusal::UnsupportedSuite)?;

    // The contract's freshness rule, on this backend's clock.
    if now.saturating_sub(value.issued_at)
        > limits.freshness_seconds + limits.clock_tolerance_seconds
    {
        return Err(Refusal::Expired.into());
    }
    if value.issued_at.saturating_sub(now) > limits.clock_tolerance_seconds {
        return Err(Refusal::FromTheFuture.into());
    }

    let nonce = decode(&value.nonce)?;
    let mut ciphertext = decode(&value.ciphertext)?;
    if nonce.len() != suite.nonce_bytes || ciphertext.len() <= suite.tag_bytes {
        return Err(Refusal::Malformed.into());
    }
    if ciphertext.len() > limits.max_plaintext_bytes + suite.tag_bytes {
        return Err(Refusal::TooLarge.into());
    }
    if value.recipients.len() != suite.recipient_algorithms.len()
        || value
            .recipients
            .iter()
            .zip(&suite.recipient_algorithms)
            .any(|(recipient, algorithm)| &recipient.algorithm != algorithm)
    {
        return Err(Refusal::Malformed.into());
    }
    // Each recipient must be a key this install holds, published for this suite.
    for recipient in &value.recipients {
        let key = keys
            .iter()
            .find(|key| key.key_id == recipient.key_id && key.algorithm == recipient.algorithm)
            .ok_or(Refusal::UnknownKey)?;
        if !key.suites.contains(&value.suite) {
            return Err(Refusal::UnsupportedSuite.into());
        }
    }
    let authenticated_data = authenticated_data(value, backend_id, slot)?;

    // The one known suite has one recipient, whose unwrapped secret is the data key.
    let [recipient] = value.recipients.as_slice() else {
        return Err(Refusal::UnsupportedSuite.into());
    };
    let encapsulation = decode(&recipient.encapsulation)?;
    let data_key = unwrapper
        .unwrap_data_key(&recipient.key_id, &recipient.algorithm, &encapsulation)
        .await
        .map_err(|error| match error {
            UnwrapError::Refused => OpenError::Refused(Refusal::CannotOpen),
            UnwrapError::KeyUnusable => OpenError::Refused(Refusal::KeyUnusable),
            UnwrapError::Unavailable => OpenError::TryAgain,
        })?;
    if data_key.0.len() != suite.data_key_bytes {
        return Err(Refusal::CannotOpen.into());
    }
    let key = LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, &data_key.0).map_err(|_| Refusal::CannotOpen)?,
    );
    let nonce = Nonce::try_assume_unique_for_key(&nonce).map_err(|_| Refusal::Malformed)?;
    let opened = key
        .open_in_place(
            nonce,
            Aad::from(authenticated_data.as_bytes()),
            &mut ciphertext,
        )
        .map(|plaintext| plaintext.len());
    let Ok(length) = opened else {
        ciphertext.zeroize();
        return Err(Refusal::CannotOpen.into());
    };
    let fields = secret_fields(&ciphertext[..length]);
    ciphertext.zeroize();
    Ok(fields?)
}

// The plaintext is a JSON object of field name to text. Anything else is refused without saying what it was.
fn secret_fields(plaintext: &[u8]) -> Result<SecretFields, Refusal> {
    let mut parsed: Map<String, Value> =
        serde_json::from_slice(plaintext).map_err(|_| Refusal::WrongFields)?;
    let mut fields = BTreeMap::new();
    let mut valid = !parsed.is_empty();
    for (name, value) in std::mem::take(&mut parsed) {
        match value {
            Value::String(text) if !text.is_empty() => {
                fields.insert(name, SecretString::new(text));
            }
            _ => valid = false,
        }
    }
    if valid {
        Ok(SecretFields(fields))
    } else {
        Err(Refusal::WrongFields)
    }
}

/// A fixed recipe for one system and mode: which secret fields a value must carry, no more and no fewer.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Template {
    pub connection_kind: &'static str,
    pub mode: &'static str,
    pub secret_fields: &'static [&'static str],
}

impl Template {
    /// Whether the opened value has exactly this template's fields.
    #[must_use]
    pub fn accepts(&self, fields: &SecretFields) -> bool {
        let mut expected = self.secret_fields.to_vec();
        expected.sort_unstable();
        fields.names().eq(expected)
    }
}

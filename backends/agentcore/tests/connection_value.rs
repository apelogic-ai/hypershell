//! Opening a submitted connection value on the backend: the contract's shared examples, every refusal, and the
//! rule that nothing is asked of the key service before the checks that need no key have passed.

use aws_lc_rs::{
    aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    rsa::{OAEP_SHA256_MGF1SHA256, OaepPrivateDecryptingKey, PrivateDecryptingKey},
};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use hypershell_agentcore::{
    aws::PublishedEncryptionKey,
    connection_value::{
        ConnectionSlot, DataKey, DataKeyUnwrapper, EncryptedValue, OpenError, Refusal, Template,
        UnwrapError, ValueLimits, open_value,
    },
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};

const SERVICE: &str =
    include_str!("../../../contract/governor/v0/vectors/connection-value/suite-a.json");
const SERVICE_KEY: &str = include_str!(
    "../../../contract/governor/v0/vectors/connection-value/test-only-private-key.pem"
);
const DELEGATED: &str =
    include_str!("../../../contract/governor/v0/vectors/connection-value/suite-a-delegated.json");
const PARAMETERS: &str =
    include_str!("../../../contract/governor/v0/vectors/connection-value/suite-a-parameters.json");
const SCOPES: &str =
    include_str!("../../../contract/governor/v0/vectors/connection-value/suite-a-scopes.json");
const DELEGATED_KEY: &str = include_str!(
    "../../../contract/governor/v0/vectors/connection-value/test-only-private-key-4096.pem"
);

/// Stands in for the key service: unwraps with the example's test key and counts how often it was asked.
struct TestKey {
    pem: &'static str,
    asked: AtomicUsize,
    answer: Option<UnwrapError>,
}

impl TestKey {
    fn new(pem: &'static str) -> Self {
        Self {
            pem,
            asked: AtomicUsize::new(0),
            answer: None,
        }
    }

    fn failing(error: UnwrapError) -> Self {
        Self {
            pem: SERVICE_KEY,
            asked: AtomicUsize::new(0),
            answer: Some(error),
        }
    }

    fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }
}

impl DataKeyUnwrapper for TestKey {
    async fn unwrap_data_key(
        &self,
        _key_id: &str,
        algorithm: &str,
        encapsulation: &[u8],
    ) -> Result<DataKey, UnwrapError> {
        self.asked.fetch_add(1, Ordering::SeqCst);
        if let Some(error) = self.answer {
            return Err(error);
        }
        assert_eq!(algorithm, "RSA-OAEP-256");
        let der = STANDARD
            .decode(
                self.pem
                    .lines()
                    .filter(|line| !line.starts_with("-----"))
                    .collect::<String>(),
            )
            .expect("test key PEM");
        let key = OaepPrivateDecryptingKey::new(
            PrivateDecryptingKey::from_pkcs8(&der).expect("test private key"),
        )
        .expect("OAEP key");
        let mut output = vec![0; key.min_output_size()];
        let opened = key
            .decrypt(&OAEP_SHA256_MGF1SHA256, encapsulation, &mut output, None)
            .map_err(|_| UnwrapError::Refused)?;
        Ok(DataKey::new(opened.to_vec()))
    }
}

struct Case {
    vector: Value,
    value: Value,
    backend_id: String,
    slot: ConnectionSlot,
    issued_at: u64,
    keys: Vec<PublishedEncryptionKey>,
}

fn case(document: &str) -> Case {
    let vector: Value = serde_json::from_str(document).expect("vector");
    let binding = &vector["binding"];
    let text = |name: &str| binding[name].as_str().expect(name).to_owned();
    Case {
        value: vector["encryptedValue"].clone(),
        backend_id: text("backendId"),
        slot: ConnectionSlot {
            connection_kind: text("connectionKind"),
            name: text("name"),
            mode: text("mode"),
            subject_ref: binding
                .get("subjectRef")
                .and_then(Value::as_str)
                .map(str::to_owned),
            parameters: binding
                .get("parameters")
                .map(|parameters| serde_json::from_value(parameters.clone()).expect("parameters"))
                .unwrap_or_default(),
            scopes: binding
                .get("scopes")
                .map(|scopes| serde_json::from_value(scopes.clone()).expect("scopes")),
        },
        issued_at: binding["issuedAt"].as_u64().expect("issuedAt"),
        keys: vec![serde_json::from_value(vector["publicKey"].clone()).expect("published key")],
        vector,
    }
}

async fn open(case: &Case, now: u64, key: &TestKey) -> Result<Vec<(String, String)>, OpenError> {
    let value: EncryptedValue = serde_json::from_value(case.value.clone()).expect("envelope");
    open_value(
        &value,
        &case.backend_id,
        &case.slot,
        now,
        &ValueLimits::contract(),
        &case.keys,
        key,
    )
    .await
    .map(|fields| {
        fields
            .names()
            .map(|name| {
                (
                    name.to_owned(),
                    fields.get(name).expect("field").expose().to_owned(),
                )
            })
            .collect()
    })
}

async fn refusal(case: &Case, now: u64, key: &TestKey) -> Refusal {
    match open(case, now, key).await {
        Err(OpenError::Refused(refusal)) => refusal,
        other => panic!(
            "expected a refusal, got {:?}",
            other.map(|fields| fields.len())
        ),
    }
}

/// Seals `plaintext` as the service example's value would be, with the example's data key and binding.
fn resealed(case: &mut Case, plaintext: &[u8]) {
    let data_key = URL_SAFE_NO_PAD
        .decode(case.vector["dataKey"].as_str().expect("dataKey"))
        .expect("key");
    let nonce = URL_SAFE_NO_PAD
        .decode(case.value["nonce"].as_str().expect("nonce"))
        .expect("nonce");
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &data_key).expect("data key"));
    let mut sealed = plaintext.to_vec();
    key.seal_in_place_append_tag(
        Nonce::try_assume_unique_for_key(&nonce).expect("nonce"),
        Aad::from(
            case.vector["authenticatedData"]
                .as_str()
                .expect("authenticated data")
                .as_bytes(),
        ),
        &mut sealed,
    )
    .expect("seal");
    case.value["ciphertext"] = json!(URL_SAFE_NO_PAD.encode(sealed));
}

#[tokio::test]
async fn the_shared_service_example_opens_to_its_fields() {
    let case = case(SERVICE);
    let key = TestKey::new(SERVICE_KEY);
    let fields = open(&case, case.issued_at, &key).await.expect("opens");
    let expected: Value =
        serde_json::from_str(case.vector["plaintext"].as_str().expect("plaintext")).expect("json");
    let expected = expected
        .as_object()
        .expect("object")
        .iter()
        .map(|(name, value)| (name.clone(), value.as_str().expect("text").to_owned()))
        .collect::<Vec<_>>();
    assert_eq!(fields, expected);
    assert_eq!(key.asked(), 1);
}

#[tokio::test]
async fn parameters_are_part_of_what_a_value_is_bound_to() {
    let case = case(PARAMETERS);
    assert_eq!(case.slot.parameters.len(), 2);
    let key = TestKey::new(DELEGATED_KEY);
    assert!(open(&case, case.issued_at, &key).await.is_ok());

    // Another site, a parameter left out, one added, or none at all: the value does not open.
    for change in ["changed", "removed", "added", "none"] {
        let mut other = self::case(PARAMETERS);
        match change {
            "changed" => {
                other
                    .slot
                    .parameters
                    .insert("siteId".to_owned(), "another-site".to_owned());
            }
            "removed" => {
                other.slot.parameters.remove("region");
            }
            "added" => {
                other
                    .slot
                    .parameters
                    .insert("extra".to_owned(), "x".to_owned());
            }
            _ => other.slot.parameters.clear(),
        }
        assert_eq!(
            refusal(&other, other.issued_at, &TestKey::new(DELEGATED_KEY)).await,
            Refusal::CannotOpen,
            "{change}"
        );
    }

    // And a value made for a connection without parameters does not open under one that has them.
    let mut service = self::case(SERVICE);
    service
        .slot
        .parameters
        .insert("siteId".to_owned(), "a-site".to_owned());
    assert_eq!(
        refusal(&service, service.issued_at, &TestKey::new(SERVICE_KEY)).await,
        Refusal::CannotOpen
    );
}

#[tokio::test]
async fn the_admins_scopes_are_part_of_what_a_value_is_bound_to() {
    let case = case(SCOPES);
    assert_eq!(
        case.slot.scopes.as_deref(),
        Some(
            &[
                "read:items".to_owned(),
                "write:items".to_owned(),
                "offline_access".to_owned()
            ][..]
        )
    );
    assert_eq!(
        open(&case, case.issued_at, &TestKey::new(DELEGATED_KEY))
            .await
            .expect("opens with its own scopes")
            .len(),
        2
    );

    // A scope added, removed, changed or reordered, an empty list, or none at all: the value does not open, so a
    // changed connection can't widen or narrow what the admin chose.
    for change in ["added", "removed", "changed", "reordered", "empty", "none"] {
        let mut other = self::case(SCOPES);
        let scopes = other.slot.scopes.as_mut().expect("scopes");
        match change {
            "added" => scopes.push("delete:items".to_owned()),
            "removed" => {
                scopes.pop();
            }
            "changed" => scopes[0] = "admin:items".to_owned(),
            "reordered" => scopes.reverse(),
            "empty" => scopes.clear(),
            _ => other.slot.scopes = None,
        }
        assert_eq!(
            refusal(&other, other.issued_at, &TestKey::new(DELEGATED_KEY)).await,
            Refusal::CannotOpen,
            "{change}"
        );
    }

    // And a value made without scopes does not open under a connection that names some.
    let mut parameters = self::case(PARAMETERS);
    parameters.slot.scopes = Some(vec!["read:items".to_owned()]);
    assert_eq!(
        refusal(
            &parameters,
            parameters.issued_at,
            &TestKey::new(DELEGATED_KEY)
        )
        .await,
        Refusal::CannotOpen
    );
}

#[tokio::test]
async fn freshness_is_the_contract_rule_on_the_backend_clock_to_the_second() {
    let case = case(SERVICE);
    let limits = ValueLimits::contract();
    let window = limits.freshness_seconds + limits.clock_tolerance_seconds;
    assert_eq!(
        (limits.freshness_seconds, limits.clock_tolerance_seconds),
        (1200, 120)
    );

    let key = TestKey::new(SERVICE_KEY);
    // The last second inside the window, and the last second a value may be ahead of this clock.
    assert!(open(&case, case.issued_at + window, &key).await.is_ok());
    assert!(
        open(&case, case.issued_at - limits.clock_tolerance_seconds, &key)
            .await
            .is_ok()
    );
    assert_eq!(key.asked(), 2);

    // One second further either way is refused, and the key service is never asked.
    let key = TestKey::new(SERVICE_KEY);
    assert_eq!(
        refusal(&case, case.issued_at + window + 1, &key).await,
        Refusal::Expired
    );
    assert_eq!(
        refusal(
            &case,
            case.issued_at - limits.clock_tolerance_seconds - 1,
            &key
        )
        .await,
        Refusal::FromTheFuture
    );
    assert_eq!(key.asked(), 0);
}

#[tokio::test]
async fn a_delegated_value_opens_only_for_its_subject_and_authorization_mode() {
    let case = case(DELEGATED);
    let key = TestKey::new(DELEGATED_KEY);
    assert!(open(&case, case.issued_at, &key).await.is_ok());

    for change in [
        "subject",
        "missing-subject",
        "service-with-subject",
        "unknown-mode",
    ] {
        let mut other = if change == "service-with-subject" {
            self::case(SERVICE)
        } else {
            self::case(DELEGATED)
        };
        match change {
            "subject" => other.slot.subject_ref = Some("another-user".to_owned()),
            "missing-subject" => other.slot.subject_ref = None,
            "service-with-subject" => other.slot.subject_ref = Some("user-1".to_owned()),
            _ => other.slot.mode = "later-mode".to_owned(),
        }
        let other_key = TestKey::new(if change == "service-with-subject" {
            SERVICE_KEY
        } else {
            DELEGATED_KEY
        });
        assert_eq!(
            refusal(&other, other.issued_at, &other_key).await,
            if change == "subject" {
                Refusal::CannotOpen
            } else {
                Refusal::WrongAuthorization
            },
            "{change}"
        );
        assert_eq!(
            other_key.asked(),
            usize::from(change == "subject"),
            "{change}"
        );
    }
}

#[tokio::test]
async fn a_value_delivered_for_another_connection_does_not_open() {
    for change in ["backend", "kind", "name"] {
        let mut case = case(SERVICE);
        match change {
            "backend" => case.backend_id.push_str("-other"),
            "kind" => case.slot.connection_kind.push_str("-other"),
            _ => case.slot.name.push_str("-other"),
        }
        let key = TestKey::new(SERVICE_KEY);
        assert_eq!(
            refusal(&case, case.issued_at, &key).await,
            Refusal::CannotOpen,
            "{change}"
        );
    }
    // The time is bound too: a value re-dated to look fresh does not open.
    let mut case = case(SERVICE);
    case.value["issuedAt"] = json!(case.issued_at + 60);
    let key = TestKey::new(SERVICE_KEY);
    assert_eq!(
        refusal(&case, case.issued_at + 60, &key).await,
        Refusal::CannotOpen
    );
}

#[tokio::test]
async fn a_value_for_a_key_or_suite_this_install_does_not_hold_is_refused_before_any_unwrap() {
    let key = TestKey::new(SERVICE_KEY);

    let mut unknown_key = case(SERVICE);
    unknown_key.keys[0].key_id = "another-key".to_owned();
    assert_eq!(
        refusal(&unknown_key, unknown_key.issued_at, &key).await,
        Refusal::UnknownKey
    );

    let mut no_keys = case(SERVICE);
    no_keys.keys.clear();
    assert_eq!(
        refusal(&no_keys, no_keys.issued_at, &key).await,
        Refusal::UnknownKey
    );

    let mut not_for_suite = case(SERVICE);
    not_for_suite.keys[0].suites = vec!["another-suite".to_owned()];
    assert_eq!(
        refusal(&not_for_suite, not_for_suite.issued_at, &key).await,
        Refusal::UnsupportedSuite
    );

    let mut unknown_suite = case(SERVICE);
    unknown_suite.value["suite"] = json!("ML-KEM-768+A256GCM");
    assert_eq!(
        refusal(&unknown_suite, unknown_suite.issued_at, &key).await,
        Refusal::UnsupportedSuite
    );

    let mut wrong_algorithm = case(SERVICE);
    wrong_algorithm.value["recipients"][0]["algorithm"] = json!("RSA1_5");
    assert_eq!(
        refusal(&wrong_algorithm, wrong_algorithm.issued_at, &key).await,
        Refusal::Malformed
    );

    let mut two_recipients = case(SERVICE);
    let recipient = two_recipients.value["recipients"][0].clone();
    two_recipients.value["recipients"]
        .as_array_mut()
        .expect("recipients")
        .push(recipient);
    assert_eq!(
        refusal(&two_recipients, two_recipients.issued_at, &key).await,
        Refusal::Malformed
    );

    assert_eq!(key.asked(), 0);
}

#[tokio::test]
async fn a_malformed_or_oversized_envelope_is_refused_before_any_unwrap() {
    let key = TestKey::new(SERVICE_KEY);
    let limits = ValueLimits::contract();

    let mut version = case(SERVICE);
    version.value["version"] = json!(1);
    assert_eq!(
        refusal(&version, version.issued_at, &key).await,
        Refusal::Malformed
    );

    let mut nonce = case(SERVICE);
    nonce.value["nonce"] = json!(URL_SAFE_NO_PAD.encode([0_u8; 11]));
    assert_eq!(
        refusal(&nonce, nonce.issued_at, &key).await,
        Refusal::Malformed
    );

    // Padded base64 is another spelling of the same bytes, and is not accepted.
    let mut padded = case(SERVICE);
    padded.value["nonce"] = json!(format!(
        "{}=",
        padded.value["nonce"].as_str().expect("nonce")
    ));
    assert_eq!(
        refusal(&padded, padded.issued_at, &key).await,
        Refusal::Malformed
    );

    let mut empty = case(SERVICE);
    empty.value["ciphertext"] = json!(URL_SAFE_NO_PAD.encode([0_u8; 16]));
    assert_eq!(
        refusal(&empty, empty.issued_at, &key).await,
        Refusal::Malformed
    );

    let mut large = case(SERVICE);
    large.value["ciphertext"] =
        json!(URL_SAFE_NO_PAD.encode(vec![0_u8; limits.max_plaintext_bytes + 17]));
    assert_eq!(
        refusal(&large, large.issued_at, &key).await,
        Refusal::TooLarge
    );
    assert_eq!(key.asked(), 0);

    // The largest allowed size passes the size check; it then fails to open, being zeros.
    let mut largest = case(SERVICE);
    largest.value["ciphertext"] =
        json!(URL_SAFE_NO_PAD.encode(vec![0_u8; limits.max_plaintext_bytes + 16]));
    assert_eq!(
        refusal(&largest, largest.issued_at, &key).await,
        Refusal::CannotOpen
    );

    // An envelope carries nothing but its own members.
    let mut extra = case(SERVICE).value;
    extra["note"] = json!("x");
    assert!(serde_json::from_value::<EncryptedValue>(extra).is_err());
}

#[tokio::test]
async fn a_changed_ciphertext_or_encapsulation_does_not_open() {
    let mut tampered = case(SERVICE);
    let mut bytes = URL_SAFE_NO_PAD
        .decode(tampered.value["ciphertext"].as_str().expect("ciphertext"))
        .expect("bytes");
    bytes[0] ^= 1;
    tampered.value["ciphertext"] = json!(URL_SAFE_NO_PAD.encode(bytes));
    assert_eq!(
        refusal(&tampered, tampered.issued_at, &TestKey::new(SERVICE_KEY)).await,
        Refusal::CannotOpen
    );

    // Encrypted to a different key than the one named: the key service refuses the unwrap.
    let other_key = case(SERVICE);
    assert_eq!(
        refusal(
            &other_key,
            other_key.issued_at,
            &TestKey::new(DELEGATED_KEY)
        )
        .await,
        Refusal::CannotOpen
    );
}

#[tokio::test]
async fn a_key_service_fault_is_worth_another_try_and_a_refusal_is_not() {
    let case = case(SERVICE);
    assert_eq!(
        open(
            &case,
            case.issued_at,
            &TestKey::failing(UnwrapError::Unavailable)
        )
        .await,
        Err(OpenError::TryAgain)
    );
    assert_eq!(
        refusal(
            &case,
            case.issued_at,
            &TestKey::failing(UnwrapError::Refused)
        )
        .await,
        Refusal::CannotOpen
    );
}

#[tokio::test]
async fn a_value_that_is_not_an_object_of_text_fields_is_refused() {
    for plaintext in [
        r#"["a"]"#,
        r"{}",
        r#"{"clientId":"a","clientSecret":7}"#,
        r#"{"clientId":"a","clientSecret":""}"#,
        r#"{"clientId":"a","nested":{"b":"c"}}"#,
        "not json",
    ] {
        let mut case = case(SERVICE);
        resealed(&mut case, plaintext.as_bytes());
        assert_eq!(
            refusal(&case, case.issued_at, &TestKey::new(SERVICE_KEY)).await,
            Refusal::WrongFields,
            "{plaintext}"
        );
    }
}

#[tokio::test]
async fn nothing_printable_carries_the_secret() {
    let mut case = case(SERVICE);
    resealed(
        &mut case,
        br#"{"clientId":"visible-name","clientSecret":"s3cr3t-value-never-printed"}"#,
    );
    let value: EncryptedValue = serde_json::from_value(case.value.clone()).expect("envelope");
    let fields = open_value(
        &value,
        &case.backend_id,
        &case.slot,
        case.issued_at,
        &ValueLimits::contract(),
        &case.keys,
        &TestKey::new(SERVICE_KEY),
    )
    .await
    .expect("opens");
    let printed = format!(
        "{fields:?} {:?} {value:?} {:?}",
        fields.get("clientSecret"),
        DataKey::new(vec![7; 32])
    );
    assert_eq!(
        printed,
        r#"["clientId", "clientSecret"] Some(<redacted>) EncryptedValue(<envelope>) <redacted>"#
    );
    for refusal in [
        Refusal::Malformed,
        Refusal::UnsupportedSuite,
        Refusal::UnknownKey,
        Refusal::WrongAuthorization,
        Refusal::Expired,
        Refusal::FromTheFuture,
        Refusal::TooLarge,
        Refusal::CannotOpen,
        Refusal::WrongFields,
        Refusal::NoTemplate,
    ] {
        // Fixed text a person can read: nothing from the value, and within the status reason's limit.
        assert!(
            !refusal.reason().is_empty() && refusal.reason().len() <= 256,
            "{refusal:?}"
        );
    }
}

#[tokio::test]
async fn a_template_accepts_exactly_its_fields() {
    let case = case(SERVICE);
    let value: EncryptedValue = serde_json::from_value(case.value.clone()).expect("envelope");
    let fields = open_value(
        &value,
        &case.backend_id,
        &case.slot,
        case.issued_at,
        &ValueLimits::contract(),
        &case.keys,
        &TestKey::new(SERVICE_KEY),
    )
    .await
    .expect("opens");
    let template = |secret_fields| Template {
        connection_kind: "example-system",
        mode: "service",
        secret_fields,
    };
    assert!(template(&["clientSecret", "clientId"]).accepts(&fields));
    assert!(!template(&["clientId"]).accepts(&fields));
    assert!(!template(&["clientId", "clientSecret", "tenant"]).accepts(&fields));
    assert!(!template(&["clientId", "token"]).accepts(&fields));
}

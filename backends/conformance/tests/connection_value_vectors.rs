//! The shared connection value vector, read from the contract directory. The control plane's tests and a
//! browser implementation check the same file, so all sides agree on the bytes of the envelope.

use aws_lc_rs::{
    aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    rsa::{OAEP_SHA256_MGF1SHA256, OaepPrivateDecryptingKey, PrivateDecryptingKey},
};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use hypershell_governor_core::authority::canonicalize_json;
use serde_json::{Value, json};

const VECTOR: &str =
    include_str!("../../../contract/governor/v0/vectors/connection-value/suite-a.json");
const LIMITS: &str = include_str!("../../../contract/governor/v0/connection-value.json");
const PRIVATE_KEY_PEM: &str = include_str!(
    "../../../contract/governor/v0/vectors/connection-value/test-only-private-key.pem"
);

fn text<'a>(value: &'a Value, pointer: &str) -> &'a str {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("{pointer} is missing"))
}

fn decode(value: &str) -> Vec<u8> {
    URL_SAFE_NO_PAD.decode(value).expect("unpadded base64url")
}

fn unwrap_data_key(vector: &Value) -> Vec<u8> {
    let der = STANDARD
        .decode(
            PRIVATE_KEY_PEM
                .lines()
                .filter(|line| !line.starts_with("-----"))
                .collect::<String>(),
        )
        .expect("test key PEM");
    let key = OaepPrivateDecryptingKey::new(
        PrivateDecryptingKey::from_pkcs8(&der).expect("test private key"),
    )
    .expect("OAEP key");
    let encapsulation = decode(text(vector, "/encryptedValue/recipients/0/encapsulation"));
    let mut output = vec![0; encapsulation.len()];
    key.decrypt(&OAEP_SHA256_MGF1SHA256, &encapsulation, &mut output, None)
        .expect("the data key unwraps with the test key")
        .to_vec()
}

fn open(
    vector: &Value,
    data_key: &[u8],
    authenticated_data: &str,
    ciphertext: &[u8],
) -> Option<Vec<u8>> {
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, data_key).ok()?);
    let nonce =
        Nonce::try_assume_unique_for_key(&decode(text(vector, "/encryptedValue/nonce"))).ok()?;
    let mut in_out = ciphertext.to_vec();
    key.open_in_place(nonce, Aad::from(authenticated_data.as_bytes()), &mut in_out)
        .ok()
        .map(|plaintext| plaintext.to_vec())
}

#[test]
fn the_shared_vector_opens_only_with_its_own_binding() {
    let vector: Value = serde_json::from_str(VECTOR).expect("vector");
    let limits: Value = serde_json::from_str(LIMITS).expect("limits");
    let suite = &limits["suites"][text(&vector, "/encryptedValue/suite")];
    let binding = vector["binding"].clone();
    let authenticated_data = canonicalize_json(&binding).expect("canonical binding");
    assert_eq!(authenticated_data, text(&vector, "/authenticatedData"));

    let data_key = unwrap_data_key(&vector);
    assert_eq!(
        data_key.len() as u64,
        suite["dataKeyBytes"].as_u64().expect("data key size")
    );
    assert_eq!(URL_SAFE_NO_PAD.encode(&data_key), text(&vector, "/dataKey"));
    let ciphertext = decode(text(&vector, "/encryptedValue/ciphertext"));

    let plaintext = open(&vector, &data_key, &authenticated_data, &ciphertext)
        .expect("the value opens with its own binding");
    assert_eq!(plaintext, text(&vector, "/plaintext").as_bytes());
    assert!(plaintext.len() as u64 <= limits["maxPlaintextBytes"].as_u64().expect("size limit"));

    // Another backend, system, name, mode, key, suite or version, or a later time: the value does not open.
    for (member, other) in [
        ("backendId", json!("backend-other")),
        ("connectionKind", json!("other-system")),
        ("name", json!("other-connection")),
        ("mode", json!("delegated")),
        ("keyIds", json!(["other-key"])),
        ("suite", json!("A-LATER-SUITE")),
        ("version", json!(3)),
        (
            "issuedAt",
            json!(binding["issuedAt"].as_u64().expect("issuedAt") + 1),
        ),
    ] {
        let mut changed = binding.clone();
        changed[member] = other;
        let changed = canonicalize_json(&changed).expect("canonical binding");
        assert!(
            open(&vector, &data_key, &changed, &ciphertext).is_none(),
            "{member} must be bound"
        );
    }

    // One changed bit anywhere in the ciphertext, or another data key, is refused too.
    for index in [0, ciphertext.len() / 2, ciphertext.len() - 1] {
        let mut tampered = ciphertext.clone();
        tampered[index] ^= 1;
        assert!(open(&vector, &data_key, &authenticated_data, &tampered).is_none());
    }
    let mut other_key = data_key.clone();
    other_key[0] ^= 1;
    assert!(open(&vector, &other_key, &authenticated_data, &ciphertext).is_none());
}

#[test]
fn the_vector_is_a_readable_encrypted_value() {
    let vector: Value = serde_json::from_str(VECTOR).expect("vector");
    let delivery: hypershell_governor_core::generated::EncryptedConnectionValue =
        serde_json::from_value(json!({
            "connectionId": "connection-1",
            "encryptedValue": vector["encryptedValue"],
        }))
        .expect("the Governor's reader accepts the vector as delivered");
    assert_eq!(
        delivery.encrypted_value.issued_at,
        vector["binding"]["issuedAt"]
    );
    assert_eq!(delivery.encrypted_value.version, 2);
}

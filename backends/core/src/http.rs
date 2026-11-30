use crate::{
    ControlPlane, GovernorError, RegistrationSession, SecretString,
    generated::{
        Backend, RegistrationRequest, RegistrationRequestBackendEncryptionKeysItem,
        RegistrationResponse,
    },
};
use aws_lc_rs::{
    encoding::{AsDer, Pkcs8V1Der},
    rand::{SecureRandom, SystemRandom},
    rsa::{
        KeyPair as RsaKeyPair, KeySize, OAEP_SHA256_MGF1SHA256, OaepPrivateDecryptingKey,
        PrivateDecryptingKey, PublicKeyComponents,
    },
    signature::KeyPair as _,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::Client;
use serde_json::{Map, Value};

const REGISTRATION_PATH: &str = "/api/v1/governor/registration";
const BACKEND_PATH: &str = "/api/v1/governor/resources/Backend";
const RSA_OAEP_256: &str = "RSA-OAEP-256";

pub struct HttpControlPlane {
    base_url: String,
    client: Client,
    encryption_key: EncryptionKey,
}

impl HttpControlPlane {
    pub fn new(base_url: impl Into<String>) -> Result<Self, GovernorError> {
        Ok(Self {
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            client: Client::new(),
            encryption_key: EncryptionKey::generate()?,
        })
    }
}

impl ControlPlane for HttpControlPlane {
    async fn register(
        &self,
        enrollment_token: &SecretString,
        request: &RegistrationRequest,
    ) -> Result<RegistrationSession, GovernorError> {
        let mut request = request.clone();
        request
            .backend_encryption_keys
            .push(self.encryption_key.registration_key());
        let response = self
            .client
            .put(format!("{}{REGISTRATION_PATH}", self.base_url))
            .bearer_auth(enrollment_token.expose())
            .header("X-Request-Id", random_identifier()?)
            .json(&request)
            .send()
            .await
            .map_err(|_| GovernorError::transport("The registration request failed."))?;
        if !response.status().is_success() {
            return Err(status_error(response).await);
        }
        let response: RegistrationResponse = response
            .json()
            .await
            .map_err(|_| GovernorError::protocol("The registration response is invalid."))?;
        let encrypted = response.backend_credential.as_ref().ok_or_else(|| {
            GovernorError::protocol("The registration response has no backend credential.")
        })?;
        let credential = self.encryption_key.decrypt(encrypted)?;
        Ok(RegistrationSession::new(response, credential))
    }

    async fn read_backend(&self, session: &RegistrationSession) -> Result<Backend, GovernorError> {
        let response = session.response();
        let backend_id = required(response.backend_id.as_deref(), "backend identity")?;
        let session_id = required(response.session_id.as_deref(), "session identity")?;
        let lease_generation = required(response.lease_generation.as_deref(), "lease generation")?;
        let response = self
            .client
            .get(format!("{}{BACKEND_PATH}/{backend_id}", self.base_url))
            .bearer_auth(session.credential().expose())
            .header("X-Request-Id", random_identifier()?)
            .header("X-Governor-Session", session_id)
            .header("X-Governor-Lease-Generation", lease_generation)
            .send()
            .await
            .map_err(|_| GovernorError::transport("The Backend read request failed."))?;
        if !response.status().is_success() {
            return Err(status_error(response).await);
        }
        response
            .json()
            .await
            .map_err(|_| GovernorError::protocol("The Backend response is invalid."))
    }
}

fn required<'a>(value: Option<&'a str>, field: &str) -> Result<&'a str, GovernorError> {
    value.filter(|item| !item.is_empty()).ok_or_else(|| {
        let message = match field {
            "backend identity" => "The registration response has no backend identity.",
            "session identity" => "The registration response has no session identity.",
            "lease generation" => "The registration response has no lease generation.",
            _ => "The registration response is incomplete.",
        };
        GovernorError::protocol(message)
    })
}

async fn status_error(response: reqwest::Response) -> GovernorError {
    let status = response.status();
    let error = match status.as_u16() {
        400 => GovernorError::protocol("The control plane refused an invalid request."),
        401 | 403 => GovernorError::authentication("The request could not be authenticated."),
        409 => GovernorError::protocol("The control plane refused conflicting state."),
        426 => GovernorError::unsupported_version(
            "The control plane does not support a compatible protocol version.",
        ),
        _ => GovernorError::protocol("The control plane refused the request."),
    };
    if status.is_client_error() {
        let details = response
            .json::<crate::generated::ProtocolError>()
            .await
            .ok();
        if let Some(details) = details {
            return error.with_response_details(details.code, details.reason);
        }
    }
    error
}

struct EncryptionKey {
    key_id: String,
    private_key: OaepPrivateDecryptingKey,
    modulus: String,
    exponent: String,
}

impl EncryptionKey {
    fn generate() -> Result<Self, GovernorError> {
        let key_pair = RsaKeyPair::generate(KeySize::Rsa2048).map_err(|_| {
            GovernorError::protocol("A backend encryption key could not be created.")
        })?;
        let components = PublicKeyComponents::<Vec<u8>>::from(key_pair.public_key());
        let private_der = AsDer::<Pkcs8V1Der>::as_der(&key_pair).map_err(|_| {
            GovernorError::protocol("A backend encryption key could not be created.")
        })?;
        let private_key = PrivateDecryptingKey::from_pkcs8(private_der.as_ref()).map_err(|_| {
            GovernorError::protocol("A backend encryption key could not be created.")
        })?;
        let private_key = OaepPrivateDecryptingKey::new(private_key).map_err(|_| {
            GovernorError::protocol("A backend encryption key could not be created.")
        })?;
        Ok(Self {
            key_id: random_identifier()?,
            private_key,
            modulus: URL_SAFE_NO_PAD.encode(components.n),
            exponent: URL_SAFE_NO_PAD.encode(components.e),
        })
    }

    fn registration_key(&self) -> RegistrationRequestBackendEncryptionKeysItem {
        let public_key_jwk = Map::from_iter([
            ("e".to_owned(), Value::String(self.exponent.clone())),
            ("kty".to_owned(), Value::String("RSA".to_owned())),
            ("n".to_owned(), Value::String(self.modulus.clone())),
        ]);
        RegistrationRequestBackendEncryptionKeysItem {
            algorithm: Some(RSA_OAEP_256.to_owned()),
            key_id: Some(self.key_id.clone()),
            public_key_jwk,
        }
    }

    fn decrypt(
        &self,
        encrypted: &crate::generated::EncryptedCredential,
    ) -> Result<SecretString, GovernorError> {
        let material = encrypted.material.as_ref().ok_or_else(|| {
            GovernorError::protocol("The backend credential material is incomplete.")
        })?;
        if material.algorithm.as_deref() != Some(RSA_OAEP_256)
            || material.format.as_deref() != Some("encrypted")
            || material.key_id.as_deref() != Some(self.key_id.as_str())
        {
            return Err(GovernorError::protocol(
                "The backend credential uses an unexpected encryption format.",
            ));
        }
        let ciphertext = material
            .ciphertext
            .as_deref()
            .ok_or_else(|| GovernorError::protocol("The backend credential is incomplete."))?;
        let ciphertext = URL_SAFE_NO_PAD
            .decode(ciphertext)
            .map_err(|_| GovernorError::protocol("The backend credential is invalid."))?;
        let mut plaintext = vec![0_u8; self.private_key.min_output_size()];
        let plaintext = self
            .private_key
            .decrypt(&OAEP_SHA256_MGF1SHA256, &ciphertext, &mut plaintext, None)
            .map_err(|_| GovernorError::protocol("The backend credential is invalid."))?;
        let credential = String::from_utf8(plaintext.to_vec())
            .map_err(|_| GovernorError::protocol("The backend credential is invalid."))?;
        Ok(SecretString::new(credential))
    }
}

fn random_identifier() -> Result<String, GovernorError> {
    let mut bytes = [0_u8; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| GovernorError::protocol("A request identity could not be created."))?;
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut value = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        value.push(char::from(HEX[usize::from(byte >> 4)]));
        value.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generated::{EncryptedCredential, EncryptedCredentialMaterial};
    use aws_lc_rs::rsa::{OaepPublicEncryptingKey, PublicEncryptingKey};
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };

    #[tokio::test]
    async fn client_error_keeps_safe_code_and_message() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("test server binds");
        let address = listener.local_addr().expect("test server address");
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("test request arrives");
            let mut request = [0_u8; 8192];
            let size = stream.read(&mut request).expect("test request is read");
            let request = String::from_utf8_lossy(&request[..size]);
            assert!(
                request
                    .to_ascii_lowercase()
                    .contains("authorization: bearer enrollment-secret")
            );

            let body = r#"{"code":"INVALID_REQUEST","reason":"The capabilities field is incomplete.","retryable":false}"#;
            write!(
                stream,
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .expect("test response is written");
            stream.flush().expect("test response is flushed");
        });
        let control_plane = HttpControlPlane::new(format!("http://{address}"))
            .expect("HTTP control plane is created");
        let request = RegistrationRequest {
            instance_id: Some("request-body-secret".to_owned()),
            ..RegistrationRequest::default()
        };

        let result = control_plane
            .register(&SecretString::new("enrollment-secret".to_owned()), &request)
            .await;
        let error = match result {
            Ok(_) => panic!("registration should be refused"),
            Err(error) => error,
        };

        server.join().expect("test server finishes");
        assert!(error.is_protocol());
        assert_eq!(error.code(), Some("INVALID_REQUEST"));
        assert_eq!(error.message(), "The capabilities field is incomplete.");
        assert_eq!(error.to_string(), "The capabilities field is incomplete.");
        let diagnostic = format!("{error:?}");
        assert!(!diagnostic.contains("enrollment-secret"));
        assert!(!diagnostic.contains("request-body-secret"));
    }

    #[test]
    fn generated_jwk_round_trips_an_encrypted_credential() {
        let key = EncryptionKey::generate().expect("encryption key is generated");
        let registration_key = key.registration_key();
        let modulus = registration_key.public_key_jwk["n"]
            .as_str()
            .and_then(|value| URL_SAFE_NO_PAD.decode(value).ok())
            .expect("JWK modulus is base64url");
        let exponent = registration_key.public_key_jwk["e"]
            .as_str()
            .and_then(|value| URL_SAFE_NO_PAD.decode(value).ok())
            .expect("JWK exponent is base64url");
        let public_key: PublicEncryptingKey = PublicKeyComponents {
            n: modulus,
            e: exponent,
        }
        .try_into()
        .expect("JWK components form an RSA public key");
        let public_key =
            OaepPublicEncryptingKey::new(public_key).expect("RSA public key supports OAEP");
        let credential = format!(
            "gov_{}.{}",
            random_identifier().expect("credential id is generated"),
            random_identifier().expect("credential secret is generated")
        );
        let mut ciphertext = vec![0_u8; public_key.ciphertext_size()];
        let ciphertext = public_key
            .encrypt(
                &OAEP_SHA256_MGF1SHA256,
                credential.as_bytes(),
                &mut ciphertext,
                None,
            )
            .expect("credential is encrypted");
        let encrypted = EncryptedCredential {
            credential_id: None,
            expires_at: None,
            material: Some(EncryptedCredentialMaterial {
                algorithm: Some(RSA_OAEP_256.to_owned()),
                ciphertext: Some(URL_SAFE_NO_PAD.encode(ciphertext)),
                format: Some("encrypted".to_owned()),
                key_id: registration_key.key_id,
            }),
        };

        let decrypted = key.decrypt(&encrypted).expect("credential is decrypted");

        assert_eq!(decrypted.expose(), credential);
        assert_eq!(format!("{decrypted:?}"), "<redacted>");
    }
}

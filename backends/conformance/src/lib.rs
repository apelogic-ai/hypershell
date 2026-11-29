//! Conformance fixtures for Governor backends.

mod authority;
mod run_admission;

pub use authority::{AuthorityScenario, ScenarioError};
pub use run_admission::{RunAdmissionScenario, RunAdmissionSetupError};

use hypershell_governor_core::{
    ControlPlane, Driver, Governor, GovernorConfig, GovernorError, RegisteredBackend,
    RegistrationSession, SecretString,
    generated::{
        Backend, RegistrationRequest, RegistrationRequestCapabilities,
        RegistrationRequestCapabilitiesDriver, RegistrationRequestCapabilitiesModelGateway,
        RegistrationRequestCapabilitiesRuntimeContainment, RegistrationResponse,
    },
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

const API_BASE_URL_ENV: &str = "HYPERSHELL_API_BASE_URL";
const ENROLLMENT_TOKEN_ENV: &str = "HYPERSHELL_ENROLLMENT_TOKEN";
const BACKEND_IDENTITY_ENV: &str = "HYPERSHELL_BACKEND_IDENTITY";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FailureMode {
    None,
    BadEnrollmentToken,
    UnsupportedVersion,
    MismatchedBackend,
    ReadAfterCredential,
}

pub struct Scenario {
    environment: Environment,
    control_plane: FakeControlPlane,
    secrets: SecretMaterial,
}

impl Scenario {
    #[must_use]
    pub fn new() -> Self {
        Self::with_failure(FailureMode::None)
    }

    #[must_use]
    pub fn with_failure(failure: FailureMode) -> Self {
        let backend_id = unique_value("backend");
        let enrollment_token = unique_value("enrollment");
        let credential = unique_value("credential");
        let private_material = unique_value("private");
        let environment = Environment::new(enrollment_token.clone(), backend_id.clone());
        let secrets = SecretMaterial(vec![
            enrollment_token,
            credential.clone(),
            format!("Bearer {credential}"),
            private_material,
        ]);
        Self {
            environment,
            control_plane: FakeControlPlane::new(failure, backend_id, credential),
            secrets,
        }
    }

    pub async fn register(&self) -> Result<RegisteredBackend, GovernorError> {
        let config = GovernorConfig::from_vars(|name| self.environment.get(name).cloned())?;
        Governor::new(config, FakeDriver, self.control_plane.clone())
            .register()
            .await
    }

    #[must_use]
    pub fn backend_id(&self) -> &str {
        &self.control_plane.backend_id
    }

    #[must_use]
    pub fn registration_calls(&self) -> usize {
        self.control_plane.state().registration_calls
    }

    #[must_use]
    pub fn registration_creations(&self) -> usize {
        self.control_plane.state().registration_creations
    }

    #[must_use]
    pub fn resource_reads(&self) -> usize {
        self.control_plane.state().resource_reads
    }

    #[must_use]
    pub fn environment() -> Environment {
        let backend_id = unique_value("backend");
        Environment::new(unique_value("enrollment"), backend_id)
    }

    #[must_use]
    pub fn secret_material(&self) -> SecretMaterial {
        self.secrets.clone()
    }
}

impl Default for Scenario {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Clone)]
pub struct Environment(HashMap<String, String>);

impl Environment {
    fn new(enrollment_token: String, backend_id: String) -> Self {
        Self(HashMap::from([
            (API_BASE_URL_ENV.to_owned(), "http://127.0.0.1:1".to_owned()),
            (ENROLLMENT_TOKEN_ENV.to_owned(), enrollment_token),
            (BACKEND_IDENTITY_ENV.to_owned(), backend_id),
        ]))
    }

    #[must_use]
    pub fn get(&self, name: &str) -> Option<&String> {
        self.0.get(name)
    }

    #[must_use]
    pub fn api_base_url(&self) -> &str {
        self.get(API_BASE_URL_ENV).map_or("", String::as_str)
    }

    #[must_use]
    pub fn backend_instance_id(&self) -> &str {
        self.get(BACKEND_IDENTITY_ENV).map_or("", String::as_str)
    }
}

#[derive(Clone)]
pub struct SecretMaterial(Vec<String>);

impl SecretMaterial {
    pub fn iter(&self) -> impl Iterator<Item = &String> {
        self.0.iter()
    }
}

#[derive(Clone, Copy)]
pub struct FakeDriver;

impl Driver for FakeDriver {
    fn capabilities(&self) -> RegistrationRequestCapabilities {
        RegistrationRequestCapabilities {
            connection_kinds: Vec::new(),
            driver: Some(RegistrationRequestCapabilitiesDriver {
                interface_version: Some("v0".to_owned()),
                kind: Some("conformance".to_owned()),
                version: Some(env!("CARGO_PKG_VERSION").to_owned()),
            }),
            model_gateway: Some(RegistrationRequestCapabilitiesModelGateway {
                kind: Some("none".to_owned()),
                spend_level: Some("none".to_owned()),
            }),
            runtime_adapters: Vec::new(),
            runtime_containment: Some(RegistrationRequestCapabilitiesRuntimeContainment {
                controls: vec![json!({
                    "kind": "none",
                    "description": "No runtime control is attached."
                })],
                description: Some("No runtime is attached.".to_owned()),
            }),
            supported_features: vec!["registration".to_owned()],
            tool_enforcement: None,
            webhook_sources: Vec::new(),
        }
    }
}

#[derive(Clone)]
struct FakeControlPlane {
    failure: FailureMode,
    backend_id: String,
    credential: String,
    state: Arc<Mutex<FakeState>>,
}

impl FakeControlPlane {
    fn new(failure: FailureMode, backend_id: String, credential: String) -> Self {
        Self {
            failure,
            backend_id,
            credential,
            state: Arc::new(Mutex::new(FakeState::default())),
        }
    }

    fn state(&self) -> FakeState {
        lock(&self.state).clone()
    }
}

impl ControlPlane for FakeControlPlane {
    async fn register(
        &self,
        _enrollment_token: &SecretString,
        request: &RegistrationRequest,
    ) -> Result<RegistrationSession, GovernorError> {
        let mut state = lock(&self.state);
        state.registration_calls += 1;
        if self.failure == FailureMode::BadEnrollmentToken {
            return Err(GovernorError::authentication(
                "The enrollment credential was refused.",
            ));
        }
        if self.failure == FailureMode::UnsupportedVersion {
            return Err(GovernorError::unsupported_version(
                "No compatible protocol version is available.",
            ));
        }
        let request = serde_json::to_value(request)
            .map_err(|_| GovernorError::protocol("The registration request is invalid."))?;
        if let Some(existing) = &state.request {
            if existing != &request {
                return Err(GovernorError::protocol(
                    "The registration retry changed its content.",
                ));
            }
        } else {
            state.request = Some(request);
            state.response = Some(registration_response(&self.backend_id)?);
            state.registration_creations += 1;
        }
        let response = state
            .response
            .clone()
            .ok_or_else(|| GovernorError::protocol("The registration response is missing."))?;
        Ok(RegistrationSession::new(
            response,
            SecretString::new(self.credential.clone()),
        ))
    }

    async fn read_backend(&self, _session: &RegistrationSession) -> Result<Backend, GovernorError> {
        let mut state = lock(&self.state);
        state.resource_reads += 1;
        if self.failure == FailureMode::ReadAfterCredential {
            return Err(GovernorError::authentication(
                "The backend credential was refused.",
            ));
        }
        let backend_id = if self.failure == FailureMode::MismatchedBackend {
            unique_value("different-backend")
        } else {
            self.backend_id.clone()
        };
        backend(&backend_id)
    }
}

#[derive(Clone, Default)]
struct FakeState {
    registration_calls: usize,
    registration_creations: usize,
    resource_reads: usize,
    request: Option<Value>,
    response: Option<RegistrationResponse>,
}

fn registration_response(backend_id: &str) -> Result<RegistrationResponse, GovernorError> {
    Ok(RegistrationResponse {
        backend: Some(backend(backend_id)?),
        backend_credential: None,
        backend_id: Some(backend_id.to_owned()),
        lease_duration_seconds: std::num::NonZeroU64::new(60),
        lease_generation: Some("1".to_owned()),
        registration_resource_version: Some(unique_value("resource")),
        selected_protocol_version: Some("1".to_owned()),
        selected_resource_api_version: Some("v0".to_owned()),
        server_time: None,
        session_id: Some(unique_value("session")),
    })
}

fn backend(backend_id: &str) -> Result<Backend, GovernorError> {
    serde_json::from_value(json!({
        "apiVersion": "v0",
        "kind": "Backend",
        "metadata": {
            "id": backend_id,
            "generation": 1,
            "resourceVersion": unique_value("resource")
        },
        "spec": {
            "displayName": backend_id,
            "capabilities": {
                "supportedFeatures": ["registration"],
                "runtimeContainment": { "description": "No runtime is attached.", "controls": [] },
                "modelGateway": { "kind": "none", "spendLevel": "none" }
            }
        },
        "status": { "observedGeneration": 1, "conditions": [] }
    }))
    .map_err(|_| GovernorError::protocol("The fake Backend resource is invalid."))
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn unique_value(prefix: &str) -> String {
    static SEQUENCE: AtomicU64 = AtomicU64::new(1);
    let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_nanos());
    format!("{prefix}-{time:x}-{sequence:x}")
}

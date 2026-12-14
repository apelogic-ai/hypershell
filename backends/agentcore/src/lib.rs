pub mod admission;
pub mod approval;
pub mod aws;
pub mod connection_provisioning;
pub mod connection_recipe;
pub mod connection_store;
pub mod connection_value;
pub mod delegated_authorization;
pub mod discovery;
pub mod entry;
pub mod entry_identity;
pub mod fix_playbook;
pub mod governance_graph;
pub mod governor;
pub mod grant_source;
pub mod grant_sync;
pub mod held_run;
pub mod interceptor;
pub mod probe;
pub mod published_modules;
pub mod run_admission_report;
pub mod run_status;
pub mod run_stop;
pub mod run_token_settings;
pub mod startup;
pub mod test_run;
pub mod tool_target;
pub mod tool_verdict_report;

use hypershell_governor_core::{
    Driver,
    generated::{
        RegistrationRequestCapabilities, RegistrationRequestCapabilitiesDriver,
        RegistrationRequestCapabilitiesModelGateway,
        RegistrationRequestCapabilitiesRuntimeContainment,
    },
};

pub struct AgentCoreDriver;

impl Driver for AgentCoreDriver {
    fn capabilities(&self) -> RegistrationRequestCapabilities {
        RegistrationRequestCapabilities {
            model_gateway: Some(RegistrationRequestCapabilitiesModelGateway {
                kind: Some("runtime-gateway".to_owned()),
                spend_level: Some("none".to_owned()),
            }),
            runtime_containment: Some(RegistrationRequestCapabilitiesRuntimeContainment {
                controls: vec![serde_json::json!({
                    "kind": "managed-runtime",
                    "description": "Separates governed runs in the managed runtime."
                })],
                description: Some("Runs in a managed runtime.".to_owned()),
            }),
            supported_features: vec!["registration".to_owned()],
            // No driver version: the crate version isn't the release version.
            driver: Some(RegistrationRequestCapabilitiesDriver {
                kind: Some("agentcore".to_owned()),
                ..RegistrationRequestCapabilitiesDriver::default()
            }),
            ..RegistrationRequestCapabilities::default()
        }
    }
}

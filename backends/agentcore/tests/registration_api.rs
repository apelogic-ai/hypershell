use hypershell_agentcore::AgentCoreDriver;
use hypershell_governor_core::{Governor, GovernorConfig, HttpControlPlane};

#[tokio::test]
#[ignore = "requires a local API and PostgreSQL"]
async fn agentcore_registration_request_is_accepted_by_api() {
    let config = GovernorConfig::from_env().expect("registration environment is configured");
    let control_plane = HttpControlPlane::new(config.api_base_url())
        .expect("HTTP control plane is created");

    let registered = Governor::new(config, AgentCoreDriver, control_plane)
        .register()
        .await
        .expect("AgentCore registration succeeds");

    assert!(!registered.backend_id().is_empty());
}

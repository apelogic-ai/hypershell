use hypershell_agentcore::{
    AgentCoreDriver,
    aws::HttpLeaseClient,
    startup::{RegistrationSecret, renew_registration},
};
use hypershell_governor_core::{Governor, GovernorConfig, HttpControlPlane};

#[tokio::test]
#[ignore = "requires a local API and PostgreSQL"]
async fn agentcore_registration_and_immediate_renewal_are_accepted_by_api() {
    let config = GovernorConfig::from_env().expect("registration environment is configured");
    let api_url = config.api_base_url().to_owned();
    let control_plane =
        HttpControlPlane::new(config.api_base_url()).expect("HTTP control plane is created");

    let registered = Governor::new(config, AgentCoreDriver, control_plane)
        .register()
        .await
        .expect("AgentCore registration succeeds");

    assert!(!registered.backend_id().is_empty());

    renew_registration(
        &RegistrationSecret {
            backend_credential: registered.credential().expose().to_owned(),
            session_id: registered.session_id().to_owned(),
            lease_generation: registered.lease_generation().to_owned(),
            backend_id: registered.backend_id().to_owned(),
        },
        HttpLeaseClient::new(api_url),
    )
    .await
    .expect("immediate AgentCore renewal succeeds");
}

#[test]
fn the_agentcore_driver_names_its_kind_when_it_registers() {
    use hypershell_governor_core::Driver;
    let driver = AgentCoreDriver
        .capabilities()
        .driver
        .expect("a driver is named");
    assert_eq!(driver.kind.as_deref(), Some("agentcore"));
    assert_eq!(
        driver.version, None,
        "the crate version isn't the release version, so none is sent"
    );
}

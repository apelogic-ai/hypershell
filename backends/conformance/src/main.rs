use hypershell_governor_conformance::FakeDriver;
use hypershell_governor_core::{Governor, GovernorConfig, HttpControlPlane};

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("Governor registration failed: {error}");
        std::process::exit(1);
    }
    println!("Governor registration completed.");
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let config = GovernorConfig::from_env()?;
    let control_plane = HttpControlPlane::new(config.api_base_url())?;
    Governor::new(config, FakeDriver, control_plane)
        .register()
        .await?;
    Ok(())
}

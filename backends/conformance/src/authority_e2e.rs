use hypershell_governor_conformance::FakeDriver;
use hypershell_governor_core::{
    Governor, GovernorConfig, HttpControlPlane,
    authority::{AuthorityKeySet, AuthorityVerifier, BackendClock, SystemClock},
    generated::Money,
};
use jiff::Timestamp;
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};
use std::{
    env,
    error::Error,
    io,
    time::{Duration, SystemTime},
};

const ADMISSION_BEARER_ENV: &str = "HYPERSHELL_AUTHORITY_ADMISSION_BEARER";
const PUBLIC_KEYS_ENV: &str = "HYPERSHELL_AUTHORITY_PUBLIC_KEYS_JSON";

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("Governor authority acceptance failed: {error}");
        std::process::exit(1);
    }
    println!("Governor authority acceptance completed.");
}

async fn run() -> Result<(), Box<dyn Error>> {
    let config = GovernorConfig::from_env()?;
    let api_base_url = config.api_base_url().to_owned();
    let control_plane = HttpControlPlane::new(&api_base_url)?;
    let backend = Governor::new(config, FakeDriver, control_plane)
        .register()
        .await?;
    let admission_bearer = required_env(ADMISSION_BEARER_ENV)?;
    let keys = AuthorityKeySet::from_json(&required_env(PUBLIC_KEYS_ENV)?)?;
    let not_after = future_not_after()?;
    let client = Client::new();

    let flow_grant = admit(
        &client,
        &api_base_url,
        &admission_bearer,
        "/api/v1/authority/flow-grants",
        &format!("{}-flow", backend.backend_id()),
        json!({
            "grantId": format!("flow-{}", backend.backend_id()),
            "backendRef": { "id": backend.backend_id() },
            "workflowDigest": "sha256:acceptance-workflow",
            "principal": { "roleRef": "acceptance-role" },
            "toolsByStep": {},
            "loopBounds": {},
            "spendCap": money_value("10.00", "USD"),
            "policySequence": 1,
            "notAfter": not_after.to_string(),
        }),
    )
    .await?;
    let budget_lease = admit(
        &client,
        &api_base_url,
        &admission_bearer,
        "/api/v1/authority/budget-leases",
        &format!("{}-budget", backend.backend_id()),
        json!({
            "leaseId": format!("budget-{}", backend.backend_id()),
            "backendRef": { "id": backend.backend_id() },
            "amount": money_value("8.00", "USD"),
            "cap": money_value("10.00", "USD"),
            "notAfter": not_after.to_string(),
        }),
    )
    .await?;

    let verifier =
        AuthorityVerifier::new(keys.clone(), SystemClock, backend.backend_id().to_owned())?;
    verifier.admit_run(&flow_grant, Some(&budget_lease), &money("8.00", "USD"))?;

    let expired = match AuthorityVerifier::new(
        keys,
        FixedClock {
            unix_nanoseconds: not_after.as_nanosecond(),
        },
        backend.backend_id().to_owned(),
    )?
    .admit_run(&flow_grant, Some(&budget_lease), &money("8.00", "USD"))
    {
        Ok(_) => return Err(io::Error::other("The expired FlowGrant was admitted.").into()),
        Err(error) => error,
    };
    if !expired.is_expired() {
        return Err(io::Error::other("The expired FlowGrant was not refused.").into());
    }

    let missing_lease = match verifier.admit_run(&flow_grant, None, &money("8.00", "USD")) {
        Ok(_) => {
            return Err(io::Error::other("The Run without a BudgetLease was admitted.").into());
        }
        Err(error) => error,
    };
    if !missing_lease.is_budget() {
        return Err(io::Error::other("The missing BudgetLease was not refused.").into());
    }

    let over_cap =
        match verifier.admit_run(&flow_grant, Some(&budget_lease), &money("11.00", "USD")) {
            Ok(_) => return Err(io::Error::other("The over-budget Run was admitted.").into()),
            Err(error) => error,
        };
    if !over_cap.is_budget() {
        return Err(io::Error::other("The over-budget Run was not refused.").into());
    }
    Ok(())
}

async fn admit(
    client: &Client,
    api_base_url: &str,
    admission_bearer: &str,
    path: &str,
    idempotency_key: &str,
    body: Value,
) -> Result<Value, Box<dyn Error>> {
    let response = client
        .post(format!("{api_base_url}{path}"))
        .bearer_auth(admission_bearer)
        .header("idempotency-key", idempotency_key)
        .json(&body)
        .send()
        .await?;
    if response.status() != StatusCode::CREATED {
        return Err(io::Error::other(format!(
            "Authority admission returned HTTP {}.",
            response.status().as_u16()
        ))
        .into());
    }
    Ok(response.json().await?)
}

fn required_env(name: &str) -> Result<String, io::Error> {
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| io::Error::other(format!("{name} is not configured.")))
}

fn future_not_after() -> Result<Timestamp, Box<dyn Error>> {
    let value = SystemTime::now()
        .checked_add(Duration::from_secs(600))
        .ok_or_else(|| io::Error::other("The authority expiry could not be calculated."))?;
    Ok(Timestamp::try_from(value)?)
}

fn money_value(amount: &str, currency: &str) -> Value {
    json!({ "amount": amount, "currency": currency })
}

fn money(amount: &str, currency: &str) -> Money {
    Money {
        amount: amount.to_owned(),
        currency: currency.to_owned(),
    }
}

#[derive(Clone, Copy)]
struct FixedClock {
    unix_nanoseconds: i128,
}

impl BackendClock for FixedClock {
    fn unix_nanoseconds(&self) -> i128 {
        self.unix_nanoseconds
    }
}

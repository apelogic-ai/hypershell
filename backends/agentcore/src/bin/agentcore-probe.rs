use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
};
use hypershell_agentcore::probe::{
    Probe, ProbeConfig, ProbeInput, ReqwestGateway, run_token_from_headers,
    runtime_handoff_evidence,
};
use serde_json::{Value, json};
use std::{env, io, sync::Arc};

#[tokio::main]
async fn main() -> Result<(), io::Error> {
    let config = ProbeConfig::from_env().map_err(io::Error::other)?;
    let gateway = ReqwestGateway::new(config.gateway_url());
    let app = Router::new()
        .route("/ping", get(ping))
        .route("/invocations", post(invoke))
        .with_state(Arc::new(Probe::new(config, gateway)));
    let port = env::var("PORT").unwrap_or_else(|_| "8080".to_owned());
    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}"))
        .await
        .map_err(io::Error::other)?;
    axum::serve(listener, app).await.map_err(io::Error::other)
}

async fn ping() -> Json<Value> {
    Json(json!({ "status": "Healthy" }))
}

async fn invoke(
    State(probe): State<Arc<Probe<ReqwestGateway>>>,
    headers: HeaderMap,
    Json(input): Json<ProbeInput>,
) -> impl IntoResponse {
    eprintln!("{}", runtime_handoff_evidence(&headers));
    let token = run_token_from_headers(&headers);
    match probe.run(token, input).await {
        Ok(batch) => (StatusCode::OK, Json(batch)),
        Err(error) => {
            eprintln!("{}", error.diagnostic());
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": error.to_string() })),
            )
        }
    }
}

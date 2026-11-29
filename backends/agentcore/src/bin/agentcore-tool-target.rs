use hypershell_agentcore::tool_target::execute;
use lambda_runtime::{Error, LambdaEvent, service_fn};
use serde_json::Value;

#[tokio::main]
async fn main() -> Result<(), Error> {
    lambda_runtime::run(service_fn(handler)).await
}

async fn handler(event: LambdaEvent<Value>) -> Result<Value, Error> {
    let custom = event
        .context
        .client_context
        .as_ref()
        .map(|context| &context.custom)
        .cloned()
        .unwrap_or_default();
    let invocation = execute(event.payload, &custom)?;
    println!("{}", serde_json::to_string(&invocation.log)?);
    Ok(invocation.result)
}

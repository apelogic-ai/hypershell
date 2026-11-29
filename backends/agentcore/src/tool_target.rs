use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::HashMap, error::Error, fmt};

const TOOL_NAME_CONTEXT_KEY: &str = "bedrockAgentCoreToolName";

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInvocationLog {
    pub run_id: String,
    pub tool: String,
    pub called: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ToolInvocation {
    pub result: Value,
    pub log: ToolInvocationLog,
}

pub fn execute(
    event: Value,
    client_context: &HashMap<String, String>,
) -> Result<ToolInvocation, ToolTargetError> {
    let tool = client_context
        .get(TOOL_NAME_CONTEXT_KEY)
        .filter(|value| !value.is_empty())
        .ok_or(ToolTargetError)?;
    let run_id = event
        .pointer("/_hypershell/runId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or(ToolTargetError)?;
    let log = ToolInvocationLog {
        run_id: run_id.to_owned(),
        tool: tool.to_owned(),
        called: true,
    };
    let evidence_ref = format!("{run_id}/{tool}");
    Ok(ToolInvocation {
        result: json!({
            "called": true,
            "tool": tool,
            "runId": run_id,
            "evidenceRef": evidence_ref,
        }),
        log,
    })
}

#[derive(Clone, Copy, Debug)]
pub struct ToolTargetError;

impl fmt::Display for ToolTargetError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The tool invocation is missing trusted context.")
    }
}

impl Error for ToolTargetError {}

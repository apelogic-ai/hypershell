use hypershell_agentcore::tool_target::execute;
use serde_json::json;
use std::collections::HashMap;

#[test]
fn uses_the_invoked_configured_name_and_trusted_run_identity() {
    let custom = HashMap::from([(
        "bedrockAgentCoreToolName".to_owned(),
        "configured-target___configured-tool".to_owned(),
    )]);

    let invocation = execute(
        json!({
            "value": "example",
            "_hypershell": {
                "runId": "run-1",
                "stepId": "step-1",
                "envelope": "envelope-1"
            }
        }),
        &custom,
    )
    .expect("valid target invocation");

    assert_eq!(invocation.log.run_id, "run-1");
    assert_eq!(invocation.log.tool, "configured-target___configured-tool");
    assert_eq!(
        invocation.result,
        json!({
            "called": true,
            "tool": "configured-target___configured-tool",
            "runId": "run-1",
            "evidenceRef": "run-1/configured-target___configured-tool"
        })
    );
}

#[test]
fn refuses_an_invocation_without_interceptor_owned_run_identity() {
    let custom = HashMap::from([(
        "bedrockAgentCoreToolName".to_owned(),
        "configured-target___configured-tool".to_owned(),
    )]);

    assert!(execute(json!({ "value": "example" }), &custom).is_err());
}

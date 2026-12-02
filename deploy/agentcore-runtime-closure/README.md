# AgentCore Runtime closure

This Terraform module attaches the Runtime resource policy that admits only an
entry Gateway role. The Runtime stays IAM-authenticated so that role can invoke
it. The module also exposes the custom run-token header that the Runtime owner
must allow through to the agent.

Use the module from the same Terraform configuration that owns the Runtime.
Keeping the resource policy and request-header allowlist in the Runtime owner's
IaC ensures its next apply preserves the complete closure instead of removing
an out-of-band change. The full install's `runtime_closure_configuration`
output provides both values shown below.

AgentCore documents that the
[`X-Amzn-Bedrock-AgentCore-Runtime-Custom-` prefix is allowed through a Runtime](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-header-allowlist.html#runtime-header-restrictions)
and that
[an interceptor-provided header overrides the caller's value but still needs the target allowlist](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-headers.html#gateway-headers-interceptor-propagation).

```hcl
module "runtime_closure" {
  source = "./deploy/agentcore-runtime-closure"

  runtime_arn            = aws_bedrockagentcore_agent_runtime.example.agent_runtime_arn
  entry_gateway_role_arn = var.entry_gateway_role_arn
}

resource "aws_bedrockagentcore_agent_runtime" "example" {
  # The IAM-authenticated Runtime's other settings remain here.

  request_header_configuration {
    request_header_allowlist = module.runtime_closure.request_header_allowlist
  }
}
```

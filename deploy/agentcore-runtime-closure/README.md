# AgentCore Runtime closure

This Terraform module attaches the Runtime resource policy that admits only an
entry Gateway role. It also exposes the matching JWT authorizer values for the
customer-owned `aws_bedrockagentcore_agent_runtime` resource.

Use the module from the same Terraform configuration that owns the Runtime.
Apply the same authorizer values to this module and the Runtime's
`custom_jwt_authorizer` block. Keeping both changes in the Runtime owner's IaC
ensures its next apply preserves the complete closure instead of removing an
out-of-band change. The full install's `runtime_closure_configuration` output
provides the entry role and authorizer values shown below.

```hcl
locals {
  runtime_authorizer = {
    discovery_url = var.discovery_url
    audience      = var.runtime_audience
  }
}

module "runtime_closure" {
  source = "./deploy/agentcore-runtime-closure"

  runtime_arn           = aws_bedrockagentcore_agent_runtime.example.agent_runtime_arn
  entry_gateway_role_arn = var.entry_gateway_role_arn
  jwt_authorizer        = local.runtime_authorizer
}

resource "aws_bedrockagentcore_agent_runtime" "example" {
  # Customer-owned Runtime settings remain here.

  authorizer_configuration {
    custom_jwt_authorizer {
      discovery_url    = local.runtime_authorizer.discovery_url
      allowed_audience = [local.runtime_authorizer.audience]
    }
  }
}
```

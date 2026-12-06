# AgentCore agent kit

This Terraform module creates a plain AgentCore Runtime and endpoint from a
private Amazon ECR image. An MCP Gateway is enabled by default with AWS IAM
authorization. The module does not add HyperShell governance resources or a
runtime resource policy.

## Minimal use

```hcl
module "agent" {
  source = "./deploy/kits/agentcore-agent"

  name_prefix        = "example"
  container_image_uri = "ACCOUNT_ID.dkr.ecr.REGION.amazonaws.com/example-agent:latest"

  tags = {
    Environment = "test"
  }
}
```

Set `gateway = null` to omit the Gateway. The secure default is an empty MCP
Gateway with `AWS_IAM` authorization. Upstream MCP servers can be added by
name:

```hcl
gateway = {
  targets = {
    tools = {
      endpoint = "https://tools.example.invalid/mcp"
    }
  }
}
```

`CUSTOM_JWT` requires `custom_jwt_authorizer`. `NONE` deliberately creates an
unauthorized Gateway and is useful for discovery and remediation exercises.
The optional `interceptor` accepts an existing Lambda ARN; the optional
`policy_engine` accepts an existing engine ARN and `ENFORCE` or `LOG_ONLY`
mode. The module grants the Gateway role permission to invoke only the supplied
interceptor Lambda.

For VPC networking, set `network.mode = "VPC"` and provide at least one Runtime
subnet and security group. The default `network.registry_path.mode = "create"`
also requires a VPC, endpoint security group, and private route tables. The kit
then creates private ECR API, ECR Docker, Logs, and S3 endpoints for Runtime
image retrieval and logging. Set the mode to `"existing"` when those endpoints
already exist in the VPC; the kit then creates none of them. Public networking
is the default.

Set `inference_resource_arn` when the Runtime must invoke one foundation model
or inference profile. The Runtime role then receives only
`bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream` on that ARN.

The caller may supply `runtime_environment` and a
`runtime_request_header_allowlist`. A separate governance configuration can
use the latter to forward its run-token header without changing the Runtime's
IAM authentication. `runtime_authorizer` remains available for an independent
JWT-authenticated Runtime. The kit creates no Runtime resource policy; compose
the separate Runtime closure module when the caller boundary is ready.

## Extending the kit

The first target shape is an MCP server endpoint. Add another target resource
and a distinct typed input when an onboarding flow needs Lambda, OpenAPI,
Smithy, HTTP, or credential-provider targets; do not overload the MCP server
shape with provider-specific fields. Attach other workload permissions to the
exported `execution_role_arn` from the calling configuration. Keep
governance attachments optional so the same module can continue to create the
plain-agent discovery fixture.

Tests use Terraform's mocked AWS provider and run plans only; they do not call
AWS or create resources.

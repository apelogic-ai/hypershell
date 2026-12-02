mock_provider "aws" {
  override_during = plan

  override_resource {
    target = module.agent.aws_bedrockagentcore_agent_runtime.agent
    values = {
      agent_runtime_arn = "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/example"
      agent_runtime_id  = "runtime-example"
    }
  }
}

variables {
  name_prefix            = "example"
  container_image_uri    = "123456789012.dkr.ecr.us-east-2.amazonaws.com/example-agent:fixture"
  inference_resource_arn = "arn:aws:bedrock:us-east-2::foundation-model/example-model"
}

run "starts_as_a_plain_kit_owned_runtime" {
  command = plan

  assert {
    condition     = output.runtime_arn == module.agent.runtime_arn
    error_message = "The composition must expose the kit-owned Runtime ARN."
  }

  assert {
    condition     = output.governance_applied == false
    error_message = "The discovery posture must not close the Runtime before the backend exists."
  }
}

run "adds_the_external_closure_without_changing_runtime_ownership" {
  command = plan

  variables {
    runtime_environment = {
      HYPERSHELL_GATEWAY_URL = "https://gateway.example.invalid"
    }
    governance = {
      entry_gateway_role_arn = "arn:aws:iam::123456789012:role/example-entry"
      jwt_authorizer = {
        discovery_url = "https://issuer.example.invalid/.well-known/openid-configuration"
        audience      = "example-runtime"
      }
    }
  }

  assert {
    condition = (
      output.governance_applied == true &&
      module.runtime_closure[0].authorizer_configuration.discovery_url == var.governance.jwt_authorizer.discovery_url
    )
    error_message = "The governed stage must apply the separate closure module to the kit-owned Runtime."
  }
}

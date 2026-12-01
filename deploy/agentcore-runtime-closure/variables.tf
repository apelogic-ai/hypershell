variable "runtime_arn" {
  description = "ARN of the existing AgentCore Runtime to close to the entry Gateway."
  type        = string

  validation {
    condition     = can(regex("^arn:[^:]+:bedrock-agentcore:[^:]+:[^:]+:runtime/[^/]+$", var.runtime_arn))
    error_message = "runtime_arn must be an AgentCore Runtime ARN."
  }
}

variable "entry_gateway_role_arn" {
  description = "IAM role ARN used by the governed entry Gateway."
  type        = string

  validation {
    condition     = can(regex("^arn:[^:]+:iam::[^:]+:role/.+$", var.entry_gateway_role_arn))
    error_message = "entry_gateway_role_arn must be an IAM role ARN."
  }
}

variable "jwt_authorizer" {
  description = "In-account issuer settings to place on the customer's Runtime definition."
  type = object({
    discovery_url = string
    audience      = string
  })

  validation {
    condition = (
      can(regex("^https://", var.jwt_authorizer.discovery_url)) &&
      trimspace(var.jwt_authorizer.audience) != ""
    )
    error_message = "jwt_authorizer requires an HTTPS discovery URL and non-empty audience."
  }
}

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

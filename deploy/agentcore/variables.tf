variable "aws_region" {
  description = "AWS Region for the AgentCore resources."
  type        = string
}

variable "names" {
  description = "Names for every resource created by this module."
  type = object({
    gateway               = string
    gateway_role          = string
    gateway_policy        = string
    gateway_target        = string
    runtime               = string
    runtime_role          = string
    runtime_policy        = string
    interceptor_function  = string
    interceptor_role      = string
    interceptor_policy    = string
    interceptor_log_group = string
    governor_function     = string
    governor_role         = string
    governor_policy       = string
    governor_log_group    = string
    tool_function         = string
    tool_role             = string
    tool_policy           = string
    tool_log_group        = string
  })

}

variable "interceptor_artifact" {
  description = "Signed ZIP deployment package for the Rust Gateway interceptor."
  type = object({
    filename                = string
    source_code_hash        = string
    code_signing_config_arn = string
    handler                 = string
    runtime                 = string
  })

  validation {
    condition = alltrue([
      trimspace(var.interceptor_artifact.filename) != "",
      trimspace(var.interceptor_artifact.source_code_hash) != "",
      trimspace(var.interceptor_artifact.code_signing_config_arn) != "",
    ])
    error_message = "The interceptor artifact must include a ZIP path, source hash, and code-signing configuration ARN."
  }
}

variable "governor_artifact" {
  description = "ZIP deployment package for the Rust durable Governor."
  type = object({
    filename         = string
    source_code_hash = string
    handler          = string
    runtime          = string
  })
}

variable "tool_artifact" {
  description = "ZIP deployment package and Lambda runtime contract for the minimal tool target."
  type = object({
    filename         = string
    source_code_hash = string
    handler          = string
    runtime          = string
    architecture     = string
  })
}

variable "durable_execution" {
  description = "Durable execution settings passed directly to Lambda."
  type = object({
    execution_timeout = number
    retention_period  = number
  })
}

variable "runtime" {
  description = "AgentCore Runtime artifact and least-privilege resource scopes."
  type = object({
    container_uri      = string
    ecr_repository_arn = string
    model_arns         = list(string)
  })
}

variable "governor_invoke_runtime" {
  description = "Whether the Governor handler contract requires AgentCore Runtime invocation."
  type        = bool
  default     = false
}

variable "gateway_authorizer_type" {
  description = "Inbound authorizer selected for the MCP Gateway."
  type        = string
}

variable "runtime_server_protocol" {
  description = "Protocol served by the agent in AgentCore Runtime."
  type        = string
  default     = "HTTP"

}

variable "tools" {
  description = "Non-empty list of tool definitions exposed by the Gateway target."
  type = list(object({
    name        = string
    description = string
    input_properties = list(object({
      name        = string
      type        = string
      description = string
      required    = bool
    }))
  }))

  validation {
    condition     = length(var.tools) > 0
    error_message = "tools must contain at least one definition."
  }

  validation {
    condition     = length(distinct([for tool in var.tools : tool.name])) == length(var.tools)
    error_message = "Tool names must be unique."
  }

}

variable "policy_engine" {
  description = "Optional existing AgentCore Policy engine attachment."
  type = object({
    arn  = string
    mode = string
  })
  default  = null
  nullable = true

  validation {
    condition = var.policy_engine == null || (
      trimspace(var.policy_engine.arn) != "" &&
      contains(["ENFORCE", "LOG_ONLY"], var.policy_engine.mode)
    )
    error_message = "policy_engine must be null or contain an ARN and mode ENFORCE or LOG_ONLY."
  }
}

variable "gateway_pass_request_headers" {
  description = "Whether the Gateway passes request headers to the REQUEST interceptor."
  type        = bool
  default     = false
}

variable "interceptor_environment" {
  description = "Environment values required by the interceptor handler contract."
  type        = map(string)
  default     = {}
}

variable "governor_environment" {
  description = "Environment values required by the Governor handler contract."
  type        = map(string)
  default     = {}
}

variable "tool_environment" {
  description = "Environment values required by the tool target handler contract."
  type        = map(string)
  default     = {}
}

variable "runtime_environment" {
  description = "Environment values required by the Runtime agent contract."
  type        = map(string)
  default     = {}
}

variable "tags" {
  description = "Tags applied to taggable resources."
  type        = map(string)
  default     = {}
}

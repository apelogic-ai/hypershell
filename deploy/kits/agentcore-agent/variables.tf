variable "name_prefix" {
  description = "Prefix used to derive the names of resources created by the module."
  type        = string

  validation {
    condition = (
      length(var.name_prefix) <= 39 &&
      can(regex("^[A-Za-z]([A-Za-z0-9]|_[A-Za-z0-9])*$", var.name_prefix))
    )
    error_message = "name_prefix must begin with a letter, contain letters, digits, or single interior underscores, and have at most 39 characters so its derived Runtime and endpoint names are valid."
  }
}

variable "tags" {
  description = "Tags applied to taggable resources."
  type        = map(string)
  default     = {}
}

variable "container_image_uri" {
  description = "Private Amazon ECR image URI for the agent runtime container."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}\\.dkr\\.ecr\\.[a-z0-9-]+\\.amazonaws\\.com(\\.cn)?/[A-Za-z0-9._/-]+(:[^@/]+|@sha256:[0-9A-Fa-f]{64})$", var.container_image_uri))
    error_message = "container_image_uri must be a tagged or digest-pinned private Amazon ECR image URI."
  }
}

variable "runtime_authorizer" {
  description = "Optional JWT settings supplied by an external governance layer for this kit-owned Runtime."
  type = object({
    discovery_url = string
    audience      = string
  })
  default  = null
  nullable = true

  validation {
    condition = var.runtime_authorizer == null || (
      can(regex("^https://", var.runtime_authorizer.discovery_url)) &&
      trimspace(var.runtime_authorizer.audience) != ""
    )
    error_message = "runtime_authorizer requires an HTTPS discovery URL and non-empty audience."
  }
}

variable "runtime_request_header_allowlist" {
  description = "Optional request headers forwarded through the Runtime to the agent."
  type        = set(string)
  default     = []

  validation {
    condition     = alltrue([for header in var.runtime_request_header_allowlist : trimspace(header) != ""])
    error_message = "runtime_request_header_allowlist must not contain empty header names."
  }
}

variable "runtime_environment" {
  description = "Environment variables supplied to the kit-owned Runtime."
  type        = map(string)
  default     = {}
  sensitive   = true
}

variable "inference_resource_arn" {
  description = "Optional foundation model or inference profile ARN the Runtime may invoke."
  type        = string
  default     = null
  nullable    = true
}

variable "network" {
  description = "Runtime network mode and the VPC coordinates required when mode is VPC."
  type = object({
    mode               = optional(string, "PUBLIC")
    subnet_ids         = optional(set(string), [])
    security_group_ids = optional(set(string), [])
    registry_path = optional(object({
      mode                        = optional(string, "create")
      vpc_id                      = optional(string, "")
      endpoint_security_group_ids = optional(set(string), [])
      route_table_ids             = optional(set(string), [])
    }), {})
  })
  default = {}

  validation {
    condition = (
      var.network.mode == "PUBLIC" ||
      var.network.mode == "VPC"
    )
    error_message = "network.mode must be PUBLIC or VPC."
  }

  validation {
    condition     = contains(["create", "existing"], var.network.registry_path.mode)
    error_message = "network.registry_path.mode must be create or existing."
  }

  validation {
    condition = (
      var.network.mode == "PUBLIC" ?
      length(var.network.subnet_ids) == 0 &&
      length(var.network.security_group_ids) == 0 &&
      trimspace(var.network.registry_path.vpc_id) == "" &&
      length(var.network.registry_path.endpoint_security_group_ids) == 0 &&
      length(var.network.registry_path.route_table_ids) == 0 :
      length(var.network.subnet_ids) > 0 &&
      length(var.network.security_group_ids) > 0 &&
      (
        var.network.registry_path.mode == "existing" ||
        (
          trimspace(var.network.registry_path.vpc_id) != "" &&
          length(var.network.registry_path.endpoint_security_group_ids) > 0 &&
          length(var.network.registry_path.route_table_ids) > 0
        )
      )
    )
    error_message = "PUBLIC mode must omit VPC coordinates; VPC mode requires Runtime coordinates and create-mode registry coordinates."
  }
}

variable "gateway" {
  description = "Optional MCP gateway, its upstream MCP server targets, and optional governance attachments."
  type = object({
    authorizer_type = optional(string, "AWS_IAM")
    custom_jwt_authorizer = optional(object({
      discovery_url     = string
      allowed_audiences = optional(set(string), [])
      allowed_clients   = optional(set(string), [])
      allowed_scopes    = optional(set(string), [])
    }))
    targets = optional(map(object({
      endpoint = string
    })), {})
    interceptor = optional(object({
      lambda_arn           = string
      interception_points  = optional(set(string), ["REQUEST"])
      pass_request_headers = optional(bool, false)
    }))
    policy_engine = optional(object({
      arn  = string
      mode = string
    }))
  })
  default  = {}
  nullable = true

  validation {
    condition = var.gateway == null || contains(
      ["AWS_IAM", "CUSTOM_JWT", "NONE"],
      var.gateway.authorizer_type,
    )
    error_message = "gateway.authorizer_type must be AWS_IAM, CUSTOM_JWT, or NONE."
  }

  validation {
    condition = var.gateway == null || (
      var.gateway.authorizer_type == "CUSTOM_JWT" ?
      var.gateway.custom_jwt_authorizer != null && trimspace(var.gateway.custom_jwt_authorizer.discovery_url) != "" :
      var.gateway.custom_jwt_authorizer == null
    )
    error_message = "CUSTOM_JWT requires custom_jwt_authorizer; other authorizer types must omit it."
  }

  validation {
    condition = var.gateway == null || var.gateway.interceptor == null || (
      trimspace(var.gateway.interceptor.lambda_arn) != "" &&
      length(var.gateway.interceptor.interception_points) > 0 &&
      alltrue([
        for point in var.gateway.interceptor.interception_points :
        contains(["REQUEST", "RESPONSE"], point)
      ])
    )
    error_message = "gateway.interceptor must include a Lambda ARN and at least one REQUEST or RESPONSE interception point."
  }

  validation {
    condition = var.gateway == null || var.gateway.policy_engine == null || (
      trimspace(var.gateway.policy_engine.arn) != "" &&
      contains(["ENFORCE", "LOG_ONLY"], var.gateway.policy_engine.mode)
    )
    error_message = "gateway.policy_engine must include an ARN and mode ENFORCE or LOG_ONLY."
  }
}

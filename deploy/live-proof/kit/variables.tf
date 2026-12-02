variable "name_prefix" {
  description = "Prefix passed to the agent kit."
  type        = string
}

variable "container_image_uri" {
  description = "Private image URI passed to the agent kit."
  type        = string
}

variable "inference_resource_arn" {
  description = "Foundation model or inference profile ARN the proof Runtime may invoke."
  type        = string
}

variable "network" {
  description = "Runtime network settings passed to the agent kit."
  type        = any
  default     = {}
}

variable "gateway" {
  description = "Optional tool Gateway settings passed to the agent kit."
  type        = any
  default     = {}
  nullable    = true
}

variable "tags" {
  description = "Tags passed to the agent kit."
  type        = map(string)
  default     = {}
}

variable "runtime_environment" {
  description = "Environment variables passed to the kit-owned Runtime."
  type        = map(string)
  default     = {}
  sensitive   = true
}

variable "governance" {
  description = "Optional closure handoff from the full governed backend."
  type = object({
    entry_gateway_role_arn = string
    jwt_authorizer = object({
      discovery_url = string
      audience      = string
    })
  })
  default  = null
  nullable = true
}

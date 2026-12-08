variable "aws_region" {
  description = "AWS Region for Governor registration."
  type        = string
}

variable "name_prefix" {
  description = "Prefix for every default resource name and for the credential secret's name (<prefix>/governor-credential)."
  type        = string
  default     = "hypershell"
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,31}$", var.name_prefix))
    error_message = "name_prefix must be 1 to 32 characters: lowercase letters, digits and hyphens, starting with a letter."
  }
}

variable "names" {
  description = "Names for the temporary registration resources. Each one defaults to <name_prefix>-governor-registration."
  type = object({
    function  = optional(string)
    role      = optional(string)
    policy    = optional(string)
    log_group = optional(string)
  })
  default  = {}
  nullable = false
}

variable "governor_artifact" {
  description = "ZIP deployment package for the Governor registration handler."
  type = object({
    filename         = string
    source_code_hash = string
    handler          = string
    runtime          = string
  })
}

variable "functions" {
  description = "Lambda memory and timeout settings for Governor registration."
  type = object({
    governor_bootstrap = object({
      memory_mb = number
      timeout   = number
    })
  })
  default = {
    governor_bootstrap = {
      memory_mb = 512
      timeout   = 30
    }
  }

  validation {
    condition = alltrue([
      for function in [var.functions.governor_bootstrap] :
      function.memory_mb >= 128 && function.memory_mb <= 10240 && floor(function.memory_mb) == function.memory_mb &&
      function.timeout >= 1 && function.timeout <= 900 && floor(function.timeout) == function.timeout
    ])
    error_message = "Function memory must be a whole number from 128 through 10240 MB, and timeout must be a whole number from 1 through 900 seconds."
  }
}

variable "registration" {
  description = "Non-secret registration coordinates."
  type = object({
    api_url          = string
    backend_identity = optional(string)
  })
}

variable "governor_credential_secret" {
  description = "Existing secret containing the one-use enrollment token, and an optional customer key. Without secret_arn, the secret named <name_prefix>/governor-credential is used; create it first, because if it does not exist the plan stops with the AWS provider's secret lookup error, which names the missing secret."
  type = object({
    secret_arn  = optional(string)
    kms_key_arn = optional(string)
  })
  default  = {}
  nullable = false
}

variable "tags" {
  description = "Tags applied to taggable resources."
  type        = map(string)
  default     = {}
}

variable "aws_region" {
  description = "AWS Region for Governor registration."
  type        = string
}

variable "names" {
  description = "Names for the temporary registration resources."
  type = object({
    function  = string
    role      = string
    policy    = string
    log_group = string
  })
}

variable "governor_artifact" {
  description = "ZIP deployment package for the Governor registration handler, built locally. Set this or governor_package."
  type = object({
    filename         = string
    source_code_hash = string
    handler          = string
    runtime          = string
  })
  default = null
}

variable "governor_package" {
  description = "Published Governor package to download by release version and check against its SHA-256 (hex). Set this or governor_artifact."
  type = object({
    version = string
    sha256  = string
  })
  default = null

  validation {
    condition     = (var.governor_package == null) != (var.governor_artifact == null)
    error_message = "Set exactly one of governor_package or governor_artifact."
  }

  validation {
    condition = var.governor_package == null || (
      can(regex("^v[0-9]+\\.[0-9]+\\.[0-9]+$", var.governor_package.version)) &&
      can(regex("^[0-9a-f]{64}$", var.governor_package.sha256))
    )
    error_message = "governor_package needs a release version such as v1.2.3 and a 64-character lowercase hexadecimal sha256."
  }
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
    backend_identity = string
  })
}

variable "governor_credential_secret" {
  description = "Existing secret containing the one-use enrollment token and optional customer key."
  type = object({
    secret_arn  = string
    kms_key_arn = optional(string)
  })
}

variable "tags" {
  description = "Tags applied to taggable resources."
  type        = map(string)
  default     = {}
}

variable "aws_region" {
  description = "AWS Region for the API resources."
  type        = string
}

variable "container_image_uri" {
  description = "Immutable API container image URI."
  type        = string

  validation {
    condition     = trimspace(var.container_image_uri) != ""
    error_message = "container_image_uri must not be empty."
  }
}

variable "names" {
  description = "Names for every resource created by this module."
  type = object({
    function                = string
    role                    = string
    policy                  = string
    log_group               = string
    database                = string
    database_subnet_group   = string
    lambda_security_group   = string
    database_security_group = string
  })
}

variable "network" {
  description = "Existing VPC, private subnets, and their explicit outbound HTTPS path. This module creates no NAT gateway or route."
  type = object({
    vpc_id             = string
    private_subnet_ids = list(string)
    egress_path        = string
  })

  validation {
    condition = (
      trimspace(var.network.vpc_id) != "" &&
      length(var.network.private_subnet_ids) >= 2 &&
      alltrue([for subnet_id in var.network.private_subnet_ids : trimspace(subnet_id) != ""]) &&
      trimspace(var.network.egress_path) != ""
    )
    error_message = "network must include a VPC, at least two private subnets, and a description of their existing outbound HTTPS path."
  }
}

variable "database_name" {
  description = "Initial PostgreSQL database name."
  type        = string
}

variable "database_username" {
  description = "PostgreSQL master username whose password is managed by RDS."
  type        = string
}

variable "database" {
  description = "Small PostgreSQL instance settings."
  type = object({
    engine_version        = string
    instance_class        = string
    allocated_storage     = number
    max_allocated_storage = number
    backup_retention_days = number
    deletion_protection   = bool
    skip_final_snapshot   = bool
  })
  default = {
    engine_version        = "18.1"
    instance_class        = "db.t4g.micro"
    allocated_storage     = 20
    max_allocated_storage = 100
    backup_retention_days = 7
    deletion_protection   = true
    skip_final_snapshot   = false
  }
}

variable "function" {
  description = "Lambda container sizing and architecture."
  type = object({
    architecture = string
    memory_mb    = number
    timeout      = number
  })
  default = {
    architecture = "arm64"
    memory_mb    = 512
    timeout      = 30
  }
}

variable "signing_secrets" {
  description = "Existing Secrets Manager signing keys and optional customer-managed keys."
  type = object({
    authority_secret_arn = string
    run_token_secret_arn = string
    kms_key_arns         = optional(list(string), [])
  })
}

variable "runtime" {
  description = "Non-secret API runtime settings."
  type = object({
    authority_admission_bearer_sha256 = string
    authority_key_id                  = string
    authority_freshness_seconds       = number
    governor_lease_seconds            = number
    github_oidc_issuer                = string
    github_oidc_audience              = string
    run_token_key_id                  = string
    run_token_audience                = string
    run_token_valid_seconds           = number
  })

  validation {
    condition = (
      length(regexall("^[0-9a-f]{64}$", var.runtime.authority_admission_bearer_sha256)) == 1 &&
      var.runtime.authority_freshness_seconds > 0 &&
      var.runtime.governor_lease_seconds > 0 &&
      var.runtime.run_token_valid_seconds > 0 &&
      alltrue([
        for value in [
          var.runtime.authority_key_id,
          var.runtime.github_oidc_issuer,
          var.runtime.github_oidc_audience,
          var.runtime.run_token_key_id,
          var.runtime.run_token_audience,
        ] : trimspace(value) != ""
      ])
    )
    error_message = "runtime must contain non-empty identifiers and positive durations, plus a lowercase SHA-256 admission digest."
  }
}

variable "tags" {
  description = "Tags applied to taggable resources."
  type        = map(string)
  default     = {}
}

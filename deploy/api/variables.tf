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

variable "database_driver" {
  description = "Database connection used by the API runtime."
  type        = string
  default     = "node-postgres"

  validation {
    condition     = contains(["node-postgres", "aws-data-api"], var.database_driver)
    error_message = "database_driver must be node-postgres or aws-data-api."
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
    enrollment_function     = string
    enrollment_role         = string
    enrollment_policy       = string
    enrollment_log_group    = string
  })
}

variable "network" {
  description = "Existing VPC, optional existing private subnets, and outbound HTTPS path for node-postgres."
  type = object({
    vpc_id             = string
    private_subnet_ids = optional(list(string), [])
    egress_path        = string
  })
  default = null

  validation {
    condition = var.network == null ? var.database_driver == "aws-data-api" : (
      trimspace(var.network.vpc_id) != "" &&
      (length(var.network.private_subnet_ids) == 0 || length(var.network.private_subnet_ids) >= 2) &&
      alltrue([for subnet_id in var.network.private_subnet_ids : trimspace(subnet_id) != ""]) &&
      trimspace(var.network.egress_path) != ""
    )
    error_message = "network must include a VPC, zero or at least two private subnets, and a description of the outbound HTTPS path."
  }
}

variable "managed_egress" {
  description = "Optional managed NAT path built from one existing public subnet and exactly two new private subnets."
  type = object({
    public_subnet_id = string
    eip_name         = string
    nat_gateway_name = string
    route_table_name = string
    private_subnets = list(object({
      name              = string
      availability_zone = string
      cidr_block        = string
    }))
  })
  default = null

  validation {
    condition = var.managed_egress == null ? true : (
      var.database_driver == "node-postgres" &&
      var.network != null &&
      trimspace(var.managed_egress.public_subnet_id) != "" &&
      trimspace(var.managed_egress.eip_name) != "" &&
      trimspace(var.managed_egress.nat_gateway_name) != "" &&
      trimspace(var.managed_egress.route_table_name) != "" &&
      length(var.managed_egress.private_subnets) == 2 &&
      alltrue([
        for subnet in var.managed_egress.private_subnets :
        trimspace(subnet.name) != "" &&
        trimspace(subnet.availability_zone) != "" &&
        can(cidrhost(subnet.cidr_block, 0))
      ]) &&
      length(distinct([for subnet in var.managed_egress.private_subnets : subnet.name])) == 2 &&
      length(distinct([for subnet in var.managed_egress.private_subnets : subnet.availability_zone])) == 2 &&
      length(distinct([for subnet in var.managed_egress.private_subnets : subnet.cidr_block])) == 2
    )
    error_message = "managed_egress must name one public subnet and exactly two uniquely named private subnet CIDRs in different availability zones."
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

variable "database_credential_kms_key_arn" {
  description = "Optional customer-managed key for the RDS-managed database credential secret."
  type        = string
  default     = null

  validation {
    condition     = var.database_credential_kms_key_arn == null || trimspace(var.database_credential_kms_key_arn) != ""
    error_message = "database_credential_kms_key_arn must be null or a non-empty ARN."
  }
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

variable "data_api_database" {
  description = "Aurora Serverless v2 settings used only by the Data API option."
  type = object({
    engine_version        = string
    min_capacity          = number
    max_capacity          = number
    auto_pause_seconds    = number
    backup_retention_days = number
    deletion_protection   = bool
    skip_final_snapshot   = bool
  })
  default = {
    engine_version        = "16.15"
    min_capacity          = 0
    max_capacity          = 1
    auto_pause_seconds    = 300
    backup_retention_days = 7
    deletion_protection   = true
    skip_final_snapshot   = false
  }

  validation {
    condition = (
      trimspace(var.data_api_database.engine_version) != "" &&
      var.data_api_database.min_capacity >= 0 &&
      var.data_api_database.max_capacity >= var.data_api_database.min_capacity &&
      var.data_api_database.auto_pause_seconds >= 300 &&
      var.data_api_database.backup_retention_days >= 1
    )
    error_message = "data_api_database must set an engine, ordered capacities, at least 300 seconds before auto-pause, and at least one backup day."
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

variable "log_retention_days" {
  description = "CloudWatch Logs retention in days for both Lambda functions; zero preserves logs indefinitely."
  type        = number
  default     = 0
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
    test_run_valid_seconds            = optional(number, 900)
    governor_lease_seconds            = number
    # The CI identity tokens that admit runs, all optional: without an issuer and audience, CI run admission is off.
    # The keys URL defaults to the issuer's OpenID discovery; the algorithms and the claims naming the repository and
    # the workflow default to the API's built-in profile.
    ci_oidc_issuer             = optional(string)
    ci_oidc_audience           = optional(string)
    ci_oidc_jwks_uri           = optional(string)
    ci_oidc_algorithms         = optional(list(string))
    ci_oidc_repository_claim   = optional(string)
    ci_oidc_workflow_claim     = optional(string)
    run_token_key_id           = string
    run_token_audience         = string
    run_token_valid_seconds    = number
    portal_token_audience      = string
    portal_token_valid_seconds = number
    public_origin              = optional(string)
    # Earlier authority public keys still published for resources signed before a rotation, by key ID.
    authority_overlap_keys = optional(map(object({
      kty = string
      crv = string
      x   = string
    })), {})
  })

  validation {
    condition = (
      length(regexall("^[0-9a-f]{64}$", var.runtime.authority_admission_bearer_sha256)) == 1 &&
      var.runtime.authority_freshness_seconds > 0 &&
      var.runtime.test_run_valid_seconds > 0 &&
      floor(var.runtime.test_run_valid_seconds) == var.runtime.test_run_valid_seconds &&
      var.runtime.governor_lease_seconds > 0 &&
      var.runtime.run_token_valid_seconds > 0 &&
      var.runtime.portal_token_valid_seconds > 0 &&
      var.runtime.portal_token_audience != var.runtime.run_token_audience &&
      (var.runtime.public_origin == null || trimspace(var.runtime.public_origin) != "") &&
      alltrue([
        for value in [
          var.runtime.authority_key_id,
          var.runtime.run_token_key_id,
          var.runtime.run_token_audience,
          var.runtime.portal_token_audience,
        ] : trimspace(value) != ""
      ])
    )
    error_message = "runtime must contain non-empty identifiers, distinct token audiences, positive durations, a whole-second test run lifetime, and a lowercase SHA-256 admission digest."
  }

  # The CI identity profile is the admin's; these checks are only its format. The issuer and audience come together,
  # the other settings need them, URLs are HTTPS, algorithms are asymmetric, and each claim is one claim name.
  validation {
    condition = (
      alltrue([
        for issuer_set in [trimspace(coalesce(var.runtime.ci_oidc_issuer, " ")) != ""] :
        issuer_set == (trimspace(coalesce(var.runtime.ci_oidc_audience, " ")) != "") && (
          issuer_set || var.runtime.ci_oidc_algorithms == null && alltrue([for value in [
            var.runtime.ci_oidc_jwks_uri, var.runtime.ci_oidc_repository_claim, var.runtime.ci_oidc_workflow_claim,
          ] : value == null])
        )
      ]) &&
      alltrue([
        for value in [var.runtime.ci_oidc_issuer, var.runtime.ci_oidc_jwks_uri] :
        value == null || length(regexall("^https://[^/@[:space:]]+(/[^[:space:]]*)?$", coalesce(value, " "))) == 1
      ]) &&
      (
        var.runtime.ci_oidc_algorithms == null ||
        length(coalesce(var.runtime.ci_oidc_algorithms, [])) > 0 && alltrue([
          for algorithm in coalesce(var.runtime.ci_oidc_algorithms, []) :
          contains(["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"], algorithm)
        ])
      ) &&
      alltrue([
        for value in [var.runtime.ci_oidc_repository_claim, var.runtime.ci_oidc_workflow_claim] :
        value == null || length(regexall("^[A-Za-z0-9_.:-]+$", coalesce(value, " "))) == 1
      ])
    )
    error_message = "runtime CI identity: set ci_oidc_issuer and ci_oidc_audience together (or neither, which turns CI run admission off); the other ci_oidc_* settings need them; ci_oidc_issuer and ci_oidc_jwks_uri are HTTPS URLs; ci_oidc_algorithms lists asymmetric algorithms; each claim setting is one claim name."
  }
}

variable "portal_clients" {
  description = "Tenant-bound portal service client identifiers and secret digests."
  sensitive   = true
  type = list(object({
    tenant_id     = string
    client_id     = string
    secret_sha256 = string
  }))

  validation {
    condition = (
      length(var.portal_clients) > 0 &&
      length(distinct([for client in var.portal_clients : client.client_id])) == length(var.portal_clients) &&
      alltrue([
        for client in var.portal_clients :
        trimspace(client.tenant_id) != "" &&
        trimspace(client.client_id) != "" &&
        length(regexall("^[0-9a-f]{64}$", client.secret_sha256)) == 1
      ])
    )
    error_message = "portal_clients must contain unique client identifiers, tenant identifiers, and lowercase SHA-256 secret digests."
  }
}

variable "private_enrollment" {
  description = "One-shot private enrollment settings and the existing Governor credential secret coordinate."
  type = object({
    credential_secret_arn  = string
    credential_kms_key_arn = optional(string)
    tenant_id              = string
    token_ttl_seconds      = number
  })

  validation {
    condition = (
      trimspace(var.private_enrollment.credential_secret_arn) != "" &&
      (var.private_enrollment.credential_kms_key_arn == null || trimspace(var.private_enrollment.credential_kms_key_arn) != "") &&
      trimspace(var.private_enrollment.tenant_id) != "" &&
      var.private_enrollment.token_ttl_seconds > 0 &&
      floor(var.private_enrollment.token_ttl_seconds) == var.private_enrollment.token_ttl_seconds
    )
    error_message = "private_enrollment must contain a credential secret ARN, a non-empty customer key ARN when supplied, and a positive integer token lifetime."
  }
}

variable "tags" {
  description = "Tags applied to taggable resources."
  type        = map(string)
  default     = {}
}

variable "trusted_identity_providers" {
  description = "Identity providers each tenant trusts for end-user sign-in through the API's token exchange. Empty leaves end-user sign-in unconfigured."
  type = list(object({
    tenant_id   = string
    provider_id = string
    issuer      = string
    audiences   = list(string)
    jwks_uri    = optional(string)
    algorithms  = list(string)
    claims = optional(object({
      subject        = optional(string)
      email          = optional(string)
      email_verified = optional(string)
      name           = optional(string)
    }), {})
    required_claims    = optional(map(string), {})
    email_verification = optional(string, "required")
    link_by_email      = optional(bool, false)
  }))
  default = []

  validation {
    condition = alltrue([
      for provider in var.trusted_identity_providers :
      trimspace(provider.tenant_id) != "" &&
      trimspace(provider.provider_id) != "" &&
      can(regex("^https://[^/@[:space:]]+(/[^[:space:]]*)?$", provider.issuer)) &&
      length(provider.audiences) > 0 &&
      alltrue([for audience in provider.audiences : trimspace(audience) != ""]) &&
      (provider.jwks_uri == null || can(regex("^https://[^/@[:space:]]+(/[^[:space:]]*)?$", coalesce(provider.jwks_uri, "-")))) &&
      alltrue([
        for value in [provider.claims.subject, provider.claims.email, provider.claims.email_verified, provider.claims.name] :
        try(trimspace(value) != "", true)
      ]) &&
      alltrue([for name, value in provider.required_claims : trimspace(name) != "" && value != ""]) &&
      length(provider.algorithms) > 0 &&
      alltrue([
        for algorithm in provider.algorithms :
        contains(["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"], algorithm)
      ]) &&
      contains(["required", "not_required"], provider.email_verification)
    ])
    error_message = "Each trusted identity provider needs a tenant, a provider id, an HTTPS issuer and JWKS URI without user info, at least one audience, asymmetric algorithms only, non-empty claim names and required claim values, and an email_verification of required or not_required."
  }

  validation {
    condition = (
      length(distinct(flatten([
        for provider in var.trusted_identity_providers : [for audience in provider.audiences : "${provider.issuer} ${audience}"]
      ]))) == length(flatten([for provider in var.trusted_identity_providers : provider.audiences])) &&
      length(distinct([
        for provider in var.trusted_identity_providers : "${provider.tenant_id} ${provider.provider_id}"
      ])) == length(var.trusted_identity_providers)
    )
    error_message = "Each issuer and audience pair must map to one trusted identity provider, and provider ids must be unique within a tenant."
  }
}

variable "user_token_valid_seconds" {
  description = "Lifetime of the user tokens the API issues through token exchange."
  type        = number
  default     = 300

  validation {
    condition     = floor(var.user_token_valid_seconds) == var.user_token_valid_seconds && var.user_token_valid_seconds >= 1 && var.user_token_valid_seconds <= 86400
    error_message = "user_token_valid_seconds must be a whole number from 1 through 86400."
  }
}

variable "model_gateways" {
  description = "Model gateways known by name, such as a hosted LiteLLM: a runtime whose model endpoint is on one of these hosts shows its label as its inference route. Empty names none."
  type = list(object({
    host  = string
    label = string
  }))
  default  = []
  nullable = false

  validation {
    condition = alltrue([
      for gateway in var.model_gateways :
      can(regex("^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$", gateway.host)) &&
      length(trimspace(gateway.label)) > 0 && length(gateway.label) <= 80 &&
      gateway.label == trimspace(gateway.label) &&
      !can(regex("[[:cntrl:]]", gateway.label)) &&
      !contains(["bedrock", "gateway", "unknown"], lower(gateway.label))
    ])
    error_message = "Each model gateway needs a bare host name (no scheme, port or path) and a plain label of 1 to 80 characters other than bedrock, gateway or unknown."
  }

  validation {
    condition     = length(distinct([for gateway in var.model_gateways : lower(gateway.host)])) == length(var.model_gateways)
    error_message = "Each model gateway host must be listed once."
  }
}

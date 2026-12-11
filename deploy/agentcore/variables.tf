variable "aws_region" {
  description = "AWS Region for the AgentCore resources."
  type        = string
}

variable "discovery_only" {
  description = "Whether to install only Governor registration and scheduled renewal/discovery resources."
  type        = bool
  default     = false
}

variable "name_prefix" {
  description = "Prefix for every default Governor resource name and for the credential secret's name (<prefix>/governor-credential)."
  type        = string
  default     = "hypershell"
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,31}$", var.name_prefix))
    error_message = "name_prefix must be 1 to 32 characters: lowercase letters, digits and hyphens, starting with a letter."
  }
}

variable "names" {
  description = "Names for every resource created by this module. The governor_* names default to <name_prefix>-governor and <name_prefix>-governor-renewal."
  type = object({
    gateway                    = optional(string)
    gateway_role               = optional(string)
    gateway_policy             = optional(string)
    gateway_target             = optional(string)
    entry_gateway              = optional(string)
    entry_gateway_role         = optional(string)
    entry_gateway_policy       = optional(string)
    entry_gateway_target       = optional(string)
    authority_table            = optional(string)
    grant_table                = optional(string)
    run_token_issuer_bucket    = optional(string)
    run_token_issuer_oac       = optional(string)
    runtime                    = optional(string)
    runtime_role               = optional(string)
    runtime_policy             = optional(string)
    interceptor_function       = optional(string)
    interceptor_alias          = optional(string)
    interceptor_role           = optional(string)
    interceptor_policy         = optional(string)
    interceptor_updater_role   = optional(string)
    interceptor_updater_policy = optional(string)
    interceptor_log_group      = optional(string)
    admission_function         = optional(string)
    admission_alias            = optional(string)
    admission_role             = optional(string)
    admission_policy           = optional(string)
    admission_log_group        = optional(string)
    cancel_function            = optional(string)
    cancel_role                = optional(string)
    cancel_policy              = optional(string)
    cancel_log_group           = optional(string)
    governor_function          = optional(string)
    governor_role              = optional(string)
    governor_policy            = optional(string)
    governor_log_group         = optional(string)
    governor_renewal_function  = optional(string)
    governor_renewal_role      = optional(string)
    governor_renewal_policy    = optional(string)
    governor_renewal_log_group = optional(string)
    governor_renewal_schedule  = optional(string)

    # The connection provisioner's names.
    connection_provisioner_function   = optional(string)
    connection_provisioner_role       = optional(string)
    connection_provisioner_policy     = optional(string)
    connection_provisioner_log_group  = optional(string)
    connection_authorization_workload = optional(string)
    tool_function                     = optional(string)
    tool_role                         = optional(string)
    tool_policy                       = optional(string)
    tool_log_group                    = optional(string)
  })
  default  = {}
  nullable = false

}

variable "connection_authorization" {
  description = "Optional backend-owned delegated authorization return URL. When set, the module creates one install-owned workload identity allowed to return only to this exact HTTPS URL and enables delegated connection declarations."
  type = object({
    return_url = string
  })
  default  = null
  nullable = true

  validation {
    condition = var.connection_authorization == null || (
      can(regex("^https://[A-Za-z0-9.-]+(?::[0-9]+)?(?:/[^?#]*)?$", var.connection_authorization.return_url))
    )
    error_message = "connection_authorization.return_url must be an exact HTTPS URL without credentials, query parameters or a fragment."
  }
}

variable "admission_alias_version" {
  description = "Published admission-interceptor version selected by its stable alias; null selects the version published by this apply."
  type        = string
  default     = null
  nullable    = true

  validation {
    condition     = var.admission_alias_version == null ? true : can(regex("^[1-9][0-9]*$", var.admission_alias_version))
    error_message = "The admission alias version must be a positive published Lambda version, never $LATEST."
  }
}

variable "interceptor_alias_version" {
  description = "Published interceptor version selected by the stable alias; null selects the version published by this apply."
  type        = string
  default     = null
  nullable    = true

  validation {
    condition     = var.interceptor_alias_version == null ? true : can(regex("^[1-9][0-9]*$", var.interceptor_alias_version))
    error_message = "The interceptor alias version must be a positive published Lambda version, never $LATEST."
  }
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
  default  = null
  nullable = true

  validation {
    condition = var.interceptor_artifact == null ? true : alltrue([
      trimspace(var.interceptor_artifact.filename) != "",
      trimspace(var.interceptor_artifact.source_code_hash) != "",
      trimspace(var.interceptor_artifact.code_signing_config_arn) != "",
    ])
    error_message = "The interceptor artifact must include a ZIP path, source hash, and code-signing configuration ARN."
  }
}

variable "governor_artifact" {
  description = "ZIP deployment package for the Rust durable Governor, built locally. Set this or governor_package."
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

  # A discovery-only install registers on every first apply, including one that already registered. Only
  # packages from v0.1.1 on make that safe (registration returns an existing registration instead of resending
  # it), so older ones are refused here rather than failing mid-apply.
  validation {
    condition = !var.discovery_only || var.governor_package == null || try(
      tonumber(split(".", trimprefix(var.governor_package.version, "v"))[0]) > 0 ||
      tonumber(split(".", trimprefix(var.governor_package.version, "v"))[1]) > 1 ||
      (
        tonumber(split(".", trimprefix(var.governor_package.version, "v"))[1]) == 1 &&
        tonumber(split(".", trimprefix(var.governor_package.version, "v"))[2]) >= 1
      ),
      false
    )
    error_message = "A discovery-only install registers during apply, which needs Governor package v0.1.1 or later."
  }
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
  default  = null
  nullable = true
}

variable "functions" {
  description = "Lambda memory and timeout settings for each AgentCore function."
  type = object({
    interceptor = object({
      memory_mb = number
      timeout   = number
    })
    governor = object({
      memory_mb = number
      timeout   = number
    })
    governor_renewal = object({
      memory_mb = number
      timeout   = number
    })
    tool_target = object({
      memory_mb = number
      timeout   = number
    })
    # Optional so a configuration written before this function existed still applies.
    connection_provisioner = optional(object({
      memory_mb = number
      timeout   = number
    }), { memory_mb = 256, timeout = 30 })
  })
  default = {
    interceptor = {
      memory_mb = 512
      timeout   = 10
    }
    governor = {
      memory_mb = 1024
      timeout   = 900
    }
    governor_renewal = {
      memory_mb = 512
      timeout   = 120
    }
    tool_target = {
      memory_mb = 256
      timeout   = 10
    }
  }

  validation {
    condition = alltrue([
      for function in [
        var.functions.interceptor,
        var.functions.governor,
        var.functions.governor_renewal,
        var.functions.tool_target,
        var.functions.connection_provisioner,
      ] :
      function.memory_mb >= 128 && function.memory_mb <= 10240 && floor(function.memory_mb) == function.memory_mb &&
      function.timeout >= 1 && function.timeout <= 900 && floor(function.timeout) == function.timeout
    ])
    error_message = "Function memory must be a whole number from 128 through 10240 MB, and timeout must be a whole number from 1 through 900 seconds."
  }
}

variable "durable_execution" {
  description = "Durable execution settings passed directly to Lambda."
  type = object({
    execution_timeout = number
    retention_period  = number
  })
  default  = null
  nullable = true
}

variable "runtime" {
  description = "Optional install-owned AgentCore Runtime for the Governor-launched path."
  type = object({
    container_uri      = string
    ecr_repository_arn = string
    model_arns         = list(string)
  })
  default  = null
  nullable = true
}

variable "governed_runtimes" {
  description = "Existing AgentCore Runtimes exposed through the entry Gateway."
  type = list(object({
    arn           = string
    endpoint_name = optional(string, "DEFAULT")
  }))
  default = []

  validation {
    condition = (
      length(distinct([for runtime in var.governed_runtimes : runtime.arn])) == length(var.governed_runtimes) &&
      alltrue([
        for runtime in var.governed_runtimes :
        can(regex("^arn:[^:]+:bedrock-agentcore:[^:]+:[^:]+:runtime/[^/]+$", runtime.arn)) &&
        trimspace(runtime.endpoint_name) != ""
      ])
    )
    error_message = "governed_runtimes must contain unique Runtime ARNs and non-empty endpoint names."
  }
}

variable "governor_invoke_runtime" {
  description = "Whether the Governor handler contract requires AgentCore Runtime invocation."
  type        = bool
  default     = false
}

variable "governor_renewal_interval_minutes" {
  description = "Lease-relative interval between scheduled Governor renewals."
  type        = number
  default     = 5
  nullable    = false

  validation {
    condition     = var.governor_renewal_interval_minutes >= 1 && floor(var.governor_renewal_interval_minutes) == var.governor_renewal_interval_minutes
    error_message = "governor_renewal_interval_minutes must be a whole number of at least one."
  }
}

variable "discovery_interval_minutes" {
  description = "Interval between recurring inventory scans; zero disables recurring scans."
  type        = number
  default     = 60

  validation {
    condition     = var.discovery_interval_minutes >= 0 && floor(var.discovery_interval_minutes) == var.discovery_interval_minutes
    error_message = "discovery_interval_minutes must be a non-negative whole number."
  }
}

variable "handler_contract" {
  description = "External coordinates required by the Governor and interceptor handlers. Without authority_keys, a governed install reads the control plane's authority public keys from <api_url>/.well-known/hypershell-authority-keys.json during plan and stops if api_url is not an https:// URL or the document is unreachable or malformed; apply again after the control plane changes its keys. Set authority_keys to that JSON document for an install that cannot reach the control plane."
  type = object({
    backend_id       = optional(string)
    backend_identity = optional(string)
    authority_keys   = optional(string)
    api_url          = string
  })
}

variable "governor_credential_secret" {
  description = "Existing Secrets Manager secret, optional customer key, and optional hosted enrollment role used by the Governor. Without secret_arn, the secret named <name_prefix>/governor-credential is used; create it first, because if it does not exist the plan stops with the AWS provider's secret lookup error, which names the missing secret."
  type = object({
    secret_arn                 = optional(string)
    kms_key_arn                = optional(string)
    hosted_enrollment_role_arn = optional(string)
  })
  default  = {}
  nullable = false

  validation {
    condition = (
      var.governor_credential_secret.hosted_enrollment_role_arn == null ||
      (
        can(regex(
          "^arn:[a-z0-9-]+:iam::[0-9]{12}:role/([!-~]{1,510}/)?[A-Za-z0-9+=,.@_-]{1,64}$",
          var.governor_credential_secret.hosted_enrollment_role_arn
        )) &&
        var.governor_credential_secret.hosted_enrollment_role_arn == trimspace(var.governor_credential_secret.hosted_enrollment_role_arn) &&
        !strcontains(var.governor_credential_secret.hosted_enrollment_role_arn, "*") &&
        !strcontains(var.governor_credential_secret.hosted_enrollment_role_arn, "?") &&
        # Without an ARN, the secret is found by its fixed name and the looked-up ARN is exact by construction.
        (
          var.governor_credential_secret.secret_arn == null ||
          try(
            var.governor_credential_secret.secret_arn == trimspace(var.governor_credential_secret.secret_arn) &&
            can(regex(
              "^arn:[a-z0-9-]+:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:[^*?]+$",
              var.governor_credential_secret.secret_arn
            )),
            false
          )
        ) &&
        # With the secret found by name, the key comes from that secret (checked when the plan reads it).
        (
          var.governor_credential_secret.secret_arn == null && var.governor_credential_secret.kms_key_arn == null ||
          try(
            var.governor_credential_secret.kms_key_arn == trimspace(var.governor_credential_secret.kms_key_arn) &&
            can(regex(
              "^arn:[a-z0-9-]+:kms:[a-z0-9-]+:[0-9]{12}:key/[^*?]+$",
              var.governor_credential_secret.kms_key_arn
            )),
            false
          )
        )
      )
    )
    error_message = "Hosted enrollment requires an exact role ARN, and exact credential secret and customer-managed key ARNs when they are given, all without wildcards. With no secret ARN, the secret found by name supplies its own key."
  }
}

variable "run_token_authorizer" {
  description = "Audiences for the in-account run-token issuer."
  type = object({
    runtime_audience      = string
    tool_gateway_audience = string
  })
  default  = null
  nullable = true

  validation {
    condition = var.run_token_authorizer == null ? true : (
      trimspace(var.run_token_authorizer.runtime_audience) != "" &&
      trimspace(var.run_token_authorizer.tool_gateway_audience) != "" &&
      var.run_token_authorizer.runtime_audience != var.run_token_authorizer.tool_gateway_audience
    )
    error_message = "run_token_authorizer must include distinct non-empty Runtime and tool Gateway audiences."
  }
}

variable "run_token_lifetime" {
  description = "Run-token lifetime and the longest admitted Runtime call, in seconds."
  type = object({
    valid_for_seconds = number
    longest_call      = number
  })
  default  = null
  nullable = true

  validation {
    condition = var.run_token_lifetime == null ? true : (
      floor(var.run_token_lifetime.valid_for_seconds) == var.run_token_lifetime.valid_for_seconds &&
      floor(var.run_token_lifetime.longest_call) == var.run_token_lifetime.longest_call &&
      var.run_token_lifetime.longest_call > 0 &&
      var.run_token_lifetime.valid_for_seconds > var.run_token_lifetime.longest_call + 60
    )
    error_message = "run_token_lifetime must use whole positive seconds and leave more than 60 seconds after the longest call."
  }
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
  default = []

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

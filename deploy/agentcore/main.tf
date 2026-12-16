data "external" "governor_package" {
  count = var.governor_package == null ? 0 : 1

  program = ["bash", "${path.module}/scripts/fetch-governor-package.sh"]
  query = {
    version = var.governor_package.version
    sha256  = var.governor_package.sha256
  }
}

locals {
  governor_artifact = var.governor_package == null ? var.governor_artifact : {
    filename         = data.external.governor_package[0].result.filename
    source_code_hash = data.external.governor_package[0].result.base64sha256
    handler          = "bootstrap"
    runtime          = "provided.al2023"
  }
}

data "aws_partition" "current" {}

data "aws_caller_identity" "current" {}

# Only when no ARN is given: the credential secret has a fixed, documented name.
data "aws_secretsmanager_secret" "governor_credential" {
  count = var.governor_credential_secret.secret_arn == null ? 1 : 0
  name  = "${var.name_prefix}/governor-credential"
}

# A secret found by name brings its own key: DescribeSecret returns the key ID or alias, and IAM needs the ARN.
# An empty kms_key_id means the AWS-managed key, which needs no grant.
data "aws_kms_key" "governor_credential" {
  count = (
    var.governor_credential_secret.kms_key_arn == null &&
    one(data.aws_secretsmanager_secret.governor_credential[*].kms_key_id) != null &&
    one(data.aws_secretsmanager_secret.governor_credential[*].kms_key_id) != ""
  ) ? 1 : 0
  key_id = one(data.aws_secretsmanager_secret.governor_credential[*].kms_key_id)
}

locals {
  # Explicit names win, so an existing install keeps every name it passed.
  names = merge(var.names, {
    governor_function          = coalesce(var.names.governor_function, "${var.name_prefix}-governor")
    governor_role              = coalesce(var.names.governor_role, "${var.name_prefix}-governor")
    governor_policy            = coalesce(var.names.governor_policy, "${var.name_prefix}-governor")
    governor_log_group         = coalesce(var.names.governor_log_group, "/aws/lambda/${var.name_prefix}-governor")
    governor_renewal_function  = coalesce(var.names.governor_renewal_function, "${var.name_prefix}-governor-renewal")
    governor_renewal_role      = coalesce(var.names.governor_renewal_role, "${var.name_prefix}-governor-renewal")
    governor_renewal_policy    = coalesce(var.names.governor_renewal_policy, "${var.name_prefix}-governor-renewal")
    governor_renewal_log_group = coalesce(var.names.governor_renewal_log_group, "/aws/lambda/${var.name_prefix}-governor-renewal")
    governor_renewal_schedule  = coalesce(var.names.governor_renewal_schedule, "${var.name_prefix}-governor-renewal")

    # The connection provisioner's names.
    connection_provisioner_function   = coalesce(var.names.connection_provisioner_function, "${var.name_prefix}-connection-provisioner")
    connection_provisioner_role       = coalesce(var.names.connection_provisioner_role, "${var.name_prefix}-connection-provisioner")
    connection_provisioner_policy     = coalesce(var.names.connection_provisioner_policy, "${var.name_prefix}-connection-provisioner")
    connection_provisioner_log_group  = coalesce(var.names.connection_provisioner_log_group, "/aws/lambda/${var.name_prefix}-connection-provisioner")
    connection_authorization_workload = coalesce(var.names.connection_authorization_workload, "${var.name_prefix}-connection-authorization")
  })
  backend_identity   = coalesce(var.handler_contract.backend_identity, "aws-${data.aws_caller_identity.current.account_id}-${var.aws_region}")
  authority_keys_url = "${trimsuffix(var.handler_contract.api_url, "/")}/.well-known/hypershell-authority-keys.json"
  authority_keys = var.discovery_only ? null : (
    var.handler_contract.authority_keys != null
    ? var.handler_contract.authority_keys
    : jsonencode(jsondecode(data.http.authority_keys[0].response_body))
  )
  governor_credential_secret_arn  = coalesce(var.governor_credential_secret.secret_arn, one(data.aws_secretsmanager_secret.governor_credential[*].arn))
  governor_credential_kms_key_arn = try(coalesce(var.governor_credential_secret.kms_key_arn, one(data.aws_kms_key.governor_credential[*].arn)), null)
}

# Without explicit keys, a governed install reads the control plane's published authority public keys at plan time.
# A key change at the control plane reaches the backend only when this module is applied again.
data "http" "authority_keys" {
  count = var.discovery_only || var.handler_contract.authority_keys != null ? 0 : 1

  url             = local.authority_keys_url
  request_headers = { Accept = "application/json" }

  lifecycle {
    # The document is the install's trust anchor, so it is read only over a verified connection.
    precondition {
      condition     = startswith(var.handler_contract.api_url, "https://")
      error_message = "The authority public keys are read from the control plane only over HTTPS, and handler_contract.api_url does not start with https://. Use an https:// URL, or set handler_contract.authority_keys to the key document."
    }

    postcondition {
      condition = self.status_code == 200 && try(
        length(keys(jsondecode(self.response_body))) > 0 &&
        alltrue([
          for key_id, key in jsondecode(self.response_body) :
          key_id != "" && keys(key) == ["crv", "kty", "x"] && key.kty == "OKP" && key.crv == "Ed25519" && can(regex("^[A-Za-z0-9_-]{43}$", key.x))
        ]),
        false
      )
      error_message = "The control plane did not return its authority public keys from ${local.authority_keys_url} (HTTP ${self.status_code}). The response must be a non-empty JSON object of key IDs to Ed25519 public keys. Check handler_contract.api_url, or set handler_contract.authority_keys for an install that cannot reach the control plane."
    }
  }
}

# The backend's durable key for connection values. A browser encrypts a value to its public half; the private
# half never leaves KMS. Renewal publishes the public half with each heartbeat, read here at plan time, so no
# role needs any permission on the key to publish it. Only the connection provisioner's role may decrypt with
# it, and a networked provisioner must use an endpoint in its VPC. Replacing the key takes an apply, which
# publishes the new one.
resource "aws_kms_key" "connection" {
  count = var.discovery_only ? 0 : 1

  customer_master_key_spec = "RSA_4096"
  description              = "Decrypts connection values submitted for this backend."
  key_usage                = "ENCRYPT_DECRYPT"
  multi_region             = false
  tags                     = var.tags

  # The first statement is the default key policy: the account's IAM policies decide who may administer the
  # key, so whoever manages it today (Terraform included) still can: describe it, read its public half, change
  # this policy, tag it, schedule its deletion. The denials then take the private half's use away from every
  # principal but the provisioner, whatever their IAM policies say, an administrator with kms:* included. A
  # networked provisioner is also denied unless the request comes through its VPC.
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Sid       = "AccountAdministersTheKey"
        Effect    = "Allow"
        Principal = { AWS = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "OnlyTheProvisionerDecrypts"
        Effect    = "Deny"
        Principal = { AWS = "*" }
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = {
          ArnNotEquals = { "aws:PrincipalArn" = aws_iam_role.execution["connection_provisioner"].arn }
        }
      },
      {
        Sid       = "OnlyTheContractAlgorithm"
        Effect    = "Deny"
        Principal = { AWS = "*" }
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = {
          StringNotEquals = { "kms:EncryptionAlgorithm" = "RSAES_OAEP_SHA_256" }
        }
      },
      {
        # Re-encryption would open a value and hand it to another key.
        Sid       = "NoReEncryption"
        Effect    = "Deny"
        Principal = { AWS = "*" }
        Action    = ["kms:ReEncryptFrom", "kms:ReEncryptTo"]
        Resource  = "*"
      },
      ], local.provisioner_network_enabled ? [{
        # A request through the public KMS endpoint has no aws:sourceVpc, so StringNotEquals denies it too.
        Sid       = "OnlyTheProvisionerVpcDecrypts"
        Effect    = "Deny"
        Principal = { AWS = "*" }
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = {
          StringNotEquals = { "aws:sourceVpc" = one(local.provisioner_vpc_ids) }
        }
    }] : [])
  })
}

data "aws_kms_public_key" "connection" {
  count = var.discovery_only ? 0 : 1

  key_id = aws_kms_key.connection[0].arn
}

data "external" "connection_key_jwk" {
  count = var.discovery_only ? 0 : 1

  program = ["python3", "${path.module}/scripts/rsa_public_key_to_jwk.py"]
  query = {
    pem = data.aws_kms_public_key.connection[0].public_key_pem
  }
}

locals {
  # The key is named by its key ID, never its ARN, so the published document carries no account or region. The
  # algorithm and suites are data the Governor forwards as given: another algorithm is another entry here.
  connection_encryption_keys = var.discovery_only ? null : jsonencode([{
    keyId     = aws_kms_key.connection[0].key_id
    algorithm = "RSA-OAEP-256"
    suites    = ["RSA-OAEP-256+A256GCM"]
    publicKeyJwk = {
      kty = "RSA"
      n   = data.external.connection_key_jwk[0].result.n
      e   = data.external.connection_key_jwk[0].result.e
    }
  }])
}

resource "aws_cloudwatch_log_group" "interceptor" {
  count = var.discovery_only ? 0 : 1

  name = local.names.interceptor_log_group
  tags = var.tags
}

resource "aws_cloudwatch_log_group" "governor" {
  name = local.names.governor_log_group
  tags = var.tags
}

resource "aws_cloudwatch_log_group" "governor_renewal" {
  name = local.names.governor_renewal_log_group
  tags = var.tags
}

resource "aws_cloudwatch_log_group" "connection_provisioner" {
  count = var.discovery_only ? 0 : 1

  name = local.names.connection_provisioner_log_group
  tags = var.tags
}

# Opens a submitted connection value. The same Governor package as renewal, started in another mode, under its
# own role: it is the only function that may decrypt with the connection key, and it is given neither the
# control plane's address nor the Governor's credential. Renewal invokes it; nothing else may.
resource "aws_lambda_function" "connection_provisioner" {
  count = var.discovery_only ? 0 : 1

  architectures    = ["arm64"]
  filename         = local.governor_artifact.filename
  function_name    = local.names.connection_provisioner_function
  handler          = local.governor_artifact.handler
  memory_size      = var.functions.connection_provisioner.memory_mb
  role             = aws_iam_role.execution["connection_provisioner"].arn
  runtime          = local.governor_artifact.runtime
  source_code_hash = local.governor_artifact.source_code_hash
  tags             = var.tags
  timeout          = var.functions.connection_provisioner.timeout

  environment {
    variables = {
      HYPERSHELL_CONNECTION_ENCRYPTION_KEYS = local.connection_encryption_keys
      # Where a recipe makes a connection's resources, and under which names. A request chooses neither.
      HYPERSHELL_CONNECTION_GATEWAY_ID  = aws_bedrockagentcore_gateway.tools[0].gateway_id
      HYPERSHELL_CONNECTION_NAME_PREFIX = var.name_prefix
      HYPERSHELL_CONNECTION_RECIPES     = local.connection_recipes
      HYPERSHELL_GOVERNOR_MODE          = "provision"
    }
  }

  # In the operator's subnets when a restricted network is given (provisioner-network.tf). Adding or removing
  # this updates the function in place.
  dynamic "vpc_config" {
    for_each = local.provisioner_network_enabled ? [1] : []

    content {
      subnet_ids         = local.provisioner_network.subnet_ids
      security_group_ids = values(local.provisioner_security_groups)
    }
  }

  lifecycle {
    precondition {
      condition     = !var.require_restricted_provisioner_network || local.provisioner_network_enabled
      error_message = "require_restricted_provisioner_network is set, and connection_provisioner_network gives no subnets. Set connection_provisioner_network.subnet_ids to subnets with no route to the internet."
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.connection_provisioner,
    aws_iam_role_policy.execution["connection_provisioner"],
  ]
}

resource "aws_cloudwatch_log_group" "tool_target" {
  count = var.discovery_only ? 0 : 1

  name = local.names.tool_log_group
  tags = var.tags
}

# Each item holds the signed flow_grant, current_step, and an epoch-second
# expires_at value. current_step is intentionally unsigned: only the Governor
# can write it, while the signed grant still bounds every allowed step.
resource "aws_dynamodb_table" "authority" {
  count = var.discovery_only ? 0 : 1

  name         = local.names.authority_table
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "run_id"
  tags         = var.tags

  attribute {
    name = "run_id"
    type = "S"
  }

  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }
}

resource "aws_lambda_function" "interceptor" {
  count = var.discovery_only ? 0 : 1

  architectures           = ["arm64"]
  code_signing_config_arn = var.interceptor_artifact.code_signing_config_arn
  filename                = var.interceptor_artifact.filename
  function_name           = local.names.interceptor_function
  handler                 = var.interceptor_artifact.handler
  memory_size             = var.functions.interceptor.memory_mb
  publish                 = true
  role                    = aws_iam_role.execution["interceptor"].arn
  runtime                 = var.interceptor_artifact.runtime
  source_code_hash        = var.interceptor_artifact.source_code_hash
  tags                    = var.tags
  timeout                 = var.functions.interceptor.timeout

  environment {
    variables = {
      HYPERSHELL_INTERCEPTOR_MODE   = "tool"
      HYPERSHELL_BACKEND_ID         = var.handler_contract.backend_id
      HYPERSHELL_AUTHORITY_KEYS     = local.authority_keys
      HYPERSHELL_AUTHORITY_TABLE    = aws_dynamodb_table.authority[0].name
      HYPERSHELL_RUN_TOKEN_AUDIENCE = var.run_token_authorizer.tool_gateway_audience
      HYPERSHELL_RUN_TOKEN_ISSUER   = local.run_token_issuer
      HYPERSHELL_RUN_TOKEN_KEY_ID   = aws_kms_key.run_token[0].key_id
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.interceptor[0],
    aws_iam_role_policy.execution["interceptor"],
  ]
}

resource "aws_lambda_alias" "interceptor" {
  count = var.discovery_only ? 0 : 1

  function_name    = aws_lambda_function.interceptor[0].function_name
  function_version = coalesce(var.interceptor_alias_version, aws_lambda_function.interceptor[0].version)
  name             = local.names.interceptor_alias

  lifecycle {
    precondition {
      condition     = coalesce(var.interceptor_alias_version, aws_lambda_function.interceptor[0].version) != "$LATEST"
      error_message = "The interceptor alias must select a published function version."
    }
  }
}

resource "aws_lambda_function" "governor" {
  architectures    = ["arm64"]
  filename         = local.governor_artifact.filename
  function_name    = local.names.governor_function
  handler          = local.governor_artifact.handler
  memory_size      = var.functions.governor.memory_mb
  role             = aws_iam_role.execution["governor"].arn
  runtime          = local.governor_artifact.runtime
  source_code_hash = local.governor_artifact.source_code_hash
  tags             = var.tags
  timeout          = var.functions.governor.timeout

  dynamic "durable_config" {
    for_each = var.discovery_only ? [] : [var.durable_execution]

    content {
      execution_timeout = durable_config.value.execution_timeout
      retention_period  = durable_config.value.retention_period
    }
  }

  environment {
    variables = merge({
      HYPERSHELL_API_URL                        = var.handler_contract.api_url
      HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN = local.governor_credential_secret_arn
      HYPERSHELL_BACKEND_IDENTITY               = local.backend_identity
      }, var.discovery_only ? {
      HYPERSHELL_GOVERNOR_MODE = "register"
      } : merge({
        HYPERSHELL_AUTHORITY_TABLE = aws_dynamodb_table.authority[0].name
        }, local.create_install_runtime ? {
        HYPERSHELL_RUNTIME_ARN = aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn
    } : {}))
  }

  depends_on = [
    aws_cloudwatch_log_group.governor,
    aws_iam_role_policy.execution["governor"],
    aws_iam_role_policy.governor_runtime,
  ]
}

resource "aws_lambda_function" "governor_renewal" {
  architectures    = ["arm64"]
  filename         = local.governor_artifact.filename
  function_name    = local.names.governor_renewal_function
  handler          = local.governor_artifact.handler
  memory_size      = var.functions.governor_renewal.memory_mb
  role             = aws_iam_role.execution["governor_renewal"].arn
  runtime          = local.governor_artifact.runtime
  source_code_hash = local.governor_artifact.source_code_hash
  tags             = var.tags
  timeout          = var.functions.governor_renewal.timeout

  environment {
    variables = merge({
      HYPERSHELL_API_URL                        = var.handler_contract.api_url
      HYPERSHELL_DISCOVERY_INTERVAL_MINUTES     = tostring(var.discovery_interval_minutes)
      HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN = local.governor_credential_secret_arn
      HYPERSHELL_GOVERNOR_MODE                  = "renew"
      # Reported with each heartbeat. Only a published package has a release version; a local build reports none.
      HYPERSHELL_GOVERNOR_PROFILE = var.discovery_only ? "discovery" : "governance"
      }, var.governor_package == null ? {} : {
      HYPERSHELL_GOVERNOR_VERSION = var.governor_package.version
      }, var.discovery_only ? {} : {
      HYPERSHELL_AUTHORITY_KEYS                   = local.authority_keys
      HYPERSHELL_AUTHORITY_TABLE                  = aws_dynamodb_table.authority[0].name
      HYPERSHELL_CONNECTION_ENCRYPTION_KEYS       = local.connection_encryption_keys
      HYPERSHELL_CONNECTION_PROVISIONER_FUNCTION  = aws_lambda_function.connection_provisioner[0].function_name
      HYPERSHELL_CONNECTION_PROVISIONER_NETWORK   = local.provisioner_network_capability
      HYPERSHELL_CONNECTION_RECIPES               = local.connection_recipes
      HYPERSHELL_GRANT_SNAPSHOT_VALID_FOR_SECONDS = tostring(var.governor_renewal_interval_minutes * 120)
      HYPERSHELL_GRANT_TABLE                      = aws_dynamodb_table.grants[0].name
      HYPERSHELL_ADMISSION_INTERCEPTOR_ARN        = aws_lambda_alias.admission[0].arn
      HYPERSHELL_AWS_DNS_SUFFIX                   = data.aws_partition.current.dns_suffix
      HYPERSHELL_ENTRY_GATEWAY_ARN                = aws_bedrockagentcore_gateway.entry[0].gateway_arn
      HYPERSHELL_ENTRY_GATEWAY_ID                 = aws_bedrockagentcore_gateway.entry[0].gateway_id
      HYPERSHELL_ENTRY_GATEWAY_URL                = aws_bedrockagentcore_gateway.entry[0].gateway_url
      HYPERSHELL_INTERCEPTOR_ARN                  = aws_lambda_alias.interceptor[0].arn
      HYPERSHELL_PRIVATE_NETWORK_VPC_ID           = local.private_network.vpc_id
      HYPERSHELL_RUN_CANCEL_URL                   = aws_lambda_function_url.cancel[0].function_url
      # Changes with either renewal policy, so a policy edit rolls the configuration again after the IAM wait.
      HYPERSHELL_RENEWAL_POLICY_SHA256 = sha256(jsonencode(time_sleep.renewal_iam_propagation[0].triggers))
      HYPERSHELL_RUNTIME_ARNS          = jsonencode(local.governed_runtime_arns)
      }, var.connection_authorization == null ? {} : {
      HYPERSHELL_CONNECTION_AUTHORIZATION_RETURN_URL = var.connection_authorization.return_url
      HYPERSHELL_CONNECTION_AUTHORIZATION_WORKLOAD   = aws_bedrockagentcore_workload_identity.connection_authorization[0].name
      HYPERSHELL_CONNECTION_NAME_PREFIX              = var.name_prefix
    })
  }

  # Lambda allows 4 KB of environment in total. The connection key adds about 850 bytes to a configuration that
  # also grows with the number of governed runtimes, so say plainly what happened instead of a provider error.
  lifecycle {
    postcondition {
      condition     = sum([for name, value in self.environment[0].variables : length(name) + length(value)]) <= 4096
      error_message = "The renewal function's configuration is larger than the 4 KB that Lambda allows. It grows with the number of governed runtimes; reduce them or split the install."
    }
  }

  # The full-profile configuration lands only after the IAM wait. Until then, scheduled runs keep the
  # discovery configuration, which never calls UpdateGateway; afterwards every invocation uses an
  # execution environment that starts after the wait.
  depends_on = [
    time_sleep.renewal_iam_propagation,
    aws_cloudwatch_log_group.governor_renewal,
    aws_iam_role_policy.execution["governor_renewal"],
    aws_iam_role_policy.governor_renewal_cancel,
    aws_iam_role_policy.governor_renewal_entry_gateway,
  ]
}

# IAM role policy changes are eventually consistent, and renewal invocations use them seconds later.
# Key on the policy documents, not their IDs, so an in-place policy edit restarts the wait.
resource "time_sleep" "renewal_iam_propagation" {
  count = var.discovery_only ? 0 : 1

  create_duration = "60s"
  triggers = {
    renewal_policy_sha256               = sha256(aws_iam_role_policy.execution["governor_renewal"].policy)
    renewal_cancel_policy_sha256        = sha256(aws_iam_role_policy.governor_renewal_cancel[0].policy)
    renewal_entry_gateway_policy_sha256 = sha256(aws_iam_role_policy.governor_renewal_entry_gateway[0].policy)
  }
}

resource "aws_lambda_invocation" "initial_grant_sync" {
  count = var.discovery_only ? 0 : 1

  function_name   = aws_lambda_function.governor_renewal.function_name
  input           = jsonencode({})
  lifecycle_scope = "CREATE_ONLY"

  depends_on = [
    aws_bedrockagentcore_gateway_target.entry,
    aws_bedrockagentcore_gateway_target.governed,
    time_sleep.renewal_iam_propagation,
    aws_iam_role_policy.execution["governor_renewal"],
  ]
}

resource "aws_cloudwatch_event_rule" "governor_renewal" {
  name                = local.names.governor_renewal_schedule
  schedule_expression = "rate(${var.governor_renewal_interval_minutes} ${var.governor_renewal_interval_minutes == 1 ? "minute" : "minutes"})"
  tags                = var.tags
}

resource "aws_lambda_permission" "governor_renewal" {
  statement_id  = "${local.names.governor_renewal_schedule}-invoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.governor_renewal.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.governor_renewal.arn
}

# One apply: a discovery-only install registers here, once, when first applied. Registration is safe to repeat
# (an already registered secret is returned as is and never sent again), which governor_package's version
# check guarantees for published packages.
resource "aws_lambda_invocation" "governor_registration" {
  count = var.discovery_only ? 1 : 0

  function_name   = aws_lambda_function.governor.function_name
  input           = jsonencode({})
  lifecycle_scope = "CREATE_ONLY"
}

resource "aws_cloudwatch_event_target" "governor_renewal" {
  rule  = aws_cloudwatch_event_rule.governor_renewal.name
  arn   = aws_lambda_function.governor_renewal.arn
  input = jsonencode({})

  # Renewal reads the registration, so its schedule starts only after registration has run.
  depends_on = [aws_lambda_permission.governor_renewal, aws_lambda_invocation.governor_registration]
}

resource "aws_lambda_function" "tool_target" {
  count = var.discovery_only ? 0 : 1

  architectures    = [var.tool_artifact.architecture]
  filename         = var.tool_artifact.filename
  function_name    = local.names.tool_function
  handler          = var.tool_artifact.handler
  memory_size      = var.functions.tool_target.memory_mb
  role             = aws_iam_role.execution["tool_target"].arn
  runtime          = var.tool_artifact.runtime
  source_code_hash = var.tool_artifact.source_code_hash
  tags             = var.tags
  timeout          = var.functions.tool_target.timeout

  environment {
    variables = var.tool_environment
  }

  depends_on = [
    aws_cloudwatch_log_group.tool_target[0],
    aws_iam_role_policy.execution["tool_target"],
  ]
}

resource "aws_bedrockagentcore_agent_runtime" "agent" {
  count = local.create_install_runtime ? 1 : 0

  agent_runtime_name = local.names.runtime
  role_arn           = aws_iam_role.execution["runtime"].arn
  environment_variables = merge(var.runtime_environment, {
    HYPERSHELL_GATEWAY_URL = aws_bedrockagentcore_gateway.tools[0].gateway_url
  })
  tags = var.tags

  agent_runtime_artifact {
    container_configuration {
      container_uri = var.runtime.container_uri
    }
  }

  network_configuration {
    network_mode = "VPC"

    network_mode_config {
      subnets         = local.private_network.subnet_ids
      security_groups = local.private_network.runtime_security_group_ids
    }
  }

  protocol_configuration {
    server_protocol = var.runtime_server_protocol
  }

  request_header_configuration {
    request_header_allowlist = local.runtime_handoff_headers
  }

  lifecycle {
    precondition {
      condition     = var.private_network != null
      error_message = "The full Agent Runtime profile requires private_network."
    }
  }
}

resource "aws_bedrockagentcore_resource_policy" "runtime" {
  count = local.create_install_runtime ? 1 : 0

  policy       = local.runtime_invocation_boundary
  resource_arn = aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn

  lifecycle {
    precondition {
      condition     = local.entry_gateway_role_arn == aws_iam_role.execution["entry_gateway"].arn
      error_message = "The Runtime invocation boundary may allow only the entry Gateway role."
    }
  }
}

resource "aws_bedrockagentcore_gateway" "tools" {
  count = var.discovery_only ? 0 : 1

  authorizer_type = "CUSTOM_JWT"
  name            = local.names.gateway
  protocol_type   = "MCP"
  role_arn        = aws_iam_role.execution["gateway"].arn
  tags            = var.tags

  authorizer_configuration {
    custom_jwt_authorizer {
      discovery_url    = local.run_token_discovery_url
      allowed_audience = [var.run_token_authorizer.tool_gateway_audience]
    }
  }

  interceptor_configuration {
    interception_points = ["REQUEST", "RESPONSE"]

    interceptor {
      lambda {
        arn = aws_lambda_alias.interceptor[0].arn
      }
    }

    input_configuration {
      pass_request_headers = true
    }
  }

  dynamic "policy_engine_configuration" {
    for_each = var.policy_engine == null ? [] : [var.policy_engine]

    content {
      arn  = policy_engine_configuration.value.arn
      mode = policy_engine_configuration.value.mode
    }
  }

  depends_on = [aws_iam_role_policy.execution["gateway"]]
}
resource "aws_bedrockagentcore_gateway_target" "tools" {
  count = var.discovery_only ? 0 : 1

  gateway_identifier = aws_bedrockagentcore_gateway.tools[0].gateway_id
  name               = local.names.gateway_target

  credential_provider_configuration {
    gateway_iam_role {}
  }

  target_configuration {
    mcp {
      lambda {
        lambda_arn = aws_lambda_function.tool_target[0].arn

        tool_schema {
          dynamic "inline_payload" {
            for_each = { for tool in var.tools : tool.name => tool }

            content {
              name        = inline_payload.value.name
              description = inline_payload.value.description

              input_schema {
                type = "object"

                dynamic "property" {
                  for_each = inline_payload.value.input_properties

                  content {
                    name        = property.value.name
                    type        = property.value.type
                    description = property.value.description
                    required    = property.value.required
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  depends_on = [aws_iam_role_policy.execution["gateway"]]

  lifecycle {
    precondition {
      condition     = length(var.tools) > 0
      error_message = "tools must contain at least one definition."
    }
  }
}

resource "aws_cloudwatch_log_group" "api" {
  name              = var.names.log_group
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

resource "aws_cloudwatch_log_group" "private_enrollment" {
  name              = var.names.enrollment_log_group
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

locals {
  data_api_statement_timeout_seconds        = 45
  data_api_transaction_idle_timeout_seconds = 180
  data_api_transaction_max_seconds          = 3600
  database_secret_arn                       = local.node_postgres ? aws_db_instance.api[0].master_user_secret[0].secret_arn : aws_rds_cluster.api[0].master_user_secret[0].secret_arn
  database_resource_arn                     = local.data_api ? aws_rds_cluster.api[0].arn : null
  function_timeout                          = local.data_api ? max(var.function.timeout, local.data_api_statement_timeout_seconds + 15) : var.function.timeout
  public_origin_environment                 = var.runtime.public_origin == null ? {} : { PUBLIC_ORIGIN = var.runtime.public_origin }
  # CI run admission is optional. Each setting reaches the API only when the admin sets it; the API takes its default
  # profile for the rest.
  ci_oidc_issuer   = try(coalesce(var.runtime.ci_oidc_issuer), null)
  ci_oidc_audience = try(coalesce(var.runtime.ci_oidc_audience), null)
  ci_identity_environment = local.ci_oidc_issuer == null ? {} : { for name, value in {
    CI_OIDC_ISSUER           = local.ci_oidc_issuer
    CI_OIDC_AUDIENCE         = local.ci_oidc_audience
    CI_OIDC_JWKS_URI         = var.runtime.ci_oidc_jwks_uri
    CI_OIDC_ALGORITHMS       = var.runtime.ci_oidc_algorithms == null ? null : join(",", var.runtime.ci_oidc_algorithms)
    CI_OIDC_REPOSITORY_CLAIM = var.runtime.ci_oidc_repository_claim
    CI_OIDC_WORKFLOW_CLAIM   = var.runtime.ci_oidc_workflow_claim
  } : name => value if value != null }
  database_environment = local.node_postgres ? {
    DATABASE_SECRET_ARN = local.database_secret_arn
    DATABASE_NAME       = var.database_name
    DATABASE_HOST       = aws_db_instance.api[0].address
    DATABASE_PORT       = tostring(aws_db_instance.api[0].port)
    } : {
    DATABASE_DRIVER       = "aws-data-api"
    DATABASE_RESOURCE_ARN = local.database_resource_arn
    DATABASE_SECRET_ARN   = local.database_secret_arn
    DATABASE_NAME         = var.database_name
  }
}

moved {
  from = aws_security_group.lambda
  to   = aws_security_group.lambda[0]
}

moved {
  from = aws_security_group.database
  to   = aws_security_group.database[0]
}

moved {
  from = aws_vpc_security_group_egress_rule.lambda_https
  to   = aws_vpc_security_group_egress_rule.lambda_https[0]
}

moved {
  from = aws_vpc_security_group_egress_rule.lambda_database
  to   = aws_vpc_security_group_egress_rule.lambda_database[0]
}

moved {
  from = aws_vpc_security_group_ingress_rule.database_lambda
  to   = aws_vpc_security_group_ingress_rule.database_lambda[0]
}

moved {
  from = aws_db_subnet_group.api
  to   = aws_db_subnet_group.api[0]
}

moved {
  from = aws_db_instance.api
  to   = aws_db_instance.api[0]
}

resource "aws_security_group" "lambda" {
  count = local.node_postgres ? 1 : 0

  name   = var.names.lambda_security_group
  vpc_id = var.network.vpc_id
  tags   = var.tags
}

resource "aws_security_group" "database" {
  count = local.node_postgres ? 1 : 0

  name   = var.names.database_security_group
  vpc_id = var.network.vpc_id
  tags   = var.tags
}

resource "aws_vpc_security_group_egress_rule" "lambda_https" {
  count = local.node_postgres ? 1 : 0

  security_group_id = aws_security_group.lambda[0].id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  description       = var.network.egress_path
}

resource "aws_vpc_security_group_egress_rule" "lambda_database" {
  count = local.node_postgres ? 1 : 0

  security_group_id            = aws_security_group.lambda[0].id
  referenced_security_group_id = aws_security_group.database[0].id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "database_lambda" {
  count = local.node_postgres ? 1 : 0

  security_group_id            = aws_security_group.database[0].id
  referenced_security_group_id = aws_security_group.lambda[0].id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_db_subnet_group" "api" {
  count = local.node_postgres ? 1 : 0

  name       = var.names.database_subnet_group
  subnet_ids = local.api_private_subnet_ids
  tags       = var.tags

  lifecycle {
    precondition {
      condition     = length(local.api_private_subnet_ids) >= 2
      error_message = "The database subnet group requires at least two private subnets."
    }
    precondition {
      condition     = !contains(local.api_private_subnet_ids, try(var.managed_egress.public_subnet_id, ""))
      error_message = "The database subnet group cannot use the managed egress public subnet."
    }
  }
}

resource "aws_db_instance" "api" {
  count = local.node_postgres ? 1 : 0

  identifier                    = var.names.database
  engine                        = "postgres"
  engine_version                = var.database.engine_version
  instance_class                = var.database.instance_class
  allocated_storage             = var.database.allocated_storage
  max_allocated_storage         = var.database.max_allocated_storage
  storage_encrypted             = true
  db_name                       = var.database_name
  username                      = var.database_username
  manage_master_user_password   = true
  master_user_secret_kms_key_id = var.database_credential_kms_key_arn
  port                          = 5432
  publicly_accessible           = false
  multi_az                      = false
  backup_retention_period       = var.database.backup_retention_days
  deletion_protection           = var.database.deletion_protection
  skip_final_snapshot           = var.database.skip_final_snapshot
  final_snapshot_identifier     = var.database.skip_final_snapshot ? null : "${var.names.database}-final"
  db_subnet_group_name          = aws_db_subnet_group.api[0].name
  vpc_security_group_ids        = [aws_security_group.database[0].id]
  tags                          = var.tags
}

resource "aws_rds_cluster" "api" {
  count = local.data_api ? 1 : 0

  cluster_identifier            = var.names.database
  engine                        = "aurora-postgresql"
  engine_mode                   = "provisioned"
  engine_version                = var.data_api_database.engine_version
  database_name                 = var.database_name
  master_username               = var.database_username
  manage_master_user_password   = true
  master_user_secret_kms_key_id = var.database_credential_kms_key_arn
  enable_http_endpoint          = true
  storage_encrypted             = true
  backup_retention_period       = var.data_api_database.backup_retention_days
  deletion_protection           = var.data_api_database.deletion_protection
  copy_tags_to_snapshot         = true
  skip_final_snapshot           = var.data_api_database.skip_final_snapshot
  final_snapshot_identifier     = var.data_api_database.skip_final_snapshot ? null : "${var.names.database}-final"
  tags                          = var.tags

  serverlessv2_scaling_configuration {
    min_capacity             = var.data_api_database.min_capacity
    max_capacity             = var.data_api_database.max_capacity
    seconds_until_auto_pause = var.data_api_database.auto_pause_seconds
  }
}

resource "aws_rds_cluster_instance" "api" {
  count = local.data_api ? 1 : 0

  identifier                 = "${var.names.database}-writer"
  cluster_identifier         = aws_rds_cluster.api[0].id
  instance_class             = "db.serverless"
  engine                     = aws_rds_cluster.api[0].engine
  engine_version             = aws_rds_cluster.api[0].engine_version
  publicly_accessible        = false
  auto_minor_version_upgrade = true
  promotion_tier             = 0
  tags                       = var.tags
}

# Key on the policy documents, not their IDs, so an in-place policy edit restarts the wait.
resource "time_sleep" "iam_propagation" {
  create_duration = "15s"
  triggers = {
    api_policy_sha256                = sha256(aws_iam_role_policy.api.policy)
    private_enrollment_policy_sha256 = sha256(aws_iam_role_policy.private_enrollment.policy)
  }
}

resource "aws_lambda_function" "api" {
  function_name = var.names.function
  package_type  = "Image"
  image_uri     = var.container_image_uri
  role          = aws_iam_role.api.arn
  architectures = [var.function.architecture]
  memory_size   = var.function.memory_mb
  timeout       = local.function_timeout
  tags          = var.tags

  dynamic "vpc_config" {
    for_each = local.node_postgres ? [true] : []
    content {
      subnet_ids         = local.api_private_subnet_ids
      security_group_ids = [aws_security_group.lambda[0].id]
    }
  }

  lifecycle {
    precondition {
      condition     = !local.node_postgres || length(local.api_private_subnet_ids) >= 2
      error_message = "The API function requires at least two private subnets."
    }
    precondition {
      condition     = !local.node_postgres || !contains(local.api_private_subnet_ids, try(var.managed_egress.public_subnet_id, ""))
      error_message = "The API function cannot use the managed egress public subnet."
    }
  }

  environment {
    variables = merge(local.database_environment, local.public_origin_environment, local.ci_identity_environment, length(var.runtime.authority_overlap_keys) == 0 ? {} : {
      AUTHORITY_OVERLAP_KEYS_JSON = jsonencode(var.runtime.authority_overlap_keys)
      }, {
      AWS_LWA_ASYNC_INIT                       = "true"
      AUTHORITY_SIGNING_PRIVATE_KEY_SECRET_ARN = var.signing_secrets.authority_secret_arn
      RUN_TOKEN_SIGNING_PRIVATE_KEY_SECRET_ARN = var.signing_secrets.run_token_secret_arn
      GOVERNOR_LEASE_DURATION_SECONDS          = tostring(var.runtime.governor_lease_seconds)
      AUTHORITY_SIGNING_KEY_ID                 = var.runtime.authority_key_id
      AUTHORITY_FRESHNESS_VALID_FOR_SECONDS    = tostring(var.runtime.authority_freshness_seconds)
      TEST_RUN_VALID_FOR_SECONDS               = tostring(var.runtime.test_run_valid_seconds)
      AUTHORITY_ADMISSION_BEARER_SHA256        = var.runtime.authority_admission_bearer_sha256
      RUN_TOKEN_SIGNING_KEY_ID                 = var.runtime.run_token_key_id
      RUN_TOKEN_AUDIENCE                       = var.runtime.run_token_audience
      RUN_TOKEN_VALID_FOR_SECONDS              = tostring(var.runtime.run_token_valid_seconds)
      PORTAL_SERVICE_CLIENTS_JSON = jsonencode([
        for client in var.portal_clients : {
          tenantId     = client.tenant_id
          clientId     = client.client_id
          secretSha256 = client.secret_sha256
        }
      ])
      PORTAL_TOKEN_AUDIENCE          = var.runtime.portal_token_audience
      PORTAL_TOKEN_VALID_FOR_SECONDS = tostring(var.runtime.portal_token_valid_seconds)
      MODEL_GATEWAYS_JSON = jsonencode([
        for gateway in var.model_gateways : { host = gateway.host, label = gateway.label }
      ])
      TRUSTED_IDENTITY_PROVIDERS_JSON = jsonencode([
        for provider in var.trusted_identity_providers : merge({
          tenantId   = provider.tenant_id
          providerId = provider.provider_id
          issuer     = provider.issuer
          audiences  = provider.audiences
          algorithms = provider.algorithms
          claims = { for name, value in {
            subject       = provider.claims.subject
            email         = provider.claims.email
            emailVerified = provider.claims.email_verified
            name          = provider.claims.name
          } : name => value if value != null }
          requiredClaims    = provider.required_claims
          emailVerification = provider.email_verification
          linkByEmail       = provider.link_by_email
        }, provider.jwks_uri == null ? {} : { jwksUri = provider.jwks_uri })
      ])
      USER_TOKEN_VALID_FOR_SECONDS = tostring(var.user_token_valid_seconds)
    })
  }

  depends_on = [
    aws_cloudwatch_log_group.api,
    aws_iam_role_policy.api,
    time_sleep.iam_propagation,
  ]
}

resource "aws_lambda_function" "private_enrollment" {
  function_name = var.names.enrollment_function
  package_type  = "Image"
  image_uri     = var.container_image_uri
  role          = aws_iam_role.private_enrollment.arn
  architectures = [var.function.architecture]
  memory_size   = var.function.memory_mb
  timeout       = local.function_timeout
  tags          = var.tags

  image_config {
    command = ["node", "apps/api/src/private-enrollment-server.ts"]
  }

  dynamic "vpc_config" {
    for_each = local.node_postgres ? [true] : []
    content {
      subnet_ids         = local.api_private_subnet_ids
      security_group_ids = [aws_security_group.lambda[0].id]
    }
  }

  environment {
    variables = merge(local.database_environment, {
      AWS_LWA_ASYNC_INIT             = "true"
      AWS_LWA_ERROR_STATUS_CODES     = "409,500-599"
      AWS_LWA_PASS_THROUGH_PATH      = "/events"
      AWS_LWA_READINESS_CHECK_PATH   = "/health"
      ENROLLMENT_TOKEN_TTL_SECONDS   = tostring(var.private_enrollment.token_ttl_seconds)
      ENROLLMENT_TENANT_ID           = var.private_enrollment.tenant_id
      GOVERNOR_CREDENTIAL_SECRET_ARN = var.private_enrollment.credential_secret_arn
    })
  }

  lifecycle {
    precondition {
      condition     = !local.node_postgres || length(local.api_private_subnet_ids) >= 2
      error_message = "The private enrollment function requires at least two private subnets."
    }
    precondition {
      condition     = !local.node_postgres || !contains(local.api_private_subnet_ids, try(var.managed_egress.public_subnet_id, ""))
      error_message = "The private enrollment function cannot use the managed egress public subnet."
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.private_enrollment,
    aws_iam_role_policy.private_enrollment,
    time_sleep.iam_propagation,
  ]
}

resource "aws_lambda_function_url" "api" {
  function_name      = aws_lambda_function.api.function_name
  authorization_type = "NONE"
}

resource "aws_lambda_permission" "function_url" {
  statement_id           = "AllowPublicFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.api.function_name
  principal              = "*"
  function_url_auth_type = "NONE"

  # Lambda refuses concurrent changes to one function, so apply the URL and both permissions in turn.
  depends_on = [aws_lambda_function_url.api]
}

resource "aws_lambda_permission" "function_url_invoke" {
  statement_id             = "AllowPublicFunctionUrlInvoke"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.api.function_name
  principal                = "*"
  invoked_via_function_url = true

  depends_on = [aws_lambda_permission.function_url]
}

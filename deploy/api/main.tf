resource "aws_cloudwatch_log_group" "api" {
  name = var.names.log_group
  tags = var.tags
}

resource "aws_cloudwatch_log_group" "private_enrollment" {
  name = var.names.enrollment_log_group
  tags = var.tags
}

resource "aws_security_group" "lambda" {
  name   = var.names.lambda_security_group
  vpc_id = var.network.vpc_id
  tags   = var.tags
}

resource "aws_security_group" "database" {
  name   = var.names.database_security_group
  vpc_id = var.network.vpc_id
  tags   = var.tags
}

resource "aws_vpc_security_group_egress_rule" "lambda_https" {
  security_group_id = aws_security_group.lambda.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  description       = var.network.egress_path
}

resource "aws_vpc_security_group_egress_rule" "lambda_database" {
  security_group_id            = aws_security_group.lambda.id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "database_lambda" {
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.lambda.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_db_subnet_group" "api" {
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
  identifier                  = var.names.database
  engine                      = "postgres"
  engine_version              = var.database.engine_version
  instance_class              = var.database.instance_class
  allocated_storage           = var.database.allocated_storage
  max_allocated_storage       = var.database.max_allocated_storage
  storage_encrypted           = true
  db_name                     = var.database_name
  username                    = var.database_username
  manage_master_user_password = true
  port                        = 5432
  publicly_accessible         = false
  multi_az                    = false
  backup_retention_period     = var.database.backup_retention_days
  deletion_protection         = var.database.deletion_protection
  skip_final_snapshot         = var.database.skip_final_snapshot
  final_snapshot_identifier   = var.database.skip_final_snapshot ? null : "${var.names.database}-final"
  db_subnet_group_name        = aws_db_subnet_group.api.name
  vpc_security_group_ids      = [aws_security_group.database.id]
  tags                        = var.tags
}

resource "time_sleep" "iam_propagation" {
  create_duration = "15s"
  triggers = {
    api_policy_id                = aws_iam_role_policy.api.id
    private_enrollment_policy_id = aws_iam_role_policy.private_enrollment.id
  }
}

resource "aws_lambda_function" "api" {
  function_name = var.names.function
  package_type  = "Image"
  image_uri     = var.container_image_uri
  role          = aws_iam_role.api.arn
  architectures = [var.function.architecture]
  memory_size   = var.function.memory_mb
  timeout       = var.function.timeout
  tags          = var.tags

  vpc_config {
    subnet_ids         = local.api_private_subnet_ids
    security_group_ids = [aws_security_group.lambda.id]
  }

  lifecycle {
    precondition {
      condition     = length(local.api_private_subnet_ids) >= 2
      error_message = "The API function requires at least two private subnets."
    }
    precondition {
      condition     = !contains(local.api_private_subnet_ids, try(var.managed_egress.public_subnet_id, ""))
      error_message = "The API function cannot use the managed egress public subnet."
    }
  }

  environment {
    variables = {
      DATABASE_SECRET_ARN                      = aws_db_instance.api.master_user_secret[0].secret_arn
      DATABASE_NAME                            = var.database_name
      DATABASE_HOST                            = aws_db_instance.api.address
      DATABASE_PORT                            = tostring(aws_db_instance.api.port)
      AUTHORITY_SIGNING_PRIVATE_KEY_SECRET_ARN = var.signing_secrets.authority_secret_arn
      RUN_TOKEN_SIGNING_PRIVATE_KEY_SECRET_ARN = var.signing_secrets.run_token_secret_arn
      GOVERNOR_LEASE_DURATION_SECONDS          = tostring(var.runtime.governor_lease_seconds)
      AUTHORITY_SIGNING_KEY_ID                 = var.runtime.authority_key_id
      AUTHORITY_FRESHNESS_VALID_FOR_SECONDS    = tostring(var.runtime.authority_freshness_seconds)
      AUTHORITY_ADMISSION_BEARER_SHA256        = var.runtime.authority_admission_bearer_sha256
      GITHUB_OIDC_ISSUER                       = var.runtime.github_oidc_issuer
      GITHUB_OIDC_AUDIENCE                     = var.runtime.github_oidc_audience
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
    }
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
  timeout       = var.function.timeout
  tags          = var.tags

  image_config {
    command = ["node", "apps/api/src/private-enrollment-server.ts"]
  }

  vpc_config {
    subnet_ids         = local.api_private_subnet_ids
    security_group_ids = [aws_security_group.lambda.id]
  }

  environment {
    variables = {
      AWS_LWA_ERROR_STATUS_CODES     = "409,500-599"
      AWS_LWA_PASS_THROUGH_PATH      = "/events"
      AWS_LWA_READINESS_CHECK_PATH   = "/health"
      DATABASE_HOST                  = aws_db_instance.api.address
      DATABASE_NAME                  = var.database_name
      DATABASE_PORT                  = tostring(aws_db_instance.api.port)
      DATABASE_SECRET_ARN            = aws_db_instance.api.master_user_secret[0].secret_arn
      ENROLLMENT_TOKEN_TTL_SECONDS   = tostring(var.private_enrollment.token_ttl_seconds)
      ENROLLMENT_TENANT_ID           = var.private_enrollment.tenant_id
      GOVERNOR_CREDENTIAL_SECRET_ARN = var.private_enrollment.credential_secret_arn
    }
  }

  lifecycle {
    precondition {
      condition     = length(local.api_private_subnet_ids) >= 2
      error_message = "The private enrollment function requires at least two private subnets."
    }
    precondition {
      condition     = !contains(local.api_private_subnet_ids, try(var.managed_egress.public_subnet_id, ""))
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
}

resource "aws_lambda_permission" "function_url_invoke" {
  statement_id             = "AllowPublicFunctionUrlInvoke"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.api.function_name
  principal                = "*"
  invoked_via_function_url = true
}

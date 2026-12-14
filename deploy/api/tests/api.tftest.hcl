mock_provider "aws" {
  override_during = plan

  mock_data "aws_partition" {
    defaults = {
      dns_suffix = "amazonaws.com"
      partition  = "aws"
    }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_db_instance" {
    defaults = {
      master_user_secret = [{
        kms_key_id    = ""
        secret_arn    = "arn:aws:secretsmanager:us-east-2:123456789012:secret:database"
        secret_status = "active"
      }]
      address = "database.example.test"
      port    = 5432
    }
  }
  mock_resource "aws_rds_cluster" {
    defaults = {
      arn = "arn:aws:rds:us-east-2:123456789012:cluster:example-api-db"
      master_user_secret = [{
        kms_key_id    = "arn:aws:kms:us-east-2:123456789012:key/database"
        secret_arn    = "arn:aws:secretsmanager:us-east-2:123456789012:secret:data-api-database"
        secret_status = "active"
      }]
    }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = {
      arn = "arn:aws:logs:us-east-2:123456789012:log-group:/aws/lambda/example-api"
    }
  }
}

mock_provider "time" {}

variables {
  aws_region          = "us-east-2"
  container_image_uri = "registry.example.invalid/api@sha256:fixture"
  database_name       = "hypershell"
  database_username   = "api_admin"
  names = {
    function                = "example-api"
    role                    = "example-api-role"
    policy                  = "example-api-policy"
    log_group               = "/aws/lambda/example-api"
    database                = "example-api-db"
    database_subnet_group   = "example-api-db-subnets"
    lambda_security_group   = "example-api-lambda"
    database_security_group = "example-api-database"
    enrollment_function     = "example-api-enrollment"
    enrollment_role         = "example-api-enrollment-role"
    enrollment_policy       = "example-api-enrollment-policy"
    enrollment_log_group    = "/aws/lambda/example-api-enrollment"
  }
  network = {
    vpc_id             = "vpc-12345678"
    private_subnet_ids = ["subnet-11111111", "subnet-22222222"]
    egress_path        = "Existing managed egress for HTTPS traffic."
  }
  signing_secrets = {
    authority_secret_arn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:authority"
    run_token_secret_arn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:run-token"
    kms_key_arns         = ["arn:aws:kms:us-east-2:123456789012:key/example"]
  }
  runtime = {
    authority_admission_bearer_sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    authority_key_id                  = "authority-key-1"
    authority_freshness_seconds       = 60
    governor_lease_seconds            = 90
    ci_oidc_issuer                    = "https://token.actions.example.test"
    ci_oidc_audience                  = "hypershell-api"
    run_token_key_id                  = "run-token-key-1"
    run_token_audience                = "hypershell-gateway"
    run_token_valid_seconds           = 300
    portal_token_audience             = "hypershell-portal"
    portal_token_valid_seconds        = 300
    public_origin                     = "https://api.example.test"
  }
  portal_clients = [{
    tenant_id     = "tenant-one"
    client_id     = "portal-client-one"
    secret_sha256 = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
  }]
  private_enrollment = {
    credential_secret_arn  = "arn:aws:secretsmanager:us-east-2:123456789012:secret:governor-credential"
    credential_kms_key_arn = "arn:aws:kms:us-east-2:123456789012:key/governor-credential"
    tenant_id              = "tenant-one"
    token_ttl_seconds      = 600
  }
  tags = { Service = "api" }
}

run "hosts_the_api_with_managed_credentials" {
  command = plan

  variables {
    log_retention_days = 30
  }

  override_resource {
    target          = aws_db_instance.api[0]
    override_during = plan
    values = {
      master_user_secret = [{
        kms_key_id    = ""
        secret_arn    = "arn:aws:secretsmanager:us-east-2:123456789012:secret:database"
        secret_status = "active"
      }]
      address = "database.example.test"
      port    = 5432
    }
  }

  override_resource {
    target          = aws_security_group.lambda[0]
    override_during = plan
    values          = { id = "sg-lambda" }
  }

  assert {
    condition     = aws_lambda_function.api.package_type == "Image" && aws_lambda_function.api.image_uri == var.container_image_uri
    error_message = "The API must use the supplied immutable container image."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["PUBLIC_ORIGIN"] == var.runtime.public_origin &&
      aws_cloudwatch_log_group.api.retention_in_days == var.log_retention_days &&
      aws_cloudwatch_log_group.private_enrollment.retention_in_days == var.log_retention_days
    )
    error_message = "The API must use the configured public origin and both function log groups must use the configured retention period."
  }

  assert {
    condition     = aws_lambda_function_url.api.authorization_type == "NONE"
    error_message = "The Function URL must expose discovery and JWKS while application routes authenticate their callers."
  }

  assert {
    condition = (
      aws_lambda_permission.function_url.action == "lambda:InvokeFunctionUrl" &&
      aws_lambda_permission.function_url.function_url_auth_type == "NONE" &&
      aws_lambda_permission.function_url_invoke.action == "lambda:InvokeFunction" &&
      aws_lambda_permission.function_url_invoke.function_url_auth_type == null &&
      aws_lambda_permission.function_url_invoke.invoked_via_function_url
    )
    error_message = "The URL permission must carry the auth type, while the URL-only InvokeFunction permission must omit it."
  }

  assert {
    condition = (
      time_sleep.iam_propagation.create_duration == "15s" &&
      length(time_sleep.iam_propagation.triggers) == 2 &&
      time_sleep.iam_propagation.triggers["api_policy_sha256"] == sha256(aws_iam_role_policy.api.policy) &&
      time_sleep.iam_propagation.triggers["private_enrollment_policy_sha256"] == sha256(aws_iam_role_policy.private_enrollment.policy)
    )
    error_message = "Lambda creation must wait after both role policies are attached, and any change to either policy document must restart that wait."
  }

  assert {
    condition     = toset(aws_lambda_function.api.vpc_config[0].subnet_ids) == toset(var.network.private_subnet_ids)
    error_message = "The API must run only in the supplied private subnets."
  }

  assert {
    condition = (
      aws_db_instance.api[0].manage_master_user_password &&
      aws_db_instance.api[0].storage_encrypted &&
      !aws_db_instance.api[0].publicly_accessible &&
      aws_db_instance.api[0].engine == "postgres"
    )
    error_message = "PostgreSQL must use an RDS-managed password, encrypted storage, and no public endpoint."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["DATABASE_HOST"] == "database.example.test" &&
      aws_lambda_function.api.environment[0].variables["DATABASE_PORT"] == "5432" &&
      aws_lambda_function.private_enrollment.environment[0].variables["DATABASE_HOST"] == "database.example.test" &&
      aws_lambda_function.private_enrollment.environment[0].variables["DATABASE_PORT"] == "5432"
    )
    error_message = "Both Lambda functions must receive the database address and port from RDS."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AUTHORITY_SIGNING_PRIVATE_KEY_SECRET_ARN"] == var.signing_secrets.authority_secret_arn &&
      aws_lambda_function.api.environment[0].variables["RUN_TOKEN_SIGNING_PRIVATE_KEY_SECRET_ARN"] == var.signing_secrets.run_token_secret_arn &&
      contains(keys(aws_lambda_function.api.environment[0].variables), "DATABASE_SECRET_ARN") &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "DATABASE_URL") &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "AUTHORITY_SIGNING_PRIVATE_KEY") &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "AUTHORITY_OVERLAP_KEYS_JSON") &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "RUN_TOKEN_SIGNING_PRIVATE_KEY")
    )
    error_message = "Lambda must receive only secret coordinates, never database or signing credentials."
  }

  assert {
    condition     = try(aws_lambda_function.api.environment[0].variables["AWS_LWA_ASYNC_INIT"], "") == "true"
    error_message = "The API must allow the web adapter to finish a long cold start asynchronously."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["PORTAL_TOKEN_AUDIENCE"] == var.runtime.portal_token_audience &&
      aws_lambda_function.api.environment[0].variables["PORTAL_TOKEN_VALID_FOR_SECONDS"] == tostring(var.runtime.portal_token_valid_seconds) &&
      aws_lambda_function.api.environment[0].variables["PORTAL_SERVICE_CLIENTS_JSON"] == jsonencode([{
        tenantId     = var.portal_clients[0].tenant_id
        clientId     = var.portal_clients[0].client_id
        secretSha256 = var.portal_clients[0].secret_sha256
      }])
    )
    error_message = "The API must receive only tenant-bound portal client digests and token settings."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["TRUSTED_IDENTITY_PROVIDERS_JSON"] == "[]" &&
      aws_lambda_function.api.environment[0].variables["USER_TOKEN_VALID_FOR_SECONDS"] == "300"
    )
    error_message = "End-user sign-in must stay unconfigured, with the default user token lifetime, unless providers are given."
  }

  assert {
    condition     = aws_lambda_function.api.environment[0].variables["MODEL_GATEWAYS_JSON"] == "[]"
    error_message = "No model gateway is named unless one is configured."
  }

  assert {
    condition = (
      length(aws_subnet.api_private) == 0 &&
      length(aws_eip.api) == 0 &&
      length(aws_nat_gateway.api) == 0 &&
      length(aws_route_table.api_private) == 0 &&
      length(aws_route.api_nat) == 0 &&
      length(aws_route_table_association.api_private) == 0
    )
    error_message = "Managed egress must create no resources unless it is explicitly configured."
  }

  assert {
    condition = (
      aws_vpc_security_group_ingress_rule.database_lambda[0].from_port == 5432 &&
      aws_vpc_security_group_ingress_rule.database_lambda[0].to_port == 5432 &&
      aws_vpc_security_group_egress_rule.lambda_database[0].from_port == 5432 &&
      aws_vpc_security_group_egress_rule.lambda_database[0].to_port == 5432 &&
      aws_vpc_security_group_egress_rule.lambda_https[0].from_port == 443 &&
      aws_vpc_security_group_egress_rule.lambda_https[0].to_port == 443
    )
    error_message = "The database must accept PostgreSQL only from Lambda, whose only public egress rule is HTTPS."
  }

  assert {
    condition = toset(one([
      for statement in jsondecode(aws_iam_role_policy.api.policy).Statement : statement.Resource
      if toset(statement.Action) == toset(["secretsmanager:GetSecretValue"])
      ])) == toset([
      "arn:aws:secretsmanager:us-east-2:123456789012:secret:database",
      var.signing_secrets.authority_secret_arn,
      var.signing_secrets.run_token_secret_arn,
    ])
    error_message = "The API role must read only the database and two configured signing secrets."
  }

  assert {
    condition = toset(one([
      for statement in jsondecode(aws_iam_role_policy.api.policy).Statement : statement.Resource
      if toset(statement.Action) == toset(["kms:Decrypt"])
    ])) == toset(var.signing_secrets.kms_key_arns)
    error_message = "The API role must decrypt only with the configured KMS keys."
  }

  assert {
    condition = toset(one([
      for statement in jsondecode(aws_iam_role_policy.api.policy).Statement : statement.Action
      if contains(statement.Action, "ec2:CreateNetworkInterface")
      ])) == toset([
      "ec2:AssignPrivateIpAddresses",
      "ec2:CreateNetworkInterface",
      "ec2:DeleteNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DescribeSubnets",
      "ec2:UnassignPrivateIpAddresses",
    ])
    error_message = "The API role must have the exact Lambda VPC network-interface actions."
  }

  assert {
    condition = (
      aws_lambda_function.private_enrollment.package_type == "Image" &&
      aws_lambda_function.private_enrollment.image_uri == var.container_image_uri &&
      length(aws_lambda_function.private_enrollment.image_config[0].command) == 2 &&
      aws_lambda_function.private_enrollment.image_config[0].command[0] == "node" &&
      aws_lambda_function.private_enrollment.image_config[0].command[1] == "apps/api/src/private-enrollment-server.ts" &&
      toset(aws_lambda_function.private_enrollment.vpc_config[0].subnet_ids) == toset(var.network.private_subnet_ids) &&
      length(aws_lambda_function.private_enrollment.vpc_config[0].security_group_ids) == 1 &&
      contains(aws_lambda_function.private_enrollment.vpc_config[0].security_group_ids, "sg-lambda")
    )
    error_message = "Private enrollment must use the same image through its one-shot command in the API VPC."
  }

  assert {
    condition = (
      aws_lambda_function.private_enrollment.environment[0].variables["DATABASE_SECRET_ARN"] == "arn:aws:secretsmanager:us-east-2:123456789012:secret:database" &&
      aws_lambda_function.private_enrollment.environment[0].variables["GOVERNOR_CREDENTIAL_SECRET_ARN"] == var.private_enrollment.credential_secret_arn &&
      aws_lambda_function.private_enrollment.environment[0].variables["ENROLLMENT_TENANT_ID"] == var.private_enrollment.tenant_id &&
      aws_lambda_function.private_enrollment.environment[0].variables["ENROLLMENT_TOKEN_TTL_SECONDS"] == tostring(var.private_enrollment.token_ttl_seconds) &&
      try(aws_lambda_function.private_enrollment.environment[0].variables["AWS_LWA_ASYNC_INIT"], "") == "true" &&
      toset(keys(aws_lambda_function.private_enrollment.environment[0].variables)) == toset([
        "AWS_LWA_ASYNC_INIT",
        "AWS_LWA_ERROR_STATUS_CODES",
        "AWS_LWA_PASS_THROUGH_PATH",
        "AWS_LWA_READINESS_CHECK_PATH",
        "DATABASE_HOST",
        "DATABASE_NAME",
        "DATABASE_PORT",
        "DATABASE_SECRET_ARN",
        "ENROLLMENT_TENANT_ID",
        "ENROLLMENT_TOKEN_TTL_SECONDS",
        "GOVERNOR_CREDENTIAL_SECRET_ARN",
      ]) &&
      !contains(keys(aws_lambda_function.private_enrollment.environment[0].variables), "DATABASE_URL") &&
      length([
        for key in keys(aws_lambda_function.private_enrollment.environment[0].variables) : key
        if strcontains(key, "CREDENTIAL") && key != "GOVERNOR_CREDENTIAL_SECRET_ARN"
      ]) == 0
    )
    error_message = "Private enrollment must receive only database and credential secret coordinates, never credential values."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.private_enrollment.policy).Statement : statement.Action
      ])) == toset([
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "ec2:AssignPrivateIpAddresses",
      "ec2:CreateNetworkInterface",
      "ec2:DeleteNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DescribeSubnets",
      "ec2:UnassignPrivateIpAddresses",
      "secretsmanager:GetSecretValue",
      "secretsmanager:PutSecretValue",
      "kms:Encrypt",
      "kms:GenerateDataKey",
    ])
    error_message = "Private enrollment must have only logging, VPC attachment, its two exact secret actions, and credential-key encryption."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.private_enrollment.policy).Statement : statement.Resource
      if toset(statement.Action) == toset(["secretsmanager:GetSecretValue"])
    ]) == ["arn:aws:secretsmanager:us-east-2:123456789012:secret:database"]
    error_message = "Private enrollment must read only the RDS-managed database secret."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.private_enrollment.policy).Statement : statement.Resource
      if toset(statement.Action) == toset(["secretsmanager:PutSecretValue"])
    ]) == [var.private_enrollment.credential_secret_arn]
    error_message = "Private enrollment must write only the configured Governor credential secret."
  }

  assert {
    condition = alltrue([
      for statement in jsondecode(aws_iam_role_policy.private_enrollment.policy).Statement :
      alltrue([
        for action in statement.Action :
        !startswith(lower(action), "secretsmanager:") || contains([
          "secretsmanager:getsecretvalue",
          "secretsmanager:putsecretvalue",
        ], lower(action))
      ])
    ])
    error_message = "Private enrollment must have no other Secrets Manager access, including wildcards."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.private_enrollment.policy).Statement : statement
      if toset(statement.Action) == toset(["kms:Encrypt", "kms:GenerateDataKey"])
      ]) == {
      Effect   = "Allow"
      Action   = ["kms:GenerateDataKey", "kms:Encrypt"]
      Resource = [var.private_enrollment.credential_kms_key_arn]
      Condition = {
        StringEquals = {
          "kms:ViaService" = "secretsmanager.${var.aws_region}.${data.aws_partition.current.dns_suffix}"
        }
      }
    }
    error_message = "Private enrollment must encrypt only through Secrets Manager with the configured credential key."
  }

  assert {
    condition = alltrue([
      for statement in jsondecode(aws_iam_role_policy.private_enrollment.policy).Statement :
      !anytrue([for action in statement.Action : startswith(lower(action), "kms:")]) || statement.Resource != ["*"]
    ])
    error_message = "Private enrollment must never receive wildcard KMS resources."
  }

}

run "preserves_logs_indefinitely_by_default" {
  command = plan

  assert {
    condition = (
      aws_cloudwatch_log_group.api.retention_in_days == 0 &&
      aws_cloudwatch_log_group.private_enrollment.retention_in_days == 0
    )
    error_message = "Both function log groups must preserve logs indefinitely when retention is not configured."
  }
}

run "hosts_the_api_over_the_data_api_without_runtime_networking" {
  command = plan

  variables {
    database_driver                 = "aws-data-api"
    database_credential_kms_key_arn = "arn:aws:kms:us-east-2:123456789012:key/database"
    network                         = null
    managed_egress                  = null
  }

  override_resource {
    target          = aws_rds_cluster.api[0]
    override_during = plan
    values = {
      arn = "arn:aws:rds:us-east-2:123456789012:cluster:example-api-db"
      master_user_secret = [{
        kms_key_id    = "arn:aws:kms:us-east-2:123456789012:key/database"
        secret_arn    = "arn:aws:secretsmanager:us-east-2:123456789012:secret:data-api-database"
        secret_status = "active"
      }]
    }
  }

  assert {
    condition = (
      length(aws_db_instance.api) == 0 &&
      length(aws_rds_cluster.api) == 1 &&
      length(aws_rds_cluster_instance.api) == 1 &&
      length(aws_security_group.lambda) == 0 &&
      length(aws_security_group.database) == 0 &&
      length(aws_db_subnet_group.api) == 0 &&
      length(aws_lambda_function.api.vpc_config) == 0 &&
      length(aws_lambda_function.private_enrollment.vpc_config) == 0 &&
      length(aws_subnet.api_private) == 0 &&
      length(aws_eip.api) == 0 &&
      length(aws_nat_gateway.api) == 0 &&
      length(aws_route_table.api_private) == 0
    )
    error_message = "The Data API option must run both Lambda functions without VPC attachment or managed NAT resources."
  }

  assert {
    condition = (
      aws_lambda_function.api.timeout == 60 &&
      aws_lambda_function.private_enrollment.timeout == 60 &&
      aws_lambda_function.api.timeout > local.data_api_statement_timeout_seconds &&
      aws_lambda_function.api.timeout < local.data_api_transaction_idle_timeout_seconds &&
      aws_lambda_function.api.timeout < local.data_api_transaction_max_seconds
    )
    error_message = "Data API callers must allow the 45-second statement timeout plus response time while staying within the three-minute idle and one-hour transaction timeouts."
  }

  assert {
    condition = (
      aws_rds_cluster.api[0].engine == "aurora-postgresql" &&
      aws_rds_cluster.api[0].engine_mode == "provisioned" &&
      aws_rds_cluster.api[0].enable_http_endpoint &&
      aws_rds_cluster.api[0].storage_encrypted &&
      aws_rds_cluster.api[0].deletion_protection == var.data_api_database.deletion_protection &&
      aws_rds_cluster.api[0].backup_retention_period == var.data_api_database.backup_retention_days &&
      aws_rds_cluster.api[0].master_user_secret_kms_key_id == var.database_credential_kms_key_arn &&
      aws_rds_cluster_instance.api[0].instance_class == "db.serverless" &&
      !aws_rds_cluster_instance.api[0].publicly_accessible
    )
    error_message = "The Data API database must be private, encrypted Aurora Serverless v2 with configurable protection and backups."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["DATABASE_DRIVER"] == "aws-data-api" &&
      aws_lambda_function.api.environment[0].variables["DATABASE_RESOURCE_ARN"] == "arn:aws:rds:us-east-2:123456789012:cluster:example-api-db" &&
      aws_lambda_function.api.environment[0].variables["DATABASE_SECRET_ARN"] == "arn:aws:secretsmanager:us-east-2:123456789012:secret:data-api-database" &&
      aws_lambda_function.api.environment[0].variables["DATABASE_NAME"] == var.database_name &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "DATABASE_HOST") &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "DATABASE_PORT") &&
      aws_lambda_function.private_enrollment.environment[0].variables["DATABASE_DRIVER"] == "aws-data-api" &&
      aws_lambda_function.private_enrollment.environment[0].variables["DATABASE_RESOURCE_ARN"] == "arn:aws:rds:us-east-2:123456789012:cluster:example-api-db" &&
      !contains(keys(aws_lambda_function.private_enrollment.environment[0].variables), "DATABASE_HOST") &&
      !contains(keys(aws_lambda_function.private_enrollment.environment[0].variables), "DATABASE_PORT")
    )
    error_message = "Both Lambda functions must receive only the Data API coordinates."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.api.policy).Statement : statement.Resource
      if toset(statement.Action) == toset([
        "rds-data:BeginTransaction",
        "rds-data:CommitTransaction",
        "rds-data:ExecuteStatement",
        "rds-data:RollbackTransaction",
      ])
    ]) == ["arn:aws:rds:us-east-2:123456789012:cluster:example-api-db"]
    error_message = "The API role must use only the exact four transactional Data API actions on its cluster."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.api.policy).Statement : statement
      if toset(statement.Action) == toset(["kms:Decrypt"]) && can(statement.Condition)
      ]) == {
      Effect   = "Allow"
      Action   = ["kms:Decrypt"]
      Resource = [var.database_credential_kms_key_arn]
      Condition = {
        StringEquals = {
          "kms:ViaService" = "secretsmanager.${var.aws_region}.${data.aws_partition.current.dns_suffix}"
        }
      }
    }
    error_message = "The API role must decrypt the database credential only with its exact key through regional Secrets Manager."
  }

  assert {
    condition = (
      length(flatten([
        for statement in jsondecode(aws_iam_role_policy.api.policy).Statement : [
          for action in statement.Action : action if startswith(action, "ec2:")
        ]
      ])) == 0 &&
      one([
        for statement in jsondecode(aws_iam_role_policy.private_enrollment.policy).Statement : statement.Resource
        if toset(statement.Action) == toset([
          "rds-data:BeginTransaction",
          "rds-data:CommitTransaction",
          "rds-data:ExecuteStatement",
          "rds-data:RollbackTransaction",
        ])
      ]) == ["arn:aws:rds:us-east-2:123456789012:cluster:example-api-db"]
    )
    error_message = "Data API roles must have no VPC actions and private enrollment must use only the selected cluster."
  }
}

run "omits_private_enrollment_kms_without_a_customer_key" {
  command = plan

  variables {
    private_enrollment = {
      credential_secret_arn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:governor-credential"
      tenant_id             = "tenant-one"
      token_ttl_seconds     = 600
    }
  }

  assert {
    condition = length([
      for statement in jsondecode(aws_iam_role_policy.private_enrollment.policy).Statement : statement
      if anytrue([for action in statement.Action : startswith(lower(action), "kms:")])
    ]) == 0
    error_message = "Private enrollment must receive no KMS permissions when no credential key is configured."
  }
}

run "keeps_cross_account_enrollment_identity_permissions_exact" {
  command = plan

  variables {
    private_enrollment = {
      credential_secret_arn  = "arn:aws:secretsmanager:us-east-2:210987654321:secret:governor-credential"
      credential_kms_key_arn = "arn:aws:kms:us-east-2:210987654321:key/governor-credential"
      tenant_id              = "tenant-one"
      token_ttl_seconds      = 600
    }
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.private_enrollment.policy).Statement : statement.Resource
      if toset(statement.Action) == toset(["secretsmanager:PutSecretValue"])
    ]) == [var.private_enrollment.credential_secret_arn]
    error_message = "Cross-account enrollment must write only the configured credential secret ARN."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.private_enrollment.policy).Statement : statement
      if toset(statement.Action) == toset(["kms:Encrypt", "kms:GenerateDataKey"])
      ]) == {
      Effect   = "Allow"
      Action   = ["kms:GenerateDataKey", "kms:Encrypt"]
      Resource = [var.private_enrollment.credential_kms_key_arn]
      Condition = {
        StringEquals = {
          "kms:ViaService" = "secretsmanager.${var.aws_region}.${data.aws_partition.current.dns_suffix}"
        }
      }
    }
    error_message = "Cross-account enrollment must encrypt only with the configured key through regional Secrets Manager."
  }
}

run "creates_opt_in_managed_egress" {
  command = plan

  variables {
    network = {
      vpc_id      = "vpc-12345678"
      egress_path = "Opt-in managed egress for HTTPS traffic."
    }
    managed_egress = {
      public_subnet_id = "subnet-public"
      eip_name         = "example-api-egress-ip"
      nat_gateway_name = "example-api-egress"
      route_table_name = "example-api-private"
      private_subnets = [
        {
          name              = "example-api-private-a"
          availability_zone = "us-east-2a"
          cidr_block        = "10.0.16.0/24"
        },
        {
          name              = "example-api-private-b"
          availability_zone = "us-east-2b"
          cidr_block        = "10.0.17.0/24"
        },
      ]
    }
  }

  override_resource {
    target          = aws_db_instance.api[0]
    override_during = plan
    values = {
      master_user_secret = [{
        kms_key_id    = ""
        secret_arn    = "arn:aws:secretsmanager:us-east-2:123456789012:secret:database"
        secret_status = "active"
      }]
    }
  }

  override_resource {
    target          = aws_subnet.api_private["example-api-private-a"]
    override_during = plan
    values          = { id = "subnet-private-a" }
  }

  override_resource {
    target          = aws_subnet.api_private["example-api-private-b"]
    override_during = plan
    values          = { id = "subnet-private-b" }
  }

  override_resource {
    target          = aws_nat_gateway.api[0]
    override_during = plan
    values          = { id = "nat-example" }
  }

  override_resource {
    target          = aws_eip.api[0]
    override_during = plan
    values          = { id = "eipalloc-example" }
  }

  override_resource {
    target          = aws_route_table.api_private[0]
    override_during = plan
    values          = { id = "rtb-private" }
  }

  assert {
    condition = (
      length(aws_subnet.api_private) == 2 &&
      length(aws_eip.api) == 1 &&
      length(aws_nat_gateway.api) == 1 &&
      length(aws_route_table.api_private) == 1 &&
      length(aws_route.api_nat) == 1 &&
      length(aws_route_table_association.api_private) == 2
    )
    error_message = "Opt-in managed egress must create exactly two private subnets, one EIP, one NAT gateway, one route table, one default route, and two associations."
  }

  assert {
    condition = (
      aws_subnet.api_private["example-api-private-a"].availability_zone == "us-east-2a" &&
      aws_subnet.api_private["example-api-private-a"].cidr_block == "10.0.16.0/24" &&
      !aws_subnet.api_private["example-api-private-a"].map_public_ip_on_launch &&
      aws_subnet.api_private["example-api-private-a"].tags["Name"] == "example-api-private-a" &&
      aws_subnet.api_private["example-api-private-b"].availability_zone == "us-east-2b" &&
      aws_subnet.api_private["example-api-private-b"].cidr_block == "10.0.17.0/24" &&
      !aws_subnet.api_private["example-api-private-b"].map_public_ip_on_launch &&
      aws_subnet.api_private["example-api-private-b"].tags["Name"] == "example-api-private-b"
    )
    error_message = "Managed subnets must use the configured CIDRs and AZs without public IP assignment."
  }

  assert {
    condition = (
      aws_eip.api[0].domain == "vpc" &&
      aws_eip.api[0].tags["Name"] == var.managed_egress.eip_name &&
      aws_nat_gateway.api[0].allocation_id == "eipalloc-example" &&
      aws_nat_gateway.api[0].subnet_id == var.managed_egress.public_subnet_id &&
      aws_nat_gateway.api[0].tags["Name"] == var.managed_egress.nat_gateway_name &&
      aws_route_table.api_private[0].tags["Name"] == var.managed_egress.route_table_name &&
      aws_route.api_nat[0].destination_cidr_block == "0.0.0.0/0" &&
      aws_route.api_nat[0].nat_gateway_id == aws_nat_gateway.api[0].id
    )
    error_message = "The private route table must send its default route through the NAT gateway in the existing public subnet."
  }

  assert {
    condition = (
      aws_route_table_association.api_private["example-api-private-a"].subnet_id == "subnet-private-a" &&
      aws_route_table_association.api_private["example-api-private-a"].route_table_id == "rtb-private" &&
      aws_route_table_association.api_private["example-api-private-b"].subnet_id == "subnet-private-b" &&
      aws_route_table_association.api_private["example-api-private-b"].route_table_id == "rtb-private"
    )
    error_message = "Each created private subnet must be associated with the created private route table."
  }

  assert {
    condition = (
      toset(aws_lambda_function.api.vpc_config[0].subnet_ids) == toset(["subnet-private-a", "subnet-private-b"]) &&
      toset(aws_lambda_function.private_enrollment.vpc_config[0].subnet_ids) == toset(["subnet-private-a", "subnet-private-b"]) &&
      toset(aws_db_subnet_group.api[0].subnet_ids) == toset(["subnet-private-a", "subnet-private-b"]) &&
      !contains(aws_lambda_function.api.vpc_config[0].subnet_ids, var.managed_egress.public_subnet_id) &&
      !contains(aws_lambda_function.private_enrollment.vpc_config[0].subnet_ids, var.managed_egress.public_subnet_id) &&
      !contains(aws_db_subnet_group.api[0].subnet_ids, var.managed_egress.public_subnet_id) &&
      !aws_db_instance.api[0].publicly_accessible
    )
    error_message = "Both Lambda functions and RDS must use only the created private subnets, and RDS must remain private."
  }
}

run "refuses_a_public_runtime_subnet" {
  command = plan

  variables {
    network = {
      vpc_id      = "vpc-12345678"
      egress_path = "Opt-in managed egress for HTTPS traffic."
    }
    managed_egress = {
      public_subnet_id = "subnet-public"
      eip_name         = "example-api-egress-ip"
      nat_gateway_name = "example-api-egress"
      route_table_name = "example-api-private"
      private_subnets = [
        {
          name              = "example-api-private-a"
          availability_zone = "us-east-2a"
          cidr_block        = "10.0.16.0/24"
        },
        {
          name              = "example-api-private-b"
          availability_zone = "us-east-2b"
          cidr_block        = "10.0.17.0/24"
        },
      ]
    }
  }

  override_resource {
    target          = aws_subnet.api_private["example-api-private-a"]
    override_during = plan
    values          = { id = "subnet-public" }
  }

  override_resource {
    target          = aws_subnet.api_private["example-api-private-b"]
    override_during = plan
    values          = { id = "subnet-private-b" }
  }

  expect_failures = [
    aws_db_subnet_group.api[0],
  ]
}

run "refuses_an_implicit_egress_path" {
  command = plan

  variables {
    network = {
      vpc_id             = "vpc-12345678"
      private_subnet_ids = ["subnet-11111111", "subnet-22222222"]
      egress_path        = ""
    }
  }

  expect_failures = [var.network]
}

run "passes_trusted_identity_providers_to_the_api" {
  command = plan

  variables {
    trusted_identity_providers = [
      {
        tenant_id          = "tenant-one"
        provider_id        = "directory"
        issuer             = "https://directory.example.test"
        audiences          = ["portal-client"]
        algorithms         = ["RS256"]
        email_verification = "not_required"
        link_by_email      = true
      },
      {
        tenant_id       = "tenant-one"
        provider_id     = "accounts"
        issuer          = "https://accounts.example.test"
        audiences       = ["accounts-client"]
        jwks_uri        = "https://accounts.example.test/keys"
        algorithms      = ["RS256", "ES256"]
        claims          = { email = "mail" }
        required_claims = { hd = "example.test" }
      },
    ]
    user_token_valid_seconds = 86400
  }

  assert {
    condition = jsondecode(aws_lambda_function.api.environment[0].variables["TRUSTED_IDENTITY_PROVIDERS_JSON"]) == jsondecode(jsonencode([
      {
        tenantId          = "tenant-one"
        providerId        = "directory"
        issuer            = "https://directory.example.test"
        audiences         = ["portal-client"]
        algorithms        = ["RS256"]
        claims            = {}
        requiredClaims    = {}
        emailVerification = "not_required"
        linkByEmail       = true
      },
      {
        tenantId          = "tenant-one"
        providerId        = "accounts"
        issuer            = "https://accounts.example.test"
        audiences         = ["accounts-client"]
        jwksUri           = "https://accounts.example.test/keys"
        algorithms        = ["RS256", "ES256"]
        claims            = { email = "mail" }
        requiredClaims    = { hd = "example.test" }
        emailVerification = "required"
        linkByEmail       = false
      },
    ]))
    error_message = "Each trusted identity provider must reach the API with its configured fields and safe defaults."
  }

  assert {
    condition     = aws_lambda_function.api.environment[0].variables["USER_TOKEN_VALID_FOR_SECONDS"] == "86400"
    error_message = "The configured user token lifetime must reach the API."
  }
}

run "refuses_unsafe_or_ambiguous_identity_providers" {
  command = plan

  variables {
    trusted_identity_providers = [
      {
        tenant_id   = "tenant-one"
        provider_id = "directory"
        issuer      = "https://directory.example.test"
        audiences   = ["portal-client"]
        algorithms  = ["HS256"]
      },
    ]
  }

  expect_failures = [var.trusted_identity_providers]
}

run "refuses_a_non_https_identity_provider_issuer" {
  command = plan

  variables {
    trusted_identity_providers = [
      {
        tenant_id   = "tenant-one"
        provider_id = "directory"
        issuer      = "http://directory.example.test"
        audiences   = ["portal-client"]
        algorithms  = ["RS256"]
      },
    ]
  }

  expect_failures = [var.trusted_identity_providers]
}

run "refuses_one_issuer_and_audience_for_two_providers" {
  command = plan

  variables {
    trusted_identity_providers = [
      {
        tenant_id   = "tenant-one"
        provider_id = "directory"
        issuer      = "https://directory.example.test"
        audiences   = ["portal-client"]
        algorithms  = ["RS256"]
      },
      {
        tenant_id   = "tenant-two"
        provider_id = "directory"
        issuer      = "https://directory.example.test"
        audiences   = ["portal-client"]
        algorithms  = ["RS256"]
      },
    ]
  }

  expect_failures = [var.trusted_identity_providers]
}

run "refuses_an_unknown_email_verification_policy" {
  command = plan

  variables {
    trusted_identity_providers = [
      {
        tenant_id          = "tenant-one"
        provider_id        = "directory"
        issuer             = "https://directory.example.test"
        audiences          = ["portal-client"]
        algorithms         = ["RS256"]
        email_verification = "sometimes"
      },
    ]
  }

  expect_failures = [var.trusted_identity_providers]
}

run "refuses_an_out_of_range_user_token_lifetime" {
  command = plan

  variables {
    user_token_valid_seconds = 86401
  }

  expect_failures = [var.user_token_valid_seconds]
}

run "refuses_an_identity_provider_issuer_with_user_info" {
  command = plan

  variables {
    trusted_identity_providers = [
      {
        tenant_id   = "tenant-one"
        provider_id = "directory"
        issuer      = "https://user:secret@directory.example.test"
        audiences   = ["portal-client"]
        algorithms  = ["RS256"]
      },
    ]
  }

  expect_failures = [var.trusted_identity_providers]
}

run "refuses_a_bare_or_credentialed_jwks_uri" {
  command = plan

  variables {
    trusted_identity_providers = [
      {
        tenant_id   = "tenant-one"
        provider_id = "directory"
        issuer      = "https://directory.example.test"
        audiences   = ["portal-client"]
        algorithms  = ["RS256"]
        jwks_uri    = "https://"
      },
    ]
  }

  expect_failures = [var.trusted_identity_providers]
}

run "refuses_an_empty_claim_mapping" {
  command = plan

  variables {
    trusted_identity_providers = [
      {
        tenant_id   = "tenant-one"
        provider_id = "directory"
        issuer      = "https://directory.example.test"
        audiences   = ["portal-client"]
        algorithms  = ["RS256"]
        claims      = { email = "" }
      },
    ]
  }

  expect_failures = [var.trusted_identity_providers]
}

run "refuses_an_empty_required_claim_value" {
  command = plan

  variables {
    trusted_identity_providers = [
      {
        tenant_id       = "tenant-one"
        provider_id     = "directory"
        issuer          = "https://directory.example.test"
        audiences       = ["portal-client"]
        algorithms      = ["RS256"]
        required_claims = { hd = "" }
      },
    ]
  }

  expect_failures = [var.trusted_identity_providers]
}

run "passes_configured_model_gateways_to_the_api" {
  command = plan

  variables {
    model_gateways = [{ host = "litellm.example.test", label = "HyperShell LiteLLM" }]
  }

  assert {
    condition = jsondecode(aws_lambda_function.api.environment[0].variables["MODEL_GATEWAYS_JSON"]) == jsondecode(jsonencode([
      { host = "litellm.example.test", label = "HyperShell LiteLLM" },
    ]))
    error_message = "Configured model gateways must reach the API as host and label only."
  }
}

run "refuses_a_model_gateway_that_is_not_a_bare_host" {
  command = plan

  variables {
    model_gateways = [{ host = "https://litellm.example.test/v1", label = "HyperShell LiteLLM" }]
  }

  expect_failures = [var.model_gateways]
}

run "refuses_a_model_gateway_label_with_a_control_character" {
  command = plan

  variables {
    model_gateways = [{ host = "litellm.example.test", label = "Lite\tLLM" }]
  }

  expect_failures = [var.model_gateways]
}

run "refuses_duplicate_model_gateway_hosts" {
  command = plan

  variables {
    model_gateways = [
      { host = "litellm.example.test", label = "First" },
      { host = "LiteLLM.example.test", label = "Second" },
    ]
  }

  expect_failures = [var.model_gateways]
}

run "passes_authority_overlap_keys_to_the_api_only_when_set" {
  command = plan

  variables {
    runtime = merge(var.runtime, {
      authority_overlap_keys = {
        "authority-key-0" = {
          kty = "OKP"
          crv = "Ed25519"
          x   = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"
        }
      }
    })
  }

  assert {
    condition = jsondecode(aws_lambda_function.api.environment[0].variables["AUTHORITY_OVERLAP_KEYS_JSON"]) == {
      "authority-key-0" = {
        crv = "Ed25519"
        kty = "OKP"
        x   = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"
      }
    }
    error_message = "The API must publish the configured overlap public keys."
  }
}

# The CI identity issuer and audience reach the API under neutral names.
run "passes_the_ci_identity_issuer_and_audience_to_the_api" {
  command = plan

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables.CI_OIDC_ISSUER == "https://token.actions.example.test" &&
      aws_lambda_function.api.environment[0].variables.CI_OIDC_AUDIENCE == "hypershell-api" &&
      # Unset profile settings never reach the API, so it keeps its default profile: today's inputs plan no change.
      toset([for name in keys(aws_lambda_function.api.environment[0].variables) : name if startswith(name, "CI_OIDC_")]) ==
      toset(["CI_OIDC_ISSUER", "CI_OIDC_AUDIENCE"])
    )
    error_message = "The API must receive the CI identity issuer and audience, and no unset profile setting."
  }
}

# For one release, an install that still sets the earlier field names gets the same settings. The neutral
# names win where both are set.
run "accepts_the_earlier_ci_identity_field_names_for_one_release" {
  command = plan

  variables {
    runtime = {
      authority_admission_bearer_sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
      authority_key_id                  = "authority-key-1"
      authority_freshness_seconds       = 60
      governor_lease_seconds            = 90
      github_oidc_issuer                = "https://token.actions.example.test"
      github_oidc_audience              = "hypershell-api"
      run_token_key_id                  = "run-token-key-1"
      run_token_audience                = "hypershell-gateway"
      run_token_valid_seconds           = 300
      portal_token_audience             = "hypershell-portal"
      portal_token_valid_seconds        = 300
      public_origin                     = "https://api.example.test"
    }
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables.CI_OIDC_ISSUER == "https://token.actions.example.test" &&
      aws_lambda_function.api.environment[0].variables.CI_OIDC_AUDIENCE == "hypershell-api"
    )
    error_message = "The earlier field names must still configure the CI identity for one release."
  }
}

# CI run admission is optional: without an issuer and audience the plan succeeds and the API gets no CI setting.
run "plans_without_a_ci_identity" {
  command = plan

  variables {
    runtime = {
      authority_admission_bearer_sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
      authority_key_id                  = "authority-key-1"
      authority_freshness_seconds       = 60
      governor_lease_seconds            = 90
      run_token_key_id                  = "run-token-key-1"
      run_token_audience                = "hypershell-gateway"
      run_token_valid_seconds           = 300
      portal_token_audience             = "hypershell-portal"
      portal_token_valid_seconds        = 300
      public_origin                     = "https://api.example.test"
    }
  }

  assert {
    condition = length([
      for name in keys(aws_lambda_function.api.environment[0].variables) : name if startswith(name, "CI_OIDC_")
    ]) == 0
    error_message = "Without a CI identity the API must receive no CI setting."
  }
}

# The admin's CI identity profile reaches the API exactly as set.
run "passes_an_admin_set_ci_identity_profile" {
  command = plan

  variables {
    runtime = merge(var.runtime, {
      ci_oidc_jwks_uri         = "https://keys.example.test/jwks"
      ci_oidc_algorithms       = ["ES256", "RS256"]
      ci_oidc_repository_claim = "project_id"
      ci_oidc_workflow_claim   = "ci_config_ref_uri"
    })
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables.CI_OIDC_JWKS_URI == "https://keys.example.test/jwks" &&
      aws_lambda_function.api.environment[0].variables.CI_OIDC_ALGORITHMS == "ES256,RS256" &&
      aws_lambda_function.api.environment[0].variables.CI_OIDC_REPOSITORY_CLAIM == "project_id" &&
      aws_lambda_function.api.environment[0].variables.CI_OIDC_WORKFLOW_CLAIM == "ci_config_ref_uri"
    )
    error_message = "The API must receive the admin's CI identity profile."
  }
}

run "refuses_ci_identity_settings_without_an_issuer" {
  command = plan

  variables {
    runtime = {
      authority_admission_bearer_sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
      authority_key_id                  = "authority-key-1"
      authority_freshness_seconds       = 60
      governor_lease_seconds            = 90
      ci_oidc_workflow_claim            = "workflow"
      run_token_key_id                  = "run-token-key-1"
      run_token_audience                = "hypershell-gateway"
      run_token_valid_seconds           = 300
      portal_token_audience             = "hypershell-portal"
      portal_token_valid_seconds        = 300
      public_origin                     = "https://api.example.test"
    }
  }

  expect_failures = [var.runtime]
}

run "refuses_a_plain_http_ci_keys_url" {
  command = plan

  variables {
    runtime = merge(var.runtime, { ci_oidc_jwks_uri = "http://keys.example.test/jwks" })
  }

  expect_failures = [var.runtime]
}

run "refuses_a_symmetric_ci_algorithm" {
  command = plan

  variables {
    runtime = merge(var.runtime, { ci_oidc_algorithms = ["HS256"] })
  }

  expect_failures = [var.runtime]
}

run "refuses_half_a_ci_identity" {
  command = plan

  variables {
    runtime = {
      authority_admission_bearer_sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
      authority_key_id                  = "authority-key-1"
      authority_freshness_seconds       = 60
      governor_lease_seconds            = 90
      ci_oidc_issuer                    = "https://token.actions.example.test"
      run_token_key_id                  = "run-token-key-1"
      run_token_audience                = "hypershell-gateway"
      run_token_valid_seconds           = 300
      portal_token_audience             = "hypershell-portal"
      portal_token_valid_seconds        = 300
      public_origin                     = "https://api.example.test"
    }
  }

  expect_failures = [var.runtime]
}

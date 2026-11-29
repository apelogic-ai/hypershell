mock_provider "aws" {
  override_during = plan

  mock_data "aws_partition" {
    defaults = { partition = "aws" }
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
    }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = {
      arn = "arn:aws:logs:us-east-2:123456789012:log-group:/aws/lambda/example-api"
    }
  }
}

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
    github_oidc_issuer                = "https://token.actions.example.test"
    github_oidc_audience              = "hypershell-api"
    run_token_key_id                  = "run-token-key-1"
    run_token_audience                = "hypershell-gateway"
    run_token_valid_seconds           = 300
  }
  tags = { Service = "api" }
}

run "hosts_the_api_with_managed_credentials" {
  command = plan

  override_resource {
    target          = aws_db_instance.api
    override_during = plan
    values = {
      master_user_secret = [{
        kms_key_id    = ""
        secret_arn    = "arn:aws:secretsmanager:us-east-2:123456789012:secret:database"
        secret_status = "active"
      }]
    }
  }

  assert {
    condition     = aws_lambda_function.api.package_type == "Image" && aws_lambda_function.api.image_uri == var.container_image_uri
    error_message = "The API must use the supplied immutable container image."
  }

  assert {
    condition     = aws_lambda_function_url.api.authorization_type == "NONE"
    error_message = "The Function URL must expose discovery and JWKS while application routes authenticate their callers."
  }

  assert {
    condition     = toset(aws_lambda_function.api.vpc_config[0].subnet_ids) == toset(var.network.private_subnet_ids)
    error_message = "The API must run only in the supplied private subnets."
  }

  assert {
    condition = (
      aws_db_instance.api.manage_master_user_password &&
      aws_db_instance.api.storage_encrypted &&
      !aws_db_instance.api.publicly_accessible &&
      aws_db_instance.api.engine == "postgres"
    )
    error_message = "PostgreSQL must use an RDS-managed password, encrypted storage, and no public endpoint."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AUTHORITY_SIGNING_PRIVATE_KEY_SECRET_ARN"] == var.signing_secrets.authority_secret_arn &&
      aws_lambda_function.api.environment[0].variables["RUN_TOKEN_SIGNING_PRIVATE_KEY_SECRET_ARN"] == var.signing_secrets.run_token_secret_arn &&
      contains(keys(aws_lambda_function.api.environment[0].variables), "DATABASE_SECRET_ARN") &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "DATABASE_URL") &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "AUTHORITY_SIGNING_PRIVATE_KEY") &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "RUN_TOKEN_SIGNING_PRIVATE_KEY")
    )
    error_message = "Lambda must receive only secret coordinates, never database or signing credentials."
  }

  assert {
    condition     = length(regexall("resource\\s+\"aws_(nat_gateway|eip|route)\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 0
    error_message = "The module must consume the declared egress path without creating network egress infrastructure."
  }

  assert {
    condition = (
      aws_vpc_security_group_ingress_rule.database_lambda.from_port == 5432 &&
      aws_vpc_security_group_ingress_rule.database_lambda.to_port == 5432 &&
      aws_vpc_security_group_egress_rule.lambda_database.from_port == 5432 &&
      aws_vpc_security_group_egress_rule.lambda_database.to_port == 5432 &&
      aws_vpc_security_group_egress_rule.lambda_https.from_port == 443 &&
      aws_vpc_security_group_egress_rule.lambda_https.to_port == 443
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

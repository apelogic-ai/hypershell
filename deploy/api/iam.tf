data "aws_partition" "current" {}

locals {
  lambda_assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = ["sts:AssumeRole"]
      Principal = { Service = ["lambda.amazonaws.com"] }
    }]
  })

  data_api_actions = [
    "rds-data:BeginTransaction",
    "rds-data:CommitTransaction",
    "rds-data:ExecuteStatement",
    "rds-data:RollbackTransaction",
  ]
  lambda_vpc_actions = [
    "ec2:AssignPrivateIpAddresses",
    "ec2:CreateNetworkInterface",
    "ec2:DeleteNetworkInterface",
    "ec2:DescribeNetworkInterfaces",
    "ec2:DescribeSubnets",
    "ec2:UnassignPrivateIpAddresses",
  ]
  secret_arns = [
    local.database_secret_arn,
    var.signing_secrets.authority_secret_arn,
    var.signing_secrets.run_token_secret_arn,
  ]
  database_kms_decrypt_statement = var.database_credential_kms_key_arn == null ? [] : [{
    Effect   = "Allow"
    Action   = ["kms:Decrypt"]
    Resource = [var.database_credential_kms_key_arn]
    Condition = {
      StringEquals = {
        "kms:ViaService" = "secretsmanager.${var.aws_region}.${data.aws_partition.current.dns_suffix}"
      }
    }
  }]

  api_policy = {
    Version = "2012-10-17"
    Statement = concat(
      [{
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["${aws_cloudwatch_log_group.api.arn}:*"]
      }],
      local.node_postgres ? [{
        Effect   = "Allow"
        Action   = local.lambda_vpc_actions
        Resource = ["*"]
        }] : [{
        Effect   = "Allow"
        Action   = local.data_api_actions
        Resource = [local.database_resource_arn]
      }],
      [{
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = local.secret_arns
      }],
      length(var.signing_secrets.kms_key_arns) == 0 ? [] : [{
        Effect   = "Allow"
        Action   = ["kms:Decrypt"]
        Resource = var.signing_secrets.kms_key_arns
      }],
      local.database_kms_decrypt_statement,
    )
  }

  private_enrollment_policy = {
    Version = "2012-10-17"
    Statement = concat(
      [{
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["${aws_cloudwatch_log_group.private_enrollment.arn}:*"]
      }],
      local.node_postgres ? [{
        Effect   = "Allow"
        Action   = local.lambda_vpc_actions
        Resource = ["*"]
        }] : [{
        Effect   = "Allow"
        Action   = local.data_api_actions
        Resource = [local.database_resource_arn]
      }],
      [{
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = [local.database_secret_arn]
        }, {
        Effect   = "Allow"
        Action   = ["secretsmanager:PutSecretValue"]
        Resource = [var.private_enrollment.credential_secret_arn]
      }],
      var.private_enrollment.credential_kms_key_arn == null ? [] : [{
        Effect   = "Allow"
        Action   = ["kms:GenerateDataKey", "kms:Encrypt"]
        Resource = [var.private_enrollment.credential_kms_key_arn]
        Condition = {
          StringEquals = {
            "kms:ViaService" = "secretsmanager.${var.aws_region}.${data.aws_partition.current.dns_suffix}"
          }
        }
      }],
      local.database_kms_decrypt_statement,
    )
  }
}

resource "aws_iam_role" "api" {
  name               = var.names.role
  assume_role_policy = local.lambda_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role_policy" "api" {
  name   = var.names.policy
  role   = aws_iam_role.api.id
  policy = jsonencode(local.api_policy)
}

resource "aws_iam_role" "private_enrollment" {
  name               = var.names.enrollment_role
  assume_role_policy = local.lambda_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role_policy" "private_enrollment" {
  name   = var.names.enrollment_policy
  role   = aws_iam_role.private_enrollment.id
  policy = jsonencode(local.private_enrollment_policy)
}

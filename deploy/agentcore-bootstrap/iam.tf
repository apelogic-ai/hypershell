locals {
  lambda_assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["sts:AssumeRole"]
      Principal = {
        Service = ["lambda.amazonaws.com"]
      }
    }]
  })

  execution_role_inventory = {
    governor_bootstrap = {
      role_name          = var.names.role
      policy_name        = var.names.policy
      assume_role_policy = local.lambda_assume_role_policy
    }
  }

  execution_role_policies = {
    governor_bootstrap = {
      statements = concat(
        [
          {
            Effect   = "Allow"
            Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
            Resource = ["${aws_cloudwatch_log_group.governor_bootstrap.arn}:*"]
          },
          {
            Effect = "Allow"
            Action = [
              "secretsmanager:GetSecretValue",
              "secretsmanager:PutSecretValue",
            ]
            Resource = [var.governor_credential_secret.secret_arn]
          },
        ],
        var.governor_credential_secret.kms_key_arn == null ? [] : [{
          Effect = "Allow"
          Action = [
            "kms:Decrypt",
            "kms:GenerateDataKey",
          ]
          Resource = [var.governor_credential_secret.kms_key_arn]
        }],
      )
    }
  }
}

resource "aws_iam_role" "execution" {
  for_each = local.execution_role_inventory

  name               = each.value.role_name
  assume_role_policy = each.value.assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role_policy" "execution" {
  for_each = local.execution_role_inventory

  name = each.value.policy_name
  role = aws_iam_role.execution[each.key].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = local.execution_role_policies[each.key].statements
  })
}

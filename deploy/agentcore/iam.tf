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

  gateway_assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["sts:AssumeRole"]
      Principal = {
        Service = ["bedrock-agentcore.amazonaws.com"]
      }
      Condition = {
        StringEquals = {
          "aws:SourceAccount" = data.aws_caller_identity.current.account_id
        }
        ArnLike = {
          "aws:SourceArn" = "arn:${data.aws_partition.current.partition}:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:gateway/*"
        }
      }
    }]
  })

  runtime_assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["sts:AssumeRole"]
      Principal = {
        Service = ["bedrock-agentcore.amazonaws.com"]
      }
      Condition = {
        StringEquals = {
          "aws:SourceAccount" = data.aws_caller_identity.current.account_id
        }
        ArnLike = {
          "aws:SourceArn" = "arn:${data.aws_partition.current.partition}:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:runtime/*"
        }
      }
    }]
  })

  governor_qualified_arn   = "arn:${data.aws_partition.current.partition}:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${var.names.governor_function}:*"
  governor_role_arn        = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:role/${var.names.governor_role}"
  interceptor_function_arn = "arn:${data.aws_partition.current.partition}:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${var.names.interceptor_function}"
  tool_function_arn        = "arn:${data.aws_partition.current.partition}:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${var.names.tool_function}"
  runtime_log_group_arn    = "arn:${data.aws_partition.current.partition}:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:/aws/bedrock-agentcore/runtimes/${var.names.runtime}-*"

  runtime_invocation_boundary = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Deny"
      Action    = "bedrock-agentcore:InvokeAgentRuntime*"
      Principal = "*"
      Resource  = aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn
      Condition = {
        ArnNotEquals = {
          "aws:PrincipalArn" = local.governor_role_arn
        }
      }
    }]
  })
}

resource "aws_iam_role" "interceptor" {
  name               = var.names.interceptor_role
  assume_role_policy = local.lambda_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role" "governor" {
  name               = var.names.governor_role
  assume_role_policy = local.lambda_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role" "governor_bootstrap" {
  name               = var.names.governor_bootstrap_role
  assume_role_policy = local.lambda_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role" "governor_renewal" {
  name               = var.names.governor_renewal_role
  assume_role_policy = local.lambda_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role" "tool_target" {
  name               = var.names.tool_role
  assume_role_policy = local.lambda_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role" "runtime" {
  name               = var.names.runtime_role
  assume_role_policy = local.runtime_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role" "gateway" {
  name               = var.names.gateway_role
  assume_role_policy = local.gateway_assume_role_policy
  tags               = var.tags
}

locals {
  execution_role_policies = {
    interceptor = {
      name = var.names.interceptor_policy
      role = aws_iam_role.interceptor.id
      statements = [
        {
          Effect   = "Allow"
          Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
          Resource = ["${aws_cloudwatch_log_group.interceptor.arn}:*"]
        },
        {
          Effect   = "Allow"
          Action   = ["dynamodb:GetItem"]
          Resource = [aws_dynamodb_table.authority.arn]
        },
      ]
    }

    governor = {
      name = var.names.governor_policy
      role = aws_iam_role.governor.id
      statements = concat(
        [
          {
            Effect   = "Allow"
            Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
            Resource = ["${aws_cloudwatch_log_group.governor.arn}:*"]
          },
          {
            Effect = "Allow"
            Action = [
              "lambda:CheckpointDurableExecution",
              "lambda:GetDurableExecutionState",
            ]
            Resource = [local.governor_qualified_arn]
          },
          {
            Effect   = "Allow"
            Action   = ["dynamodb:PutItem"]
            Resource = [aws_dynamodb_table.authority.arn]
          },
          {
            Effect   = "Allow"
            Action   = ["secretsmanager:GetSecretValue"]
            Resource = [var.governor_credential_secret.secret_arn]
          },
        ],
        var.governor_credential_secret.kms_key_arn == null ? [] : [{
          Effect   = "Allow"
          Action   = ["kms:Decrypt"]
          Resource = [var.governor_credential_secret.kms_key_arn]
        }],
      )
    }

    governor_bootstrap = {
      name = var.names.governor_bootstrap_policy
      role = aws_iam_role.governor_bootstrap.id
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
          Effect   = "Allow"
          Action   = ["kms:Decrypt"]
          Resource = [var.governor_credential_secret.kms_key_arn]
        }],
      )
    }

    governor_renewal = {
      name = var.names.governor_renewal_policy
      role = aws_iam_role.governor_renewal.id
      statements = concat(
        [
          {
            Effect   = "Allow"
            Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
            Resource = ["${aws_cloudwatch_log_group.governor_renewal.arn}:*"]
          },
          {
            Effect   = "Allow"
            Action   = ["secretsmanager:GetSecretValue"]
            Resource = [var.governor_credential_secret.secret_arn]
          },
        ],
        var.governor_credential_secret.kms_key_arn == null ? [] : [{
          Effect   = "Allow"
          Action   = ["kms:Decrypt"]
          Resource = [var.governor_credential_secret.kms_key_arn]
        }],
      )
    }

    tool_target = {
      name = var.names.tool_policy
      role = aws_iam_role.tool_target.id
      statements = [{
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["${aws_cloudwatch_log_group.tool_target.arn}:*"]
      }]
    }

    runtime = {
      name = var.names.runtime_policy
      role = aws_iam_role.runtime.id
      statements = concat(
        [
          {
            Effect   = "Allow"
            Action   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
            Resource = [var.runtime.ecr_repository_arn]
          },
          {
            Effect   = "Allow"
            Action   = ["ecr:GetAuthorizationToken"]
            Resource = ["*"]
          },
          {
            Effect   = "Allow"
            Action   = ["logs:DescribeLogStreams", "logs:CreateLogGroup", "logs:PutResourcePolicy"]
            Resource = [local.runtime_log_group_arn]
          },
          {
            Effect   = "Allow"
            Action   = ["logs:DescribeLogGroups"]
            Resource = ["arn:${data.aws_partition.current.partition}:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*"]
          },
          {
            Effect   = "Allow"
            Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
            Resource = ["${local.runtime_log_group_arn}:log-stream:*"]
          },
          {
            Effect = "Allow"
            Action = [
              "xray:GetSamplingRules",
              "xray:GetSamplingTargets",
              "xray:PutTelemetryRecords",
              "xray:PutTraceSegments",
            ]
            Resource = ["*"]
          },
          {
            Effect   = "Allow"
            Action   = ["cloudwatch:PutMetricData"]
            Resource = ["*"]
            Condition = {
              StringEquals = {
                "cloudwatch:namespace" = "bedrock-agentcore"
              }
            }
          },
        ],
        length(var.runtime.model_arns) == 0 ? [] : [{
          Effect   = "Allow"
          Action   = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
          Resource = var.runtime.model_arns
        }],
      )
    }

    gateway = {
      name = var.names.gateway_policy
      role = aws_iam_role.gateway.id
      statements = [{
        Effect = "Allow"
        Action = ["lambda:InvokeFunction"]
        Resource = [
          local.interceptor_function_arn,
          local.tool_function_arn,
        ]
      }]
    }
  }
}

resource "aws_iam_role_policy" "execution" {
  for_each = local.execution_role_policies

  name = each.value.name
  role = each.value.role
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = each.value.statements
  })
}

resource "aws_iam_role_policy" "governor_runtime" {
  count = var.governor_invoke_runtime ? 1 : 0

  name = var.names.governor_runtime_policy
  role = aws_iam_role.governor.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["bedrock-agentcore:InvokeAgentRuntime*"]
      Resource = [aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn]
    }]
  })
}

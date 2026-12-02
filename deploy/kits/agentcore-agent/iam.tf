data "aws_partition" "current" {}

data "aws_caller_identity" "current" {}

data "aws_region" "current" {}

locals {
  image_registry             = split("/", var.container_image_uri)[0]
  image_registry_parts       = split(".", local.image_registry)
  image_repository_reference = join("/", slice(split("/", var.container_image_uri), 1, length(split("/", var.container_image_uri))))
  image_repository_name      = split(":", split("@", local.image_repository_reference)[0])[0]
  image_repository_arn       = "arn:${data.aws_partition.current.partition}:ecr:${local.image_registry_parts[3]}:${local.image_registry_parts[0]}:repository/${local.image_repository_name}"

  runtime_name  = "${var.name_prefix}_runtime"
  endpoint_name = "${var.name_prefix}_endpoint"
  gateway_name  = "${var.name_prefix}-gateway"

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
          "aws:SourceArn" = "arn:${data.aws_partition.current.partition}:bedrock-agentcore:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:runtime/*"
        }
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
          "aws:SourceArn" = "arn:${data.aws_partition.current.partition}:bedrock-agentcore:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:gateway/*"
        }
      }
    }]
  })

  runtime_log_group_arn = "arn:${data.aws_partition.current.partition}:logs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:log-group:/aws/bedrock-agentcore/runtimes/${local.runtime_name}-*"
}

resource "aws_iam_role" "runtime" {
  name               = "${var.name_prefix}-agent-runtime"
  assume_role_policy = local.runtime_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role_policy" "runtime" {
  name = "${var.name_prefix}-agent-runtime"
  role = aws_iam_role.runtime.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Effect   = "Allow"
        Action   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
        Resource = [local.image_repository_arn]
      },
      {
        Effect   = "Allow"
        Action   = ["ecr:GetAuthorizationToken"]
        Resource = ["*"]
      },
      {
        Effect = "Allow"
        Action = [
          "logs:CreateLogGroup",
          "logs:DescribeLogStreams",
          "logs:PutResourcePolicy",
        ]
        Resource = [local.runtime_log_group_arn]
      },
      {
        Effect   = "Allow"
        Action   = ["logs:DescribeLogGroups"]
        Resource = ["arn:${data.aws_partition.current.partition}:logs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:log-group:*"]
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
      ], var.inference_resource_arn == null ? [] : [
      {
        Effect = "Allow"
        Action = [
          "bedrock:InvokeModel",
          "bedrock:InvokeModelWithResponseStream",
        ]
        Resource = [var.inference_resource_arn]
      },
    ])
  })
}

resource "aws_iam_role" "gateway" {
  count = var.gateway == null ? 0 : 1

  name               = "${var.name_prefix}-agent-gateway"
  assume_role_policy = local.gateway_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role_policy" "gateway_interceptor" {
  count = var.gateway == null || var.gateway.interceptor == null ? 0 : 1

  name = "${var.name_prefix}-agent-gateway-interceptor"
  role = aws_iam_role.gateway[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["lambda:InvokeFunction"]
      Resource = [var.gateway.interceptor.lambda_arn]
    }]
  })
}

data "aws_iam_session_context" "current" {
  arn = data.aws_caller_identity.current.arn
}

locals {
  runtime_run_token_header = "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token"
  runtime_admission_marker = "X-Hypershell-Admission-Marker"
  runtime_handoff_headers  = [local.runtime_run_token_header, local.runtime_admission_marker]
}

resource "aws_kms_key" "run_token" {
  count = var.discovery_only ? 0 : 1

  customer_master_key_spec = "ECC_NIST_P256"
  description              = "Signs in-account run tokens."
  key_usage                = "SIGN_VERIFY"
  multi_region             = false
  tags                     = var.tags
}

data "aws_kms_public_key" "run_token" {
  count = var.discovery_only ? 0 : 1

  key_id = aws_kms_key.run_token[0].arn
}

data "external" "run_token_jwk" {
  count = var.discovery_only ? 0 : 1

  program = ["python3", "${path.module}/scripts/ec_public_key_to_jwk.py"]
  query = {
    pem = data.aws_kms_public_key.run_token[0].public_key_pem
  }
}

resource "aws_s3_bucket" "run_token_issuer" {
  count = var.discovery_only ? 0 : 1

  bucket = var.names.run_token_issuer_bucket
  tags   = var.tags
}

resource "aws_s3_bucket_public_access_block" "run_token_issuer" {
  count = var.discovery_only ? 0 : 1

  bucket                  = aws_s3_bucket.run_token_issuer[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_cloudfront_origin_access_control" "run_token_issuer" {
  count = var.discovery_only ? 0 : 1

  name                              = var.names.run_token_issuer_oac
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "run_token_issuer" {
  count = var.discovery_only ? 0 : 1

  enabled     = true
  price_class = "PriceClass_100"
  tags        = var.tags

  origin {
    domain_name              = aws_s3_bucket.run_token_issuer[0].bucket_regional_domain_name
    origin_id                = "run-token-issuer"
    origin_access_control_id = aws_cloudfront_origin_access_control.run_token_issuer[0].id
  }

  default_cache_behavior {
    target_origin_id       = "run-token-issuer"
    viewer_protocol_policy = "https-only"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    cache_policy_id        = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

locals {
  run_token_issuer        = var.discovery_only ? "" : "https://${aws_cloudfront_distribution.run_token_issuer[0].domain_name}"
  run_token_discovery_url = var.discovery_only ? "" : "${local.run_token_issuer}/.well-known/openid-configuration"
  run_token_issuer_object_arns = var.discovery_only ? [] : [
    "${aws_s3_bucket.run_token_issuer[0].arn}/.well-known/openid-configuration",
    "${aws_s3_bucket.run_token_issuer[0].arn}/.well-known/jwks.json",
  ]
  run_token_jwk_metadata = {
    alg = "ES256"
    crv = "P-256"
    kty = "EC"
    use = "sig"
  }
}

resource "aws_s3_bucket_policy" "run_token_issuer" {
  count = var.discovery_only ? 0 : 1

  bucket = aws_s3_bucket.run_token_issuer[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.run_token_issuer[0].arn}/*"
        Condition = {
          StringEquals = {
            "AWS:SourceArn" = aws_cloudfront_distribution.run_token_issuer[0].arn
          }
        }
      },
      {
        Effect    = "Allow"
        Principal = { AWS = data.aws_iam_session_context.current.issuer_arn }
        Action    = "s3:GetObject"
        Resource  = local.run_token_issuer_object_arns
      },
      {
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.run_token_issuer[0].arn}/*"
        Condition = {
          StringNotEquals = {
            "AWS:SourceArn" = aws_cloudfront_distribution.run_token_issuer[0].arn
          }
          ArnNotEquals = {
            "aws:PrincipalArn" = data.aws_iam_session_context.current.issuer_arn
          }
        }
      },
      {
        Effect      = "Deny"
        Principal   = { AWS = data.aws_iam_session_context.current.issuer_arn }
        Action      = "s3:GetObject"
        NotResource = local.run_token_issuer_object_arns
      },
      {
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:ListBucket"
        Resource  = aws_s3_bucket.run_token_issuer[0].arn
        Condition = {
          StringNotEquals = {
            "AWS:SourceArn" = aws_cloudfront_distribution.run_token_issuer[0].arn
          }
          # HeadBucket needs s3:ListBucket; without it, refresh drops the bucket from state and destroy leaves it behind.
          ArnNotEquals = {
            "aws:PrincipalArn" = data.aws_iam_session_context.current.issuer_arn
          }
        }
      },
      {
        Effect    = "Deny"
        Principal = "*"
        Action    = ["s3:DeleteObject", "s3:PutObject"]
        Resource  = "${aws_s3_bucket.run_token_issuer[0].arn}/*"
        Condition = {
          ArnNotEquals = {
            "aws:PrincipalArn" = data.aws_iam_session_context.current.issuer_arn
          }
        }
      },
    ]
  })
}

resource "aws_s3_object" "run_token_discovery" {
  count = var.discovery_only ? 0 : 1

  bucket       = aws_s3_bucket.run_token_issuer[0].id
  key          = ".well-known/openid-configuration"
  content_type = "application/json"
  content = jsonencode({
    issuer                                = local.run_token_issuer
    jwks_uri                              = "${local.run_token_issuer}/.well-known/jwks.json"
    response_types_supported              = ["id_token"]
    subject_types_supported               = ["public"]
    id_token_signing_alg_values_supported = ["ES256"]
  })

  depends_on = [aws_s3_bucket_policy.run_token_issuer]
}

resource "aws_s3_object" "run_token_jwks" {
  count = var.discovery_only ? 0 : 1

  bucket       = aws_s3_bucket.run_token_issuer[0].id
  key          = ".well-known/jwks.json"
  content_type = "application/json"
  content = jsonencode({
    keys = [merge(local.run_token_jwk_metadata, {
      kid = aws_kms_key.run_token[0].key_id
      x   = data.external.run_token_jwk[0].result.x
      y   = data.external.run_token_jwk[0].result.y
    })]
  })

  depends_on = [aws_s3_bucket_policy.run_token_issuer]
}

resource "aws_dynamodb_table" "grants" {
  count = var.discovery_only ? 0 : 1

  name         = var.names.grant_table
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "runtime_arn"
  range_key    = "record_key"
  tags         = var.tags

  attribute {
    name = "runtime_arn"
    type = "S"
  }

  attribute {
    name = "record_key"
    type = "S"
  }

  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }
}

resource "aws_cloudwatch_log_group" "admission" {
  count = var.discovery_only ? 0 : 1

  name = var.names.admission_log_group
  tags = var.tags
}

resource "aws_cloudwatch_log_group" "cancel" {
  count = var.discovery_only ? 0 : 1

  name = var.names.cancel_log_group
  tags = var.tags
}

resource "aws_lambda_function" "admission" {
  count = var.discovery_only ? 0 : 1

  architectures           = ["arm64"]
  code_signing_config_arn = var.interceptor_artifact.code_signing_config_arn
  filename                = var.interceptor_artifact.filename
  function_name           = var.names.admission_function
  handler                 = var.interceptor_artifact.handler
  memory_size             = var.functions.interceptor.memory_mb
  publish                 = true
  role                    = aws_iam_role.execution["admission"].arn
  runtime                 = var.interceptor_artifact.runtime
  source_code_hash        = var.interceptor_artifact.source_code_hash
  tags                    = var.tags
  timeout                 = var.functions.interceptor.timeout

  environment {
    variables = {
      HYPERSHELL_INTERCEPTOR_MODE = "admission"
      HYPERSHELL_AUTHORITY_KEYS   = var.handler_contract.authority_keys
      HYPERSHELL_AUTHORITY_TABLE  = aws_dynamodb_table.authority[0].name
      HYPERSHELL_BACKEND_ID       = var.handler_contract.backend_id
      HYPERSHELL_GRANT_TABLE      = aws_dynamodb_table.grants[0].name
      HYPERSHELL_RUN_TOKEN_AUDIENCES = jsonencode([
        var.run_token_authorizer.runtime_audience,
        var.run_token_authorizer.tool_gateway_audience,
      ])
      HYPERSHELL_RUN_TOKEN_ISSUER            = local.run_token_issuer
      HYPERSHELL_RUN_TOKEN_KEY_ID            = aws_kms_key.run_token[0].key_id
      HYPERSHELL_RUN_TOKEN_VALID_FOR_SECONDS = tostring(var.run_token_lifetime.valid_for_seconds)
      HYPERSHELL_LONGEST_CALL_SECONDS        = tostring(var.run_token_lifetime.longest_call)
      HYPERSHELL_GOVERNED_RUNTIMES           = jsonencode(local.admission_runtime_targets)
      HYPERSHELL_STS_DNS_SUFFIX              = data.aws_partition.current.dns_suffix
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.admission[0],
    aws_iam_role_policy.execution["admission"],
  ]
}

resource "aws_lambda_alias" "admission" {
  count = var.discovery_only ? 0 : 1

  function_name    = aws_lambda_function.admission[0].function_name
  function_version = coalesce(var.admission_alias_version, aws_lambda_function.admission[0].version)
  name             = var.names.admission_alias

  lifecycle {
    precondition {
      condition     = coalesce(var.admission_alias_version, aws_lambda_function.admission[0].version) != "$LATEST"
      error_message = "The admission alias must select a published function version."
    }
  }
}

resource "aws_lambda_function" "cancel" {
  count = var.discovery_only ? 0 : 1

  architectures           = ["arm64"]
  code_signing_config_arn = var.interceptor_artifact.code_signing_config_arn
  filename                = var.interceptor_artifact.filename
  function_name           = var.names.cancel_function
  handler                 = var.interceptor_artifact.handler
  memory_size             = var.functions.interceptor.memory_mb
  role                    = aws_iam_role.execution["cancel"].arn
  runtime                 = var.interceptor_artifact.runtime
  source_code_hash        = var.interceptor_artifact.source_code_hash
  tags                    = var.tags
  timeout                 = var.functions.interceptor.timeout

  environment {
    variables = {
      HYPERSHELL_INTERCEPTOR_MODE = "run-api"
      HYPERSHELL_AUTHORITY_TABLE  = aws_dynamodb_table.authority[0].name
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.cancel[0],
    aws_iam_role_policy.execution["cancel"],
  ]
}

resource "aws_lambda_function_url" "cancel" {
  count = var.discovery_only ? 0 : 1

  authorization_type = "AWS_IAM"
  function_name      = aws_lambda_function.cancel[0].function_name
}

resource "aws_bedrockagentcore_gateway" "entry" {
  count = var.discovery_only ? 0 : 1

  authorizer_type = "NONE"
  name            = var.names.entry_gateway
  role_arn        = aws_iam_role.execution["entry_gateway"].arn
  tags            = var.tags

  interceptor_configuration {
    interception_points = ["REQUEST"]

    interceptor {
      lambda {
        arn = aws_lambda_alias.admission[0].arn
      }
    }

    input_configuration {
      pass_request_headers = true
    }
  }

  depends_on = [aws_iam_role_policy.execution["entry_gateway"]]
}

resource "aws_bedrockagentcore_gateway_target" "entry" {
  count = local.create_install_runtime ? 1 : 0

  gateway_identifier = aws_bedrockagentcore_gateway.entry[0].gateway_id
  name               = var.names.entry_gateway_target

  credential_provider_configuration {
    gateway_iam_role {
      service = "bedrock-agentcore"
    }
  }

  metadata_configuration {
    allowed_request_headers = local.runtime_handoff_headers
  }

  target_configuration {
    http {
      passthrough {
        endpoint      = "https://bedrock-agentcore.${var.aws_region}.${data.aws_partition.current.dns_suffix}/runtimes/${aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_id}"
        protocol_type = "CUSTOM"
        static_query_parameters = {
          accountId = data.aws_caller_identity.current.account_id
          qualifier = "DEFAULT"
        }

        dynamic "schema" {
          for_each = var.entry_target_schema ? [1] : []
          content {
            source {
              inline_payload {
                payload = file("${path.module}/entry-runtime-openapi.json")
              }
            }
          }
        }
      }
    }
  }

  depends_on = [aws_iam_role_policy.execution["entry_gateway"]]
}

resource "aws_bedrockagentcore_gateway_target" "governed" {
  for_each = var.discovery_only ? {} : local.existing_governed_runtimes

  gateway_identifier = aws_bedrockagentcore_gateway.entry[0].gateway_id
  name               = each.value.target_name

  credential_provider_configuration {
    gateway_iam_role {
      service = "bedrock-agentcore"
    }
  }

  metadata_configuration {
    allowed_request_headers = local.runtime_handoff_headers
  }

  target_configuration {
    http {
      passthrough {
        endpoint      = "https://bedrock-agentcore.${var.aws_region}.${data.aws_partition.current.dns_suffix}/runtimes/${each.value.runtime_id}"
        protocol_type = "CUSTOM"
        static_query_parameters = {
          accountId = data.aws_caller_identity.current.account_id
          qualifier = each.value.endpoint_name
        }

        dynamic "schema" {
          for_each = var.entry_target_schema ? [1] : []
          content {
            source {
              inline_payload {
                payload = file("${path.module}/entry-runtime-openapi.json")
              }
            }
          }
        }
      }
    }
  }

  depends_on = [aws_iam_role_policy.execution["entry_gateway"]]
}

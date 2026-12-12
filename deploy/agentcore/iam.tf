locals {
  discovery_read_actions       = jsondecode(file("${path.module}/discovery-read-actions.json"))
  entry_gateway_update_actions = jsondecode(file("${path.module}/entry-gateway-update-actions.json"))
  renewal_authority_actions    = jsondecode(file("${path.module}/renewal-authority-actions.json"))
  connection_provisioning      = jsondecode(file("${path.module}/connection-provisioning-actions.json"))
  connection_authorization     = jsondecode(file("${path.module}/connection-authorization-actions.json"))
  create_install_runtime       = !var.discovery_only && var.runtime != null
  install_runtime_endpoint     = "DEFAULT"
  existing_governed_runtimes = {
    for runtime in var.governed_runtimes : runtime.arn => {
      arn           = runtime.arn
      endpoint_name = runtime.endpoint_name
      target_name   = "${local.names.entry_gateway_target}-${substr(sha256(runtime.arn), 0, 12)}"
    }
  }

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

  interceptor_updater_assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = ["sts:AssumeRole"]
      Principal = { AWS = data.aws_iam_session_context.current.issuer_arn }
    }]
  })

  all_execution_role_inventory = {
    gateway = {
      role_name          = local.names.gateway_role
      policy_name        = local.names.gateway_policy
      assume_role_policy = local.gateway_assume_role_policy
    }
    entry_gateway = {
      role_name          = local.names.entry_gateway_role
      policy_name        = local.names.entry_gateway_policy
      assume_role_policy = local.gateway_assume_role_policy
    }
    admission = {
      role_name          = local.names.admission_role
      policy_name        = local.names.admission_policy
      assume_role_policy = local.lambda_assume_role_policy
    }
    cancel = {
      role_name          = local.names.cancel_role
      policy_name        = local.names.cancel_policy
      assume_role_policy = local.lambda_assume_role_policy
    }
    governor = {
      role_name          = local.names.governor_role
      policy_name        = local.names.governor_policy
      assume_role_policy = local.lambda_assume_role_policy
    }
    governor_renewal = {
      role_name          = local.names.governor_renewal_role
      policy_name        = local.names.governor_renewal_policy
      assume_role_policy = local.lambda_assume_role_policy
    }
    connection_provisioner = {
      role_name          = local.names.connection_provisioner_role
      policy_name        = local.names.connection_provisioner_policy
      assume_role_policy = local.lambda_assume_role_policy
    }
    interceptor = {
      role_name          = local.names.interceptor_role
      policy_name        = local.names.interceptor_policy
      assume_role_policy = local.lambda_assume_role_policy
    }
    runtime = {
      role_name          = local.names.runtime_role
      policy_name        = local.names.runtime_policy
      assume_role_policy = local.runtime_assume_role_policy
    }
    tool_target = {
      role_name          = local.names.tool_role
      policy_name        = local.names.tool_policy
      assume_role_policy = local.lambda_assume_role_policy
    }
  }

  execution_role_inventory = {
    for role, configuration in local.all_execution_role_inventory : role => configuration
    if(!var.discovery_only || contains(["governor", "governor_renewal"], role)) &&
    (role != "runtime" || local.create_install_runtime)
  }

  governor_qualified_arn   = "arn:${data.aws_partition.current.partition}:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.names.governor_function}:*"
  governor_role_arn        = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:role/${local.names.governor_role}"
  entry_gateway_role_arn   = var.discovery_only ? "" : aws_iam_role.execution["entry_gateway"].arn
  admission_function_arn   = var.discovery_only ? "" : "arn:${data.aws_partition.current.partition}:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.names.admission_function}"
  admission_alias_arn      = var.discovery_only ? "" : "${local.admission_function_arn}:${local.names.admission_alias}"
  interceptor_function_arn = var.discovery_only ? "" : "arn:${data.aws_partition.current.partition}:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.names.interceptor_function}"
  interceptor_alias_arn    = var.discovery_only ? "" : "${local.interceptor_function_arn}:${local.names.interceptor_alias}"
  tool_function_arn        = var.discovery_only ? "" : "arn:${data.aws_partition.current.partition}:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.names.tool_function}"
  runtime_log_group_arn    = local.create_install_runtime ? "arn:${data.aws_partition.current.partition}:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:/aws/bedrock-agentcore/runtimes/${local.names.runtime}-*" : ""

  # What a connection recipe makes, by the names the provisioner derives: the install's prefix, then a part of
  # a hash of the connection's ID (backends/agentcore/src/connection_recipe.rs). The tool gateway's role reads
  # the same secrets and providers when a governed run calls a connection's tool.
  connection_arn_prefix                        = "arn:${data.aws_partition.current.partition}"
  connection_account                           = "${var.aws_region}:${data.aws_caller_identity.current.account_id}"
  connection_secret_arn_pattern                = "${local.connection_arn_prefix}:secretsmanager:${local.connection_account}:secret:${var.name_prefix}/connections/*"
  connection_token_vault_arn                   = "${local.connection_arn_prefix}:bedrock-agentcore:${local.connection_account}:token-vault/default"
  connection_provider_arn_pattern              = "${local.connection_token_vault_arn}/oauth2credentialprovider/${var.name_prefix}-connection-*"
  connection_gateway_arn_pattern               = var.discovery_only ? "" : "${local.connection_arn_prefix}:bedrock-agentcore:${local.connection_account}:gateway/${local.names.gateway}-*"
  connection_workload_directory_arn            = "${local.connection_arn_prefix}:bedrock-agentcore:${local.connection_account}:workload-identity-directory/default"
  connection_gateway_workload_identity_pattern = var.discovery_only ? "" : "${local.connection_workload_directory_arn}/workload-identity/${local.names.gateway}-*"
  connection_authorization_workload_arn        = var.discovery_only || var.connection_authorization == null ? "" : "${local.connection_workload_directory_arn}/workload-identity/${local.names.connection_authorization_workload}"
  # The systems this module sets the install up to provision. The Governor has the recipes; the install lists
  # the ones its permissions cover.
  connection_recipes = "jira"

  # Renewal's permission to invoke the provisioner names the function by this ARN.
  connection_provisioner_function_arn = var.discovery_only ? "" : "arn:${data.aws_partition.current.partition}:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.names.connection_provisioner_function}"

  governed_runtime_arns = concat(
    [for runtime in local.existing_governed_runtimes : runtime.arn],
    local.create_install_runtime ? [one(aws_bedrockagentcore_agent_runtime.agent[*].agent_runtime_arn)] : [],
  )
  admission_runtime_targets = merge(
    { for runtime in local.existing_governed_runtimes : runtime.target_name => runtime.arn },
    local.create_install_runtime ? {
      (local.names.entry_gateway_target) = one(aws_bedrockagentcore_agent_runtime.agent[*].agent_runtime_arn)
    } : {},
  )
  runtime_endpoints = merge(
    { for runtime in local.existing_governed_runtimes : runtime.arn => runtime.endpoint_name },
    local.create_install_runtime ? {
      (one(aws_bedrockagentcore_agent_runtime.agent[*].agent_runtime_arn)) = local.install_runtime_endpoint
    } : {},
  )
  governed_runtime_resources = flatten([
    for runtime_arn in local.governed_runtime_arns : [
      runtime_arn,
      "${runtime_arn}/runtime-endpoint/*",
    ]
  ])

  runtime_invocation_boundary = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Deny"
      Action    = "bedrock-agentcore:InvokeAgentRuntime*"
      Principal = "*"
      Resource  = one(aws_bedrockagentcore_agent_runtime.agent[*].agent_runtime_arn)
      Condition = {
        ArnNotEquals = {
          "aws:PrincipalArn" = local.entry_gateway_role_arn
        }
      }
    }]
  })
}
resource "aws_iam_role" "execution" {
  for_each = local.execution_role_inventory

  name               = each.value.role_name
  assume_role_policy = each.value.assume_role_policy
  tags               = var.tags
}

locals {
  execution_role_policies = {
    admission = {
      statements = [
        {
          Effect   = "Allow"
          Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
          Resource = var.discovery_only ? [] : ["${one(aws_cloudwatch_log_group.admission[*].arn)}:*"]
        },
        {
          Effect   = "Allow"
          Action   = ["kms:Sign"]
          Resource = var.discovery_only ? [] : [one(aws_kms_key.run_token[*].arn)]
        },
        {
          Effect   = "Allow"
          Action   = ["dynamodb:GetItem", "dynamodb:Query"]
          Resource = var.discovery_only ? [] : [one(aws_dynamodb_table.grants[*].arn)]
        },
        {
          Effect   = "Allow"
          Action   = ["dynamodb:PutItem", "dynamodb:UpdateItem"]
          Resource = var.discovery_only ? [] : [one(aws_dynamodb_table.authority[*].arn)]
        },
        {
          Effect   = "Allow"
          Action   = ["dynamodb:GetItem"]
          Resource = var.discovery_only ? [] : [one(aws_dynamodb_table.authority[*].arn)]
        },
      ]
    }

    cancel = {
      statements = [
        {
          Effect   = "Allow"
          Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
          Resource = var.discovery_only ? [] : ["${one(aws_cloudwatch_log_group.cancel[*].arn)}:*"]
        },
        {
          Effect   = "Allow"
          Action   = ["dynamodb:GetItem", "dynamodb:UpdateItem"]
          Resource = var.discovery_only ? [] : [one(aws_dynamodb_table.authority[*].arn)]
        },
      ]
    }

    interceptor = {
      statements = [
        {
          Effect   = "Allow"
          Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
          Resource = var.discovery_only ? [] : ["${one(aws_cloudwatch_log_group.interceptor[*].arn)}:*"]
        },
        {
          Effect   = "Allow"
          Action   = ["dynamodb:GetItem"]
          Resource = [one(aws_dynamodb_table.authority[*].arn)]
        },
        {
          Effect   = "Allow"
          Action   = ["kms:GetPublicKey"]
          Resource = var.discovery_only ? [] : [one(aws_kms_key.run_token[*].arn)]
        },
      ]
    }

    governor = {
      statements = concat(
        [{
          Effect   = "Allow"
          Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
          Resource = ["${aws_cloudwatch_log_group.governor.arn}:*"]
        }],
        var.discovery_only ? [{
          Effect = "Allow"
          Action = [
            "secretsmanager:GetSecretValue",
            "secretsmanager:PutSecretValue",
          ]
          Resource = [local.governor_credential_secret_arn]
          }] : [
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
            Action   = ["secretsmanager:GetSecretValue"]
            Resource = [local.governor_credential_secret_arn]
          },
        ],
        local.governor_credential_kms_key_arn == null ? [] : [{
          Effect = "Allow"
          Action = var.discovery_only ? [
            "kms:Decrypt",
            "kms:GenerateDataKey",
            "kms:Encrypt",
          ] : ["kms:Decrypt"]
          Resource = [local.governor_credential_kms_key_arn]
          Condition = {
            StringEquals = {
              "kms:ViaService" = "secretsmanager.${var.aws_region}.${data.aws_partition.current.dns_suffix}"
            }
          }
        }],
      )
    }

    governor_renewal = {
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
            Resource = [local.governor_credential_secret_arn]
          },
          {
            Effect   = "Allow"
            Action   = local.discovery_read_actions
            Resource = ["*"]
          },
        ],
        var.discovery_only ? [] : [
          {
            Effect = "Allow"
            Action = [
              "dynamodb:DeleteItem",
              "dynamodb:GetItem",
              "dynamodb:PutItem",
              "dynamodb:Query",
            ]
            Resource = [one(aws_dynamodb_table.grants[*].arn)]
          },
          {
            Effect   = "Allow"
            Action   = local.renewal_authority_actions
            Resource = [one(aws_dynamodb_table.authority[*].arn)]
          },
          {
            # Renewal hands a submitted connection value to the provisioner; it cannot open one itself.
            Effect   = "Allow"
            Action   = local.connection_provisioning.renewal
            Resource = [local.connection_provisioner_function_arn]
          },
        ],
        var.discovery_only || var.connection_authorization == null ? [] : [
          {
            Effect   = "Allow"
            Action   = [local.connection_authorization.vault[0]]
            Resource = [local.connection_workload_directory_arn, local.connection_authorization_workload_arn]
          },
          {
            Effect = "Allow"
            Action = slice(local.connection_authorization.vault, 1, 3)
            Resource = [
              local.connection_token_vault_arn,
              local.connection_provider_arn_pattern,
              local.connection_workload_directory_arn,
              local.connection_authorization_workload_arn,
            ]
          },
          {
            # A refused consent is terminal only after its connection-specific provider and bound token are gone.
            Effect   = "Allow"
            Action   = local.connection_authorization.cleanup
            Resource = [local.connection_token_vault_arn, local.connection_provider_arn_pattern]
          },
        ],
        local.governor_credential_kms_key_arn == null ? [] : [{
          Effect   = "Allow"
          Action   = ["kms:Decrypt"]
          Resource = [local.governor_credential_kms_key_arn]
          Condition = {
            StringEquals = {
              "kms:ViaService" = "secretsmanager.${var.aws_region}.${data.aws_partition.current.dns_suffix}"
            }
          }
        }],
      )
    }

    tool_target = {
      statements = [{
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = var.discovery_only ? [] : ["${one(aws_cloudwatch_log_group.tool_target[*].arn)}:*"]
      }]
    }

    runtime = {
      statements = concat(
        [
          {
            Effect   = "Allow"
            Action   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
            Resource = [try(var.runtime.ecr_repository_arn, null)]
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
        length(try(var.runtime.model_arns, [])) == 0 ? [] : [{
          Effect   = "Allow"
          Action   = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
          Resource = var.runtime.model_arns
        }],
      )
    }

    # The connection provisioner may write its own log and ask the connection key to unwrap a data key with
    # the contract's algorithm. Nothing else: no secret, no table, no AgentCore call. A recipe that creates
    # resources brings its own statements when it ships.
    connection_provisioner = {
      statements = concat([
        {
          Effect   = "Allow"
          Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
          Resource = var.discovery_only ? [] : ["${one(aws_cloudwatch_log_group.connection_provisioner[*].arn)}:*"]
        },
        {
          Effect   = "Allow"
          Action   = local.connection_provisioning.provisioner
          Resource = var.discovery_only ? [] : [one(aws_kms_key.connection[*].arn)]
          Condition = {
            StringEquals = { "kms:EncryptionAlgorithm" = "RSAES_OAEP_SHA_256" }
          }
        },
        ],
        # What a recipe makes: a secret under the install's own path, a credential provider under the install's
        # own name, and a target on the install's one tool gateway. A live provider-creation proof confirmed
        # AgentCore Identity retrieves the external client secret through a forward access session, so the
        # read is limited to requests that AWS records as called through AgentCore.
        [
          {
            Effect = "Allow"
            Action = [
              "secretsmanager:CreateSecret",
              "secretsmanager:PutSecretValue",
              "secretsmanager:DescribeSecret",
              "secretsmanager:TagResource",
              "secretsmanager:DeleteSecret",
            ]
            Resource = [local.connection_secret_arn_pattern]
          },
          {
            Effect   = "Allow"
            Action   = ["secretsmanager:GetSecretValue"]
            Resource = [local.connection_secret_arn_pattern]
            Condition = {
              "ForAnyValue:StringEquals" = {
                "aws:CalledVia" = ["bedrock-agentcore.amazonaws.com"]
              }
            }
          },
          {
            Effect   = "Allow"
            Action   = ["bedrock-agentcore:CreateOauth2CredentialProvider", "bedrock-agentcore:TagResource"]
            Resource = [local.connection_provider_arn_pattern, local.connection_token_vault_arn]
            Condition = {
              StringEquals = { "aws:RequestTag/hypershell-install" = var.name_prefix }
            }
          },
          {
            # AWS enforces CreateTokenVault when creating a provider, although its service-authorization
            # reference does not list that dependency.
            Effect   = "Allow"
            Action   = ["bedrock-agentcore:CreateTokenVault"]
            Resource = [local.connection_token_vault_arn]
          },
          {
            Effect = "Allow"
            Action = [
              "bedrock-agentcore:GetOauth2CredentialProvider",
              "bedrock-agentcore:ListTagsForResource",
            ]
            Resource = [local.connection_provider_arn_pattern]
          },
          {
            # Fetching a provider also requires access to the vault that contains it.
            Effect   = "Allow"
            Action   = ["bedrock-agentcore:GetOauth2CredentialProvider"]
            Resource = [local.connection_token_vault_arn]
          },
          {
            Effect   = "Allow"
            Action   = ["bedrock-agentcore:DeleteOauth2CredentialProvider"]
            Resource = [local.connection_provider_arn_pattern, local.connection_token_vault_arn]
          },
          {
            Effect   = "Allow"
            Action   = ["bedrock-agentcore:GetTokenVault"]
            Resource = [local.connection_token_vault_arn]
          },
          {
            Effect = "Allow"
            Action = ["bedrock-agentcore:CreateGatewayTarget", "bedrock-agentcore:DeleteGatewayTarget"]
            # The install's one tool gateway, by its name: its ARN ends in an ID AWS adds, and naming the
            # resource itself here would make the gateway and this policy depend on each other.
            Resource = [local.connection_gateway_arn_pattern]
          },
          {
            # AWS defines listing a gateway's targets without a resource.
            Effect   = "Allow"
            Action   = ["bedrock-agentcore:ListGatewayTargets"]
            Resource = ["*"]
          },
        ],
        local.provisioner_network_enabled ? [{
          # What Lambda needs to attach a function to a VPC. AWS defines these on every resource.
          Effect = "Allow"
          Action = [
            "ec2:AssignPrivateIpAddresses",
            "ec2:CreateNetworkInterface",
            "ec2:DeleteNetworkInterface",
            "ec2:DescribeNetworkInterfaces",
            "ec2:DescribeSubnets",
            "ec2:UnassignPrivateIpAddresses",
          ]
          Resource = ["*"]
      }] : [])
    }

    gateway = {
      statements = concat([{
        Effect = "Allow"
        Action = ["lambda:InvokeFunction"]
        Resource = [
          local.interceptor_alias_arn,
          local.tool_function_arn,
        ]
        }],
        # To call a connection's tool the gateway gets a token for it: its own workload token, then the
        # provider's token, for which AgentCore reads the provider's client secret as the gateway.
        [
          {
            Effect   = "Allow"
            Action   = ["bedrock-agentcore:GetWorkloadAccessToken"]
            Resource = [local.connection_workload_directory_arn, local.connection_gateway_workload_identity_pattern]
          },
          {
            Effect = "Allow"
            Action = ["bedrock-agentcore:GetResourceOauth2Token"]
            Resource = [
              local.connection_token_vault_arn,
              local.connection_provider_arn_pattern,
              local.connection_workload_directory_arn,
              local.connection_gateway_workload_identity_pattern,
            ]
          },
          {
            Effect   = "Allow"
            Action   = ["secretsmanager:GetSecretValue"]
            Resource = [local.connection_secret_arn_pattern]
          },
      ])
    }

    entry_gateway = {
      statements = [{
        Effect   = "Allow"
        Action   = ["lambda:InvokeFunction"]
        Resource = var.discovery_only ? [] : [local.admission_alias_arn]
      }]
    }
  }
}

resource "aws_iam_role" "interceptor_updater" {
  count = var.discovery_only ? 0 : 1

  name               = local.names.interceptor_updater_role
  assume_role_policy = local.interceptor_updater_assume_role_policy
  tags               = var.tags
}

resource "aws_iam_role_policy" "interceptor_updater" {
  count = var.discovery_only ? 0 : 1

  # UpdateAlias authorizes against the parent function, not the alias ARN.
  # Keep the updater bound to these two functions and deny alias creation so
  # it can move only the fixed set of existing aliases.
  name = local.names.interceptor_updater_policy
  role = aws_iam_role.interceptor_updater[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["lambda:UpdateAlias"]
        Resource = [
          aws_lambda_function.admission[0].arn,
          aws_lambda_function.interceptor[0].arn,
        ]
      },
      {
        Effect = "Deny"
        Action = ["lambda:CreateAlias"]
        Resource = [
          aws_lambda_function.admission[0].arn,
          aws_lambda_function.interceptor[0].arn,
        ]
      },
    ]
  })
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

resource "aws_secretsmanager_secret_policy" "governor_credential_enrollment" {
  count = var.governor_credential_secret.hosted_enrollment_role_arn == null ? 0 : 1

  lifecycle {
    precondition {
      condition     = local.governor_credential_kms_key_arn != null
      error_message = "Hosted enrollment needs the credential secret to be encrypted with a customer-managed KMS key, because another account can't use the AWS-managed Secrets Manager key. Encrypt the secret with your own key, or pass kms_key_arn."
    }
  }

  secret_arn = local.governor_credential_secret_arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Principal = {
        AWS = var.governor_credential_secret.hosted_enrollment_role_arn
      }
      Action   = ["secretsmanager:PutSecretValue"]
      Resource = [local.governor_credential_secret_arn]
    }]
  })
}

resource "aws_iam_role_policy" "governor_runtime" {
  count = local.create_install_runtime && var.governor_invoke_runtime ? 1 : 0

  name = "${local.names.governor_policy}-runtime"
  role = aws_iam_role.execution["governor"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["bedrock-agentcore:InvokeAgentRuntime*"]
      Resource = [
        aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn,
        "${aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn}/runtime-endpoint/*",
      ]
    }]
  })
}

resource "aws_iam_role_policy" "entry_gateway_runtime" {
  count = !var.discovery_only && length(local.governed_runtime_arns) > 0 ? 1 : 0

  name = "${local.names.entry_gateway_policy}-runtime"
  role = aws_iam_role.execution["entry_gateway"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["bedrock-agentcore:InvokeAgentRuntime*"]
      Resource = local.governed_runtime_resources
    }]
  })
}

resource "aws_iam_role_policy" "cancel_runtime" {
  count = !var.discovery_only && length(local.governed_runtime_arns) > 0 ? 1 : 0

  name = "${local.names.cancel_policy}-runtime"
  role = aws_iam_role.execution["cancel"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["bedrock-agentcore:StopRuntimeSession"]
      Resource = local.governed_runtime_resources
    }]
  })
}

resource "aws_iam_role_policy" "governor_renewal_entry_gateway" {
  count = var.discovery_only ? 0 : 1

  name = "${local.names.governor_renewal_policy}-entry-gateway"
  role = aws_iam_role.execution["governor_renewal"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      # UpdateGateway also authorizes CreateGateway, which has no resource type and so matches only "*".
      # PassRole stays limited to the entry role, so a directly created Gateway could use only that role.
      {
        Effect   = "Allow"
        Action   = local.entry_gateway_update_actions.resourceless
        Resource = ["*"]
      },
      {
        Effect   = "Allow"
        Action   = local.entry_gateway_update_actions.gateway
        Resource = [aws_bedrockagentcore_gateway.entry[0].gateway_arn]
      },
      {
        Effect   = "Allow"
        Action   = ["bedrock-agentcore:InvokeGateway"]
        Resource = [aws_bedrockagentcore_gateway.entry[0].gateway_arn]
      },
      {
        Effect   = "Allow"
        Action   = [local.entry_gateway_update_actions.passRole.action]
        Resource = [aws_iam_role.execution["entry_gateway"].arn]
        Condition = {
          StringEquals = {
            "iam:PassedToService" = local.entry_gateway_update_actions.passRole.passedToService
          }
        }
      },
    ]
  })
}

resource "aws_iam_role_policy" "governor_renewal_cancel" {
  count = var.discovery_only ? 0 : 1

  name = "${local.names.governor_renewal_policy}-cancel"
  role = aws_iam_role.execution["governor_renewal"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["lambda:InvokeFunctionUrl"]
        Resource = [aws_lambda_function.cancel[0].arn]
        Condition = {
          StringEquals = { "lambda:FunctionUrlAuthType" = "AWS_IAM" }
        }
      },
      {
        Effect   = "Allow"
        Action   = ["lambda:InvokeFunction"]
        Resource = [aws_lambda_function.cancel[0].arn]
        Condition = {
          Bool = { "lambda:InvokedViaFunctionUrl" = "true" }
        }
      },
    ]
  })
}

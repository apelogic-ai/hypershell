mock_provider "external" {
  override_data {
    target = data.external.governor_package
    values = {
      result = {
        filename     = ".terraform/hypershell/hypershell-agentcore-governor-v0.1.0-arm64.zip"
        base64sha256 = "wVxG5k4q/HNi06qZE3cFgg6Yt+nAyjoW+JY0+8kDx5Y="
      }
    }
  }
}

mock_provider "aws" {
  override_during = plan

  override_resource {
    target = aws_cloudwatch_log_group.governor_bootstrap
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/governor-bootstrap"
    }
  }

  override_data {
    target = data.aws_caller_identity.current
    values = {
      account_id = "aws"
    }
  }

  override_data {
    target = data.aws_secretsmanager_secret.governor_credential
    values = {
      arn        = "arn:aws:secretsmanager:us-east-2:aws:secret:hypershell/governor-credential-AbCdEf"
      kms_key_id = ""
    }
  }

  override_resource {
    target = aws_lambda_invocation.governor_bootstrap
    values = {
      result = "{\"backendId\":\"example-backend\"}"
    }
  }
}

variables {
  aws_region = "us-east-2"

  names = {
    function  = "example-governor-bootstrap"
    role      = "example-governor-bootstrap-role"
    policy    = "example-governor-bootstrap-policy"
    log_group = "/aws/lambda/example-governor-bootstrap"
  }

  governor_artifact = {
    filename         = "../agentcore/fixtures/hypershell-agentcore-governor.zip"
    source_code_hash = "fixture-governor-hash"
    handler          = "bootstrap"
    runtime          = "provided.al2023"
  }

  registration = {
    api_url          = "https://api.example.invalid"
    backend_identity = "example-backend-identity"
  }

  governor_credential_secret = {
    secret_arn  = "arn:aws:secretsmanager:us-east-2:aws:secret:example-governor"
    kms_key_arn = "arn:aws:kms:us-east-2:aws:key/example"
  }
}

run "registers_once_and_outputs_only_the_backend_id" {
  command = plan

  assert {
    condition     = aws_lambda_function.governor_bootstrap.filename == var.governor_artifact.filename && contains(aws_lambda_function.governor_bootstrap.architectures, "arm64")
    error_message = "Registration must use the arm64 Governor artifact."
  }

  assert {
    condition = (
      length(aws_lambda_function.governor_bootstrap.environment[0].variables) == 4 &&
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_API_URL"] == var.registration.api_url &&
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_BACKEND_IDENTITY"] == var.registration.backend_identity &&
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == var.governor_credential_secret.secret_arn &&
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_GOVERNOR_MODE"] == "register"
    )
    error_message = "Registration must receive only its API, identity, secret, and mode coordinates."
  }

  assert {
    condition     = aws_lambda_invocation.governor_bootstrap.function_name == aws_lambda_function.governor_bootstrap.function_name && aws_lambda_invocation.governor_bootstrap.lifecycle_scope == "CREATE_ONLY"
    error_message = "Registration must run once when this root is first applied."
  }

  assert {
    condition     = output.backend_id == "example-backend"
    error_message = "The registration root must output the backend ID returned by the invocation."
  }

  assert {
    condition     = toset(keys(jsondecode(aws_lambda_invocation.governor_bootstrap.result))) == toset(["backendId"])
    error_message = "The registration invocation result must contain no credential or session material."
  }
}

run "keeps_the_registration_role_permission_table_exact" {
  command = plan

  assert {
    condition = (
      toset(keys(aws_iam_role.execution)) == toset(keys(local.execution_role_inventory)) &&
      toset(keys(aws_iam_role_policy.execution)) == toset(keys(local.execution_role_inventory)) &&
      toset(keys(local.execution_role_inventory)) == toset(["governor_bootstrap"]) &&
      toset(flatten([
        for statement in jsondecode(aws_iam_role_policy.execution["governor_bootstrap"].policy).Statement : [
          for action in statement.Action : [
            for resource in statement.Resource : "${statement.Effect}|${action}|${resource}"
          ]
        ]
        ])) == toset([
        "Allow|logs:CreateLogStream|${aws_cloudwatch_log_group.governor_bootstrap.arn}:*",
        "Allow|logs:PutLogEvents|${aws_cloudwatch_log_group.governor_bootstrap.arn}:*",
        "Allow|secretsmanager:GetSecretValue|${var.governor_credential_secret.secret_arn}",
        "Allow|secretsmanager:PutSecretValue|${var.governor_credential_secret.secret_arn}",
        "Allow|kms:Decrypt|${var.governor_credential_secret.kms_key_arn}",
        "Allow|kms:GenerateDataKey|${var.governor_credential_secret.kms_key_arn}",
      ])
    )
    error_message = "The registration root must create only its inventoried role with exact permissions."
  }

  assert {
    condition = (
      length(regexall("resource\\s+\"aws_iam_role\"\\s+\"execution\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role\"\\s+\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"execution\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1
    )
    error_message = "Registration roles and policies must be created only from the shared inventory."
  }
}

run "omits_customer_key_permissions_when_no_key_is_configured" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn = "arn:aws:secretsmanager:us-east-2:aws:secret:example-governor"
    }
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.execution["governor_bootstrap"].policy).Statement : statement.Action
      ])) == toset([
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "secretsmanager:GetSecretValue",
      "secretsmanager:PutSecretValue",
    ])
    error_message = "Registration must omit KMS permissions when no customer key is configured."
  }
}

run "uses_default_function_sizing" {
  command = plan

  assert {
    condition = (
      aws_lambda_function.governor_bootstrap.memory_size != null &&
      aws_lambda_function.governor_bootstrap.timeout != null &&
      aws_lambda_function.governor_bootstrap.memory_size == var.functions.governor_bootstrap.memory_mb &&
      aws_lambda_function.governor_bootstrap.timeout == var.functions.governor_bootstrap.timeout
    )
    error_message = "Registration must apply its default memory and timeout settings."
  }
}

run "uses_configured_function_sizing" {
  command = plan

  variables {
    functions = {
      governor_bootstrap = {
        memory_mb = 640
        timeout   = 45
      }
    }
  }

  assert {
    condition = (
      aws_lambda_function.governor_bootstrap.memory_size == var.functions.governor_bootstrap.memory_mb &&
      aws_lambda_function.governor_bootstrap.timeout == var.functions.governor_bootstrap.timeout
    )
    error_message = "Registration memory and timeout must come from its function settings."
  }
}

run "refuses_invalid_function_timeout" {
  command = plan

  variables {
    functions = {
      governor_bootstrap = {
        memory_mb = 512
        timeout   = 0
      }
    }
  }

  expect_failures = [var.functions]
}

run "refuses_invalid_function_memory" {
  command = plan

  variables {
    functions = {
      governor_bootstrap = {
        memory_mb = 127
        timeout   = 30
      }
    }
  }

  expect_failures = [var.functions]
}

run "uses_a_published_governor_package_by_version_and_hash" {
  command = plan

  variables {
    governor_artifact = null
    governor_package = {
      version = "v0.1.0"
      sha256  = "c15c46e64e2afc7362d3aa99137705820e98b7e9c0ca3a16f89634fbc903c796"
    }
  }

  assert {
    condition = (
      data.external.governor_package[0].query.version == "v0.1.0" &&
      data.external.governor_package[0].query.sha256 == "c15c46e64e2afc7362d3aa99137705820e98b7e9c0ca3a16f89634fbc903c796"
    )
    error_message = "The package download must be asked for the requested version and hash."
  }

  assert {
    condition = (
      aws_lambda_function.governor_bootstrap.filename == ".terraform/hypershell/hypershell-agentcore-governor-v0.1.0-arm64.zip" &&
      aws_lambda_function.governor_bootstrap.source_code_hash == "wVxG5k4q/HNi06qZE3cFgg6Yt+nAyjoW+JY0+8kDx5Y=" &&
      aws_lambda_function.governor_bootstrap.handler == "bootstrap" &&
      aws_lambda_function.governor_bootstrap.runtime == "provided.al2023"
    )
    error_message = "Registration must run the verified published package."
  }
}

run "does_not_download_when_a_local_artifact_is_given" {
  command = plan

  assert {
    condition     = length(data.external.governor_package) == 0
    error_message = "A locally built artifact must not trigger a package download."
  }
}

run "refuses_both_a_package_and_a_local_artifact" {
  command = plan

  variables {
    governor_package = {
      version = "v0.1.0"
      sha256  = "c15c46e64e2afc7362d3aa99137705820e98b7e9c0ca3a16f89634fbc903c796"
    }
  }

  expect_failures = [var.governor_package]
}

run "refuses_neither_a_package_nor_a_local_artifact" {
  command = plan

  variables {
    governor_artifact = null
  }

  expect_failures = [var.governor_package]
}

run "refuses_a_malformed_governor_package" {
  command = plan

  variables {
    governor_artifact = null
    governor_package = {
      version = "main"
      sha256  = "C15C46E6"
    }
  }

  expect_failures = [var.governor_package]
}

# A region-only install: everything HyperShell or the account already knows has a default.
run "defaults_everything_but_the_region_api_url_and_package" {
  command = plan

  variables {
    names                      = {}
    registration               = { api_url = "https://api.example.invalid" }
    governor_credential_secret = {}
  }

  assert {
    condition = (
      aws_lambda_function.governor_bootstrap.function_name == "hypershell-governor-registration" &&
      aws_iam_role.execution["governor_bootstrap"].name == "hypershell-governor-registration" &&
      aws_iam_role_policy.execution["governor_bootstrap"].name == "hypershell-governor-registration" &&
      aws_cloudwatch_log_group.governor_bootstrap.name == "/aws/lambda/hypershell-governor-registration"
    )
    error_message = "Every registration resource name must default from the hypershell prefix."
  }

  assert {
    condition     = data.aws_secretsmanager_secret.governor_credential[0].name == "hypershell/governor-credential"
    error_message = "Without an ARN, the credential secret must be found by its fixed documented name."
  }

  assert {
    condition = (
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == data.aws_secretsmanager_secret.governor_credential[0].arn &&
      contains(jsondecode(aws_iam_role_policy.execution["governor_bootstrap"].policy).Statement[1].Resource, data.aws_secretsmanager_secret.governor_credential[0].arn)
    )
    error_message = "Registration and its role must use the secret found by name."
  }

  assert {
    condition     = aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_BACKEND_IDENTITY"] == "aws-aws-us-east-2"
    error_message = "The backend identity must default to the account and region."
  }
}

run "derives_every_default_name_from_the_prefix" {
  command = plan

  variables {
    name_prefix                = "acme"
    names                      = {}
    registration               = { api_url = "https://api.example.invalid" }
    governor_credential_secret = {}
  }

  assert {
    condition = (
      aws_lambda_function.governor_bootstrap.function_name == "acme-governor-registration" &&
      aws_cloudwatch_log_group.governor_bootstrap.name == "/aws/lambda/acme-governor-registration" &&
      data.aws_secretsmanager_secret.governor_credential[0].name == "acme/governor-credential"
    )
    error_message = "A prefix must apply to every default name and to the secret name."
  }
}

# An existing install passes its old explicit values: they must come through unchanged.
run "keeps_explicit_values_exactly" {
  command = plan

  assert {
    condition = (
      aws_lambda_function.governor_bootstrap.function_name == var.names.function &&
      aws_iam_role.execution["governor_bootstrap"].name == var.names.role &&
      aws_iam_role_policy.execution["governor_bootstrap"].name == var.names.policy &&
      aws_cloudwatch_log_group.governor_bootstrap.name == var.names.log_group &&
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_BACKEND_IDENTITY"] == var.registration.backend_identity &&
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == var.governor_credential_secret.secret_arn
    )
    error_message = "Explicit names, identity and secret ARN must be used exactly as given."
  }

  assert {
    condition     = length(data.aws_secretsmanager_secret.governor_credential) == 0
    error_message = "An explicit secret ARN must not trigger a lookup by name."
  }
}

run "refuses_an_invalid_name_prefix" {
  command = plan

  variables {
    name_prefix = "Not_A-Prefix!"
  }

  expect_failures = [var.name_prefix]
}

# A secret found by name that uses a customer-managed key: registration must be able to read and rewrite it.
run "grants_the_key_of_the_secret_found_by_name" {
  command = plan

  override_data {
    target = data.aws_secretsmanager_secret.governor_credential
    values = {
      arn        = "arn:aws:secretsmanager:us-east-2:aws:secret:hypershell/governor-credential-AbCdEf"
      kms_key_id = "alias/hypershell-governor-credential"
    }
  }

  override_data {
    target = data.aws_kms_key.governor_credential
    values = {
      arn = "arn:aws:kms:us-east-2:aws:key/example"
    }
  }

  variables {
    names                      = {}
    registration               = { api_url = "https://api.example.invalid" }
    governor_credential_secret = {}
  }

  assert {
    condition = anytrue([
      for statement in jsondecode(aws_iam_role_policy.execution["governor_bootstrap"].policy).Statement :
      contains(statement.Action, "kms:Decrypt") && contains(statement.Action, "kms:GenerateDataKey") && statement.Resource == ["arn:aws:kms:us-east-2:aws:key/example"]
    ])
    error_message = "Registration must get the KMS key of the secret found by name, resolved to its ARN."
  }
}

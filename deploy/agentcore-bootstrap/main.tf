data "external" "governor_package" {
  count = var.governor_package == null ? 0 : 1

  program = ["bash", "${path.module}/../agentcore/scripts/fetch-governor-package.sh"]
  query = {
    version = var.governor_package.version
    sha256  = var.governor_package.sha256
  }
}

locals {
  governor_artifact = var.governor_package == null ? var.governor_artifact : {
    filename         = data.external.governor_package[0].result.filename
    source_code_hash = data.external.governor_package[0].result.base64sha256
    handler          = "bootstrap"
    runtime          = "provided.al2023"
  }
}

resource "aws_cloudwatch_log_group" "governor_bootstrap" {
  name = var.names.log_group
  tags = var.tags
}

resource "aws_lambda_function" "governor_bootstrap" {
  architectures    = ["arm64"]
  filename         = local.governor_artifact.filename
  function_name    = var.names.function
  handler          = local.governor_artifact.handler
  memory_size      = var.functions.governor_bootstrap.memory_mb
  role             = aws_iam_role.execution["governor_bootstrap"].arn
  runtime          = local.governor_artifact.runtime
  source_code_hash = local.governor_artifact.source_code_hash
  tags             = var.tags
  timeout          = var.functions.governor_bootstrap.timeout

  environment {
    variables = {
      HYPERSHELL_API_URL                        = var.registration.api_url
      HYPERSHELL_BACKEND_IDENTITY               = var.registration.backend_identity
      HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN = var.governor_credential_secret.secret_arn
      HYPERSHELL_GOVERNOR_MODE                  = "register"
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.governor_bootstrap,
    aws_iam_role_policy.execution["governor_bootstrap"],
  ]
}

resource "aws_lambda_invocation" "governor_bootstrap" {
  function_name   = aws_lambda_function.governor_bootstrap.function_name
  input           = jsonencode({})
  lifecycle_scope = "CREATE_ONLY"
}

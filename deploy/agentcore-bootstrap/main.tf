resource "aws_cloudwatch_log_group" "governor_bootstrap" {
  name = var.names.log_group
  tags = var.tags
}

resource "aws_lambda_function" "governor_bootstrap" {
  architectures    = ["arm64"]
  filename         = var.governor_artifact.filename
  function_name    = var.names.function
  handler          = var.governor_artifact.handler
  memory_size      = var.functions.governor_bootstrap.memory_mb
  role             = aws_iam_role.execution["governor_bootstrap"].arn
  runtime          = var.governor_artifact.runtime
  source_code_hash = var.governor_artifact.source_code_hash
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

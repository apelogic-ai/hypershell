data "aws_caller_identity" "current" {}

# Only when no ARN is given: the secret has a fixed, documented name.
data "aws_secretsmanager_secret" "governor_credential" {
  count = var.governor_credential_secret.secret_arn == null ? 1 : 0
  name  = "${var.name_prefix}/governor-credential"
}

# A secret found by name brings its own key: DescribeSecret returns the key ID or alias, and IAM needs the ARN.
# An empty kms_key_id means the AWS-managed key, which needs no grant.
data "aws_kms_key" "governor_credential" {
  count = (
    var.governor_credential_secret.kms_key_arn == null &&
    one(data.aws_secretsmanager_secret.governor_credential[*].kms_key_id) != null &&
    one(data.aws_secretsmanager_secret.governor_credential[*].kms_key_id) != ""
  ) ? 1 : 0
  key_id = one(data.aws_secretsmanager_secret.governor_credential[*].kms_key_id)
}

locals {
  default_name = "${var.name_prefix}-governor-registration"
  names = {
    function  = coalesce(var.names.function, local.default_name)
    role      = coalesce(var.names.role, local.default_name)
    policy    = coalesce(var.names.policy, local.default_name)
    log_group = coalesce(var.names.log_group, "/aws/lambda/${local.default_name}")
  }
  backend_identity                = coalesce(var.registration.backend_identity, "aws-${data.aws_caller_identity.current.account_id}-${var.aws_region}")
  governor_credential_secret_arn  = coalesce(var.governor_credential_secret.secret_arn, one(data.aws_secretsmanager_secret.governor_credential[*].arn))
  governor_credential_kms_key_arn = try(coalesce(var.governor_credential_secret.kms_key_arn, one(data.aws_kms_key.governor_credential[*].arn)), null)
}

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
  name = local.names.log_group
  tags = var.tags
}

resource "aws_lambda_function" "governor_bootstrap" {
  architectures    = ["arm64"]
  filename         = local.governor_artifact.filename
  function_name    = local.names.function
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
      HYPERSHELL_BACKEND_IDENTITY               = local.backend_identity
      HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN = local.governor_credential_secret_arn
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

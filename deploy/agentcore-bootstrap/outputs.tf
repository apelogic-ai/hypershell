locals {
  registration_result = jsondecode(aws_lambda_invocation.governor_bootstrap.result)
}

output "backend_id" {
  description = "Backend identifier returned by Governor registration."
  value       = local.registration_result.backendId

  precondition {
    condition     = try(trimspace(local.registration_result.backendId) != "", false)
    error_message = "Governor registration must return a non-empty backendId."
  }
}

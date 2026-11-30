output "function_url" {
  description = "Public API base URL."
  value       = aws_lambda_function_url.api.function_url
}

output "discovery_url" {
  description = "OIDC discovery URL for run-token consumers."
  value       = "${trimsuffix(aws_lambda_function_url.api.function_url, "/")}/.well-known/openid-configuration"
}

output "database_secret_arn" {
  description = "RDS-managed database credential secret used by the API."
  value       = aws_db_instance.api.master_user_secret[0].secret_arn
}

output "private_enrollment_function_name" {
  description = "One-shot function to invoke for private enrollment."
  value       = aws_lambda_function.private_enrollment.function_name
}

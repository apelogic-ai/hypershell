output "authorizer_configuration" {
  description = "JWT authorizer values for the customer-owned Runtime resource."
  value = {
    discovery_url    = var.jwt_authorizer.discovery_url
    allowed_audience = [var.jwt_authorizer.audience]
  }
}

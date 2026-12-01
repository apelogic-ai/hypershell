output "runtime_arn" {
  description = "ARN of the kit-owned Runtime."
  value       = module.agent.runtime_arn
}

output "runtime_id" {
  description = "Identifier of the kit-owned Runtime."
  value       = module.agent.runtime_id
}

output "governance_applied" {
  description = "Whether the separate Runtime closure is present."
  value       = length(module.runtime_closure) == 1
}

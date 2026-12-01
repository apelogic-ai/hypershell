moved {
  from = aws_cloudwatch_log_group.interceptor
  to   = aws_cloudwatch_log_group.interceptor[0]
}

moved {
  from = aws_cloudwatch_log_group.tool_target
  to   = aws_cloudwatch_log_group.tool_target[0]
}

moved {
  from = aws_dynamodb_table.authority
  to   = aws_dynamodb_table.authority[0]
}

moved {
  from = aws_lambda_function.interceptor
  to   = aws_lambda_function.interceptor[0]
}

moved {
  from = aws_lambda_function.tool_target
  to   = aws_lambda_function.tool_target[0]
}

moved {
  from = aws_bedrockagentcore_agent_runtime.agent
  to   = aws_bedrockagentcore_agent_runtime.agent[0]
}

moved {
  from = aws_bedrockagentcore_resource_policy.runtime
  to   = aws_bedrockagentcore_resource_policy.runtime[0]
}

moved {
  from = aws_bedrockagentcore_gateway.tools
  to   = aws_bedrockagentcore_gateway.tools[0]
}

moved {
  from = aws_bedrockagentcore_gateway_target.tools
  to   = aws_bedrockagentcore_gateway_target.tools[0]
}

variable "aws_region" {
  description = "AWS Region for Governor registration."
  type        = string
}

variable "names" {
  description = "Names for the temporary registration resources."
  type = object({
    function  = string
    role      = string
    policy    = string
    log_group = string
  })
}

variable "governor_artifact" {
  description = "ZIP deployment package for the Governor registration handler."
  type = object({
    filename         = string
    source_code_hash = string
    handler          = string
    runtime          = string
  })
}

variable "registration" {
  description = "Non-secret registration coordinates."
  type = object({
    api_url          = string
    backend_identity = string
  })
}

variable "governor_credential_secret" {
  description = "Existing secret containing the one-use enrollment token and optional customer key."
  type = object({
    secret_arn  = string
    kms_key_arn = optional(string)
  })
}

variable "tags" {
  description = "Tags applied to taggable resources."
  type        = map(string)
  default     = {}
}

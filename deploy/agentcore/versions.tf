terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.74.0, <= 6.75.0"
    }
    external = {
      source  = "hashicorp/external"
      version = ">= 2.3.5, < 3.0.0"
    }
    http = {
      source  = "hashicorp/http"
      version = ">= 3.5.0, < 4.0.0"
    }
    time = {
      source  = "hashicorp/time"
      version = "0.14.2"
    }
  }
}

provider "aws" {
  region = var.aws_region
}

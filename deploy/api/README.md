# API hosting module

This module hosts the API container behind a public Lambda Function URL and
creates a small private RDS PostgreSQL instance. Application routes enforce
their own authentication; the public URL is also the origin for OIDC discovery
and JWKS documents consumed by run-token verifiers.

The module does not create a VPC, subnets, NAT gateway, routes, signing keys, or
container image. Supply existing private subnets whose declared egress path can
reach GitHub OIDC/JWKS and AWS Secrets Manager over HTTPS. The database is
reachable only from the Lambda security group.

RDS manages the database password in Secrets Manager. The two supplied signing
secrets must each contain a PEM PKCS#8 private key as their complete string
value: Ed25519 for signed authority and P-256 for run tokens. Lambda receives
only secret ARNs and reads the values during startup.

Build the container from the repository root:

```console
docker build -f Dockerfile.api -t example-api .
```

Validate the module without applying it:

```console
cd deploy/api
terraform init -backend=false
terraform test
```

Runs are admitted only with the configured GitHub OIDC audience. A scheduled
workflow uses the same identity path as any other CI workflow; there is no
separate human start route.

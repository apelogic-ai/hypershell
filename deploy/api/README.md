# API hosting module

This module hosts the API container behind a public Lambda Function URL and
creates a small private RDS PostgreSQL instance. Application routes enforce
their own authentication; the public URL is also the origin for OIDC discovery
and JWKS documents consumed by run-token verifiers.

By default, the module creates no VPC, subnets, NAT gateway, routes, signing
keys, or container image. Supply existing private subnets whose declared egress
path can reach GitHub OIDC/JWKS and AWS Secrets Manager over HTTPS. The database
is reachable only from the Lambda security group.

Set `managed_egress` to opt in when an existing VPC has only a public subnet.
The module then creates exactly two private subnets in the supplied availability
zones, one Elastic IP and NAT gateway in the supplied public subnet, and one
private route table with a default route through that NAT gateway. Lambda and
the RDS subnet group use the two created private subnets. The VPC, public subnet,
and its internet-gateway route remain externally managed.

RDS manages the database password in Secrets Manager. The two supplied signing
secrets must each contain a PEM PKCS#8 private key as their complete string
value: Ed25519 for signed authority and P-256 for run tokens. Lambda receives
only secret ARNs and reads the values during startup.

The module also creates a private, one-shot enrollment function from the same
container image. Supply `private_enrollment.credential_secret_arn` for an
existing empty Governor credential secret. A direct invocation inserts one
enrollment-token digest in PostgreSQL, applying the idempotent schema migrations
first, and writes the raw token straight to that secret. A successful invocation
returns only `{"success":true}`. Re-invocation is refused before another secret
write. The function has no Function URL; its role can read only the RDS-managed
database secret and can write only the configured credential secret.
Set `private_enrollment.credential_kms_key_arn` when that secret uses a
customer-managed key; the enrollment role can use that key only for encryption
through Secrets Manager in the configured region.

Set `private_enrollment.tenant_id` to bind the enrolled backend to a tenant.
Configure one or more `portal_clients` with tenant identifiers, client
identifiers, and SHA-256 digests of their client secrets. The API never receives
or stores those raw client secrets. Portal tokens use the existing P-256 signing
key and the audience and lifetime declared in `runtime`.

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

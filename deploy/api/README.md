# API hosting module

This module hosts the API container behind a public Lambda Function URL.
Application routes enforce their own authentication; the public URL is also the
origin for OIDC discovery and JWKS documents consumed by run-token verifiers.
Set `runtime.public_origin` when a reverse proxy or custom domain is the stable
external origin. Discovery, issued tokens, and token verification then use that
origin instead of the request host. Leave it unset to preserve request-derived
origin behavior.

The default `node-postgres` database option creates a small private RDS
PostgreSQL instance and attaches both Lambda functions to the supplied VPC. Set
`database_driver = "aws-data-api"` to create Aurora Serverless v2 with its Data
API endpoint enabled instead. In that mode both Lambda functions stay outside
the VPC, and the module creates no subnets, NAT gateway, routes, database
security groups, or network interfaces. Aurora uses the account's default DB
subnet group and has no public endpoint.

For `node-postgres`, the module creates no VPC, subnets, NAT gateway, routes, signing
keys, or container image. Supply existing private subnets whose declared egress
path can reach the CI identity issuer's JWKS and AWS Secrets Manager over HTTPS. The database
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

The API publishes the authority public keys at
`/.well-known/hypershell-authority-keys.json`. When the authority signing key is
rotated, list the previous public keys in `runtime.authority_overlap_keys` (key
ID to `kty`, `crv` and `x`) so they stay published while resources they signed
are still valid, then apply each backend again; `apps/api/README.md` gives the
steps.

Set `log_retention_days` to bound both Lambda log groups. Its default of zero
preserves the existing indefinite retention behavior.

Set `database_credential_kms_key_arn` when the RDS-managed database credential
uses a customer-managed key. The Lambda roles can decrypt with exactly that key
and only through Secrets Manager in the configured region. Data API access is
limited to `BeginTransaction`, `CommitTransaction`, `ExecuteStatement`, and
`RollbackTransaction` on the created cluster.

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

To let people sign in through a portal, set `trusted_identity_providers`, the
identity providers each tenant trusts for the API's token exchange (see
`docs/design/end-user-identity.md`). Each provider has:
- a tenant, a provider id, an HTTPS issuer, its audiences, and asymmetric
  signature algorithms;
- optionally a JWKS URI, a claim mapping, required claims,
  `email_verification` (`required` by default), and `link_by_email`.

Each issuer and audience pair must map to one provider.
`user_token_valid_seconds` sets the lifetime of the issued user tokens and
defaults to 300, with a maximum of 86400 (24 hours). Leaving
`trusted_identity_providers` empty keeps end-user sign-in unconfigured.

`model_gateways` optionally names model gateways the control plane knows, such
as a hosted LiteLLM: each has a bare `host`, listed once, and a plain `label`
without control characters (plan refuses anything else, as the API would at
startup). An agent whose
model endpoint is on one of those hosts shows that label as its inference route.
Empty, the default, names none.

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

## Data API compatibility check

The database adapter sends one SQL statement per Data API request. Migration
files are parsed with quoted strings, quoted identifiers, nested comments, and
dollar-quoted bodies preserved; their statements execute serially in one
transaction per file. Transaction-control commands and PostgreSQL operations
that cannot run in a transaction are refused before execution.

AWS currently limits a normal Data API response to 1 MiB and cancels a statement
that has not completed within 45 seconds. A transaction can run for one hour but
is rolled back after three minutes without a call using its transaction ID.
Both Lambda functions therefore use at least a 60-second timeout, and the
adapter awaits every statement serially. Queries are never silently truncated:
if a result exceeds the service's 1 MiB limit, the Data API returns an error.
See the AWS documentation for [Data API limits](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.limitations.html),
[timeouts](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api-timeouts.html),
and [transaction lifetime](https://docs.aws.amazon.com/rdsdataservice/latest/APIReference/API_BeginTransaction.html).

Run the unchanged API integration suite against a disposable Aurora cluster.
The suite truncates API tables and must not target a shared database:

```console
export DATABASE_DRIVER=aws-data-api
export DATABASE_RESOURCE_ARN=arn:aws:rds:REGION:ACCOUNT:cluster:EXAMPLE
export DATABASE_SECRET_ARN=arn:aws:secretsmanager:REGION:ACCOUNT:secret:EXAMPLE
export DATABASE_NAME=example_api
bun run api:test:integration
```

The caller needs the same four Data API actions and access to the named secret.
No database URL, VPC attachment, or connection pool is used for this check.

CI run admission is optional and set by the admin. Without `runtime.ci_oidc_issuer` and
`runtime.ci_oidc_audience` (set both or neither; the earlier field names are still read for one release)
the API runs as usual and refuses every CI run. With them, runs are admitted only with tokens from that
issuer for that audience. The rest of the profile is optional too:

- `ci_oidc_jwks_uri`: where the signing keys are. Default: the `jwks_uri` from the issuer's OpenID discovery.
- `ci_oidc_algorithms`: the accepted asymmetric algorithms. Default: `["RS256"]`.
- `ci_oidc_repository_claim` and `ci_oidc_workflow_claim`: the claims that name the repository and the
  workflow that ran, which a CI FlowGrant's principal is matched against. Defaults: `repository_id` and
  `workflow_ref`.

The plan checks only the format: HTTPS URLs, asymmetric algorithms, one claim name each. A scheduled
workflow uses the same identity path as any other CI workflow; there is no separate human start route.

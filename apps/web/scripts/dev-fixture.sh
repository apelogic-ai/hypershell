#!/usr/bin/env bash
# Runs the web app on https://localhost:3000 against the local fixture API and sign-in (dev/fixture-api.mjs),
# with no hosted services or secrets. Sign in with "Example sign-in"; data is example data.
set -euo pipefail
cd "$(dirname "$0")/.."

node dev/fixture-api.mjs &
fixture=$!
trap 'kill "$fixture" 2>/dev/null || true' EXIT

# These override any .env.local, so a hosted configuration there is not used. The session secret is fresh
# for each run; the client values are fixture-only.
export WEB_APP_ORIGIN=https://localhost:3000
export WEB_API_BASE_URL=https://localhost:8443
export WEB_PORTAL_CLIENT_ID=fixture-portal
export WEB_PORTAL_CLIENT_SECRET=fixture-only
WEB_SESSION_SECRET="$(openssl rand -base64 32)"
export WEB_SESSION_SECRET
export WEB_IDENTITY_PROVIDERS_JSON='[{"id":"example","label":"Example sign-in","issuer":"https://localhost:8443","clientId":"fixture-web"}]'
# The published Governor release the Register page's install snippet uses (example values for the fixture).
export WEB_GOVERNOR_PACKAGE_VERSION=v0.1.2
export WEB_GOVERNOR_PACKAGE_SHA256=be3649e9420f05ab7383b5f9ac1cb1a11a9da27276f8a8de3f1bdd104744b365

# next dev creates certificates/ with a locally trusted certificate (mkcert) and trusts its CA for
# server-side requests; the fixture serves with the same certificate.
next dev --experimental-https --port 3000

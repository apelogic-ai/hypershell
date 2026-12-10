#!/usr/bin/env bash
# Runs the browser journeys against a built web image and the fixture API (dev/fixture-api.mjs). Used by CI and locally.
# Usage: scripts/e2e-image.sh <image>   (from apps/web, with bun and @playwright/test's Chromium installed)
set -euo pipefail
image="${1:?usage: e2e-image.sh <image>}"
work="$(mktemp -d)"
container="web-e2e-$$"
cleanup() {
  docker stop "$container" >/dev/null 2>&1 || true
  if [ -n "${fixture_pid:-}" ]; then kill "$fixture_pid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=api.example.test" \
  -addext "subjectAltName=DNS:api.example.test,DNS:example-team.atlassian.net,IP:127.0.0.1" \
  -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
chmod 644 "$work/cert.pem"
FIXTURE_HOST=0.0.0.0 FIXTURE_TLS_KEY="$work/key.pem" FIXTURE_TLS_CERT="$work/cert.pem" FIXTURE_DELAY_MS=0 FIXTURE_STEP_MS=3600000 FIXTURE_JIRA_PORT=443 \
  node dev/fixture-api.mjs &
fixture_pid=$!

secret="$(head -c 32 /dev/urandom | base64)"
# WEB_APP_ORIGIN names the host the browser uses, so Next's Server Action origin check passes as it does
# behind the CDN; the API is the fixture, trusted through the throwaway certificate.
docker run -d --rm --name "$container" -p 3000:3000 \
  --add-host api.example.test:host-gateway \
  --add-host example-team.atlassian.net:host-gateway \
  -v "$work/cert.pem:/certs/fixture.pem:ro" -e NODE_EXTRA_CA_CERTS=/certs/fixture.pem \
  -e WEB_APP_ORIGIN=https://localhost:3000 \
  -e WEB_API_BASE_URL=https://api.example.test:8443 \
  -e WEB_PORTAL_CLIENT_ID=e2e-client \
  -e WEB_PORTAL_CLIENT_SECRET=e2e-secret \
  -e WEB_SESSION_SECRET="$secret" \
  -e 'WEB_IDENTITY_PROVIDERS_JSON=[{"id":"smoke","label":"Okta","issuer":"https://directory.example.test","clientId":"smoke"}]' \
  -e WEB_GOVERNOR_PACKAGE_VERSION=v0.1.3 \
  -e WEB_GOVERNOR_PACKAGE_SHA256=9f24a87fced98e1430862a5ae2174575a26f4c4b9415b6d1e798f462d81b47c9 \
  "$image" >/dev/null
healthy=""
for _ in $(seq 1 30); do
  if curl --silent --fail --output /dev/null http://127.0.0.1:3000/health; then healthy=1; break; fi
  sleep 1
done
if [ -z "$healthy" ]; then
  echo "The web image did not become healthy within 30 seconds." >&2
  docker logs "$container" >&2 || true
  exit 1
fi

WEB_SESSION_SECRET="$secret" FIXTURE_API_URL=https://127.0.0.1:8443 NODE_EXTRA_CA_CERTS="$work/cert.pem" \
  WEB_E2E_BASE_URL=http://localhost:3000 bunx playwright test

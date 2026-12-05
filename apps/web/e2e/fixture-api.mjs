// A minimal HTTPS stand-in for the HyperShell API, for the browser journeys. Local and CI only.
// Usage: node e2e/fixture-api.mjs <key.pem> <cert.pem> [port]
// POST /__state?backends=empty|one&enrollment=pending|registered|online|discovered changes what it returns.
import { readFileSync } from "node:fs";
import { createServer } from "node:https";

const [keyPath, certPath, port = "8443"] = process.argv.slice(2);
if (!keyPath || !certPath) throw new Error("usage: fixture-api.mjs <key.pem> <cert.pem> [port]");

const state = { backends: "empty", enrollment: "pending" };
const backendId = "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01";
const enrollmentId = "enr_6d1f0b2e-1c3a-4e5f-8a9b-0c1d2e3f4a5b";
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

function backends() {
  if (state.backends === "empty") return { items: [] };
  return {
    items: [{ metadata: { id: backendId, createdAt: minutesAgo(30) }, spec: { displayName: "Production" } }],
    inventories: [{ backendId, reportedAt: minutesAgo(5), source: "requested" }],
    heartbeats: [{ backendId, lastHeartbeatAt: minutesAgo(0.2) }],
  };
}

function enrollment() {
  const view = { enrollmentId, state: state.enrollment, expiresAt: minutesAgo(-60) };
  if (state.enrollment === "pending") return view;
  return { ...view, backend: { id: backendId, registeredAt: minutesAgo(1), lastHeartbeatAt: minutesAgo(0.5) } };
}

createServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (request, response) => {
  const url = new URL(request.url ?? "/", "https://fixture");
  const send = (status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const route = `${request.method} ${url.pathname}`;
  if (route === "POST /__state") {
    for (const [key, value] of url.searchParams) state[key] = value;
    return send(200, state);
  }
  if (route === "GET /api/v1/backends") return send(200, backends());
  if (route === "POST /api/v1/enrollments") {
    return send(201, { enrollmentId, code: `${enrollmentId}.Zml4dHVyZS1jb2RlLW9ubHk`, expiresAt: minutesAgo(-60) });
  }
  if (route === `GET /api/v1/enrollments/${enrollmentId}`) return send(200, enrollment());
  return send(404, { error: "not_found" });
}).listen(Number(port), "0.0.0.0", () => console.log(`fixture API on ${port}`));

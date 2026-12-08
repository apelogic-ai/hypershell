import type { components } from "./generated/governor.ts";

type Inventory = Omit<components["schemas"]["AgentInventory"], "$defs">;

// A model gateway this control plane knows by name, such as a hosted LiteLLM. Routes to it show its label.
export interface ModelGateway {
  host: string;
  label: string;
}

// The same bare host the inventory contract allows: a DNS name or IPv4 address, nothing else.
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
// Route values the control plane sets itself; a label must not look like one of them.
const RESERVED_ROUTES = new Set(["bedrock", "gateway", "unknown"]);

// Reads MODEL_GATEWAYS_JSON: an optional JSON array of { host, label }. Absent means none are configured, and
// every model endpoint shows as another gateway.
export function readModelGateways(source: string | undefined): ModelGateway[] {
  if (source === undefined) return [];
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new Error("MODEL_GATEWAYS_JSON must be a JSON array.");
  }
  if (!Array.isArray(value)) throw new Error("MODEL_GATEWAYS_JSON must be a JSON array.");
  const gateways = value.map((item): ModelGateway => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Each MODEL_GATEWAYS_JSON entry must be an object with host and label.");
    }
    const { host, label } = item as Record<string, unknown>;
    if (typeof host !== "string" || !HOST.test(host)) {
      throw new Error("Each MODEL_GATEWAYS_JSON host must be a bare host name, without scheme, port or path.");
    }
    if (typeof label !== "string" || label.trim() !== label || label.length === 0 || label.length > 80 ||
      [...label].some((character) => character < " " || character === "\u007f") ||
      RESERVED_ROUTES.has(label.toLowerCase())) {
      throw new Error("Each MODEL_GATEWAYS_JSON label must be plain text of 1 to 80 characters, and not bedrock, gateway or unknown.");
    }
    return { host: host.toLowerCase(), label };
  });
  if (new Set(gateways.map((gateway) => gateway.host)).size !== gateways.length) {
    throw new Error("Each MODEL_GATEWAYS_JSON host must be listed once.");
  }
  return gateways;
}

// Sets each runtime's inference route from what its Governor reported. The route is the control plane's:
// a route in the report is replaced, and a report without inference evidence (an older Governor) gets none.
// - an endpoint on a configured gateway's host: that gateway's label;
// - any other endpoint, with or without a reportable host: "gateway";
// - no endpoint, and the runtime's role may call Bedrock: "bedrock";
// - otherwise: "unknown".
export function withInferenceRoutes(inventory: Inventory, gateways: readonly ModelGateway[]): Inventory {
  const bedrockRoles = new Set((inventory.inferenceAccess ?? [])
    .filter((access) => access.resources.some((resource) => resource.effect === "ALLOW"))
    .map((access) => access.executionRoleArn));
  return {
    ...inventory,
    runtimes: inventory.runtimes.map((runtime) => {
      if (runtime.inference === undefined) return runtime;
      const endpoints = runtime.inference.endpoints;
      const configured = endpoints
        .map((endpoint) => gateways.find((gateway) => gateway.host === endpoint.host?.toLowerCase()))
        .find((gateway) => gateway !== undefined);
      const route = configured?.label ??
        (endpoints.length > 0
          ? "gateway"
          : runtime.executionRoleArn !== undefined && bedrockRoles.has(runtime.executionRoleArn)
            ? "bedrock"
            : "unknown");
      return { ...runtime, inference: { ...runtime.inference, route } };
    }),
  };
}

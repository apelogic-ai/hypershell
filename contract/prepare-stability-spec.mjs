import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const HTTP_METHODS = new Set([
  "delete",
  "get",
  "head",
  "options",
  "patch",
  "post",
  "put",
  "trace",
]);
const STABILITY = "x-hypershell-stability";

export function prepareStabilitySpec(
  document,
  { allowUnmarkedInternal = false } = {},
) {
  const projected = structuredClone(document);

  for (const [path, pathItem] of Object.entries(projected.paths ?? {})) {
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(method)) {
        continue;
      }
      const declaredStability = operation[STABILITY];
      const stability =
        allowUnmarkedInternal && declaredStability === undefined
          ? "internal"
          : declaredStability;
      if (stability !== "stable" && stability !== "internal") {
        throw new Error(
          `${method.toUpperCase()} ${path} must declare ${STABILITY} as stable or internal.`,
        );
      }
      if (
        /^\/api\/v1\/governor(?:\/|$)/.test(path) &&
        stability !== "internal"
      ) {
        throw new Error(
          `Governor operation ${method.toUpperCase()} ${path} must remain internal.`,
        );
      }
      operation["x-stability-level"] =
        stability === "stable" ? "stable" : "draft";
    }
  }

  return projected;
}

async function main([input, output, option]) {
  if (
    !input ||
    !output ||
    (option !== undefined && option !== "--allow-unmarked-internal")
  ) {
    throw new Error(
      "Usage: prepare-stability-spec.mjs <input> <output> [--allow-unmarked-internal]",
    );
  }
  const document = JSON.parse(await readFile(input, "utf8"));
  const projected = prepareStabilitySpec(document, {
    allowUnmarkedInternal: option === "--allow-unmarked-internal",
  });
  await writeFile(output, `${JSON.stringify(projected, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}

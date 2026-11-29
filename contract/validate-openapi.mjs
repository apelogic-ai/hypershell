import SwaggerParser from "@apidevtools/swagger-parser";
import { fileURLToPath } from "node:url";

export async function validateOpenApi(document) {
  const path = document instanceof URL ? fileURLToPath(document) : document;
  await SwaggerParser.validate(path);
}

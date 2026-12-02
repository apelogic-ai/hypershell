import { createPrivateEnrollmentServer, provisionPrivateEnrollmentFromEnvironment } from "./private-enrollment.ts";

const port = Number(process.env.PORT ?? "8080");
const server = createPrivateEnrollmentServer(() => provisionPrivateEnrollmentFromEnvironment());

function reportStartupFailure(error: unknown): void {
  console.error("Private enrollment server failed to start.", error);
  process.exitCode = 1;
}

server.once("error", reportStartupFailure);
try {
  server.listen(port, "0.0.0.0");
} catch (error) {
  reportStartupFailure(error);
}

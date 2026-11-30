import { createPrivateEnrollmentServer, provisionPrivateEnrollmentFromEnvironment } from "./private-enrollment.ts";

const port = Number(process.env.PORT ?? "8080");
const server = createPrivateEnrollmentServer(() => provisionPrivateEnrollmentFromEnvironment());
server.listen(port, "0.0.0.0");

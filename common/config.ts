// Env shared by the runtime and observability servers, set on the pod by the orchestrator
import "dotenv/config";

export const PROJECT_ID = process.env.PROJECT_ID!;
export const CONTROL_PLANE_URL = process.env.CONTROL_PLANE_URL!;
export const RUNTIME_TOKEN = process.env.RUNTIME_TOKEN!;
/** The project's playground, mounted from the host */
export const WORKSPACE = process.env.WORKSPACE ?? "/workspace";

if (!PROJECT_ID || !CONTROL_PLANE_URL || !RUNTIME_TOKEN) {
  throw new Error("PROJECT_ID, CONTROL_PLANE_URL and RUNTIME_TOKEN are required");
}

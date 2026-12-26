// The project's observability server: titles, error summaries, taxonomy and signal judges
// over the sessions the runtime server wrote.
import fs from "fs";
import path from "path";
import { WORKSPACE } from "../../common/config.js";
import { createServer, start } from "../../common/server.js";
import routes from "./routes.js";

// The observability agents write their own sessions to the cwd: keep them in the project, apart from the chats
const evalDir = path.join(WORKSPACE, ".otto-eval");
fs.mkdirSync(evalDir, { recursive: true });
process.chdir(evalDir);

const app = createServer("observability");
// Same paths as the backend, so the control plane forwards them unchanged
app.use("/agents", routes);
start(app, "observability");

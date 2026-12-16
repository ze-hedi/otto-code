import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

// Imported first by index.ts: imports run before the importing module's body, so modules that
// read process.env at load time (routes/runtime.ts) need the .env loaded here.
// Resolve .env relative to the repo root (two levels up from web_app/backend/)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, "..", "..", "..", ".env");
console.log("[env] loading from:", envPath);
dotenv.config({ path: envPath });

console.log("[env] DEEPSEEK_API_KEY:", process.env.DEEPSEEK_API_KEY ? "SET" : "NOT SET");

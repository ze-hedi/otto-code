import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { codeToAnsi, languageFor } from "./src/highlight.js";

const ANSI = /\x1b\[[0-9;]*m/g;
const strip = (t: string) => t.replace(ANSI, "");

const roots = ["/home/bouchehdahed/code/otto_code/tui/src", "/home/bouchehdahed/code/otto_code/tui/tests", "/home/bouchehdahed/code/otto_code/agent_loop", "/home/bouchehdahed/code/otto_code/common", "/home/bouchehdahed/code/otto_code/runtime"];
const files: string[] = [];
const walk = (dir: string, depth = 0) => {
  if (depth > 3) return;
  let entries: string[] = [];
  try { entries = readdirSync(dir); } catch { return; }
  for (const e of entries) {
    if (e === "node_modules" || e.startsWith(".")) continue;
    const p = join(dir, e);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walk(p, depth + 1);
    else if (st.isFile() && st.size < 200_000) files.push(p);
  }
};
for (const r of roots) walk(r);

let checked = 0, mismatch = 0, lineMismatch = 0, openColor = 0, threw = 0;
const exts = new Map<string, number>();
for (const f of files) {
  const lang = languageFor(f);
  if (!lang) continue;
  exts.set(extname(f), (exts.get(extname(f)) ?? 0) + 1);
  const text = readFileSync(f, "utf8");
  if (text.split("\n").length > 400) continue;
  let out: string;
  try { out = codeToAnsi(text, lang); } catch (e) { threw++; console.log("THREW", f, e); continue; }
  checked++;
  if (strip(out) !== text) {
    mismatch++;
    if (mismatch <= 5) {
      console.log("TEXT MISMATCH", f, lang);
      const a = strip(out).split("\n"), b = text.split("\n");
      for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) {
        console.log("  line", i, "\n   in :", JSON.stringify(b[i]), "\n   out:", JSON.stringify(a[i])); break;
      }
    }
  }
  const ol = out.split("\n"), il = text.split("\n");
  if (ol.length !== il.length) { lineMismatch++; console.log("LINE COUNT", f, ol.length, il.length); }
  for (let i = 0; i < ol.length; i++) {
    const line = ol[i]!;
    if (/38;2;\d+;\d+;\d+m/.test(line) && !line.endsWith("\x1b[39m")) { openColor++; if (openColor <= 5) console.log("OPEN COLOR", f, i, JSON.stringify(line).slice(0, 160)); }
  }
}
console.log("files by ext:", [...exts].map(([e, n]) => `${e}:${n}`).join(" "));
console.log(`checked=${checked} textMismatch=${mismatch} lineMismatch=${lineMismatch} openColorLines=${openColor} threw=${threw}`);

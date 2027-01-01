import { languageFor, normalizeLanguage, codeToAnsi } from "./src/highlight.js";

const paths = [".ts", "a.ts", "a.TS", "src\\app.tsx", ".bashrc", "bashrc", "Makefile.am", "Makefile", "makefile", "foo.mk", "Dockerfile", "Dockerfile.dev", "dockerfile", "x.tar.gz", "a.", ".", "..", "", undefined, "dir.with.dots/file", "notes.bogus", "CMakeLists.txt", "a.d.ts", "a.test.ts", "config.yml", "a.json5", "a.jsonc", "a.mdx", "a.hbs", "a.vue", "a.svelte", "a.patch", "a.diff", "LICENSE", "a.py3", "a.dockerfile"];
console.log("--- languageFor ---");
for (const p of paths) console.log(`${JSON.stringify(p)} -> ${languageFor(p)}`);

const langs = ["ts", " TSX ", "ts title=greet", "ts,foo", "c++", "C++", "cpp", "h", "shell-session", "sh", "zsh", "console", "json with comment", "html", "JSX", "py", "python3", "text", "plaintext", "", "   ", undefined, "klingon", "ts\nfoo", "diff", "patch", "md", "markdown", "properties", "env", "dotenv", "docker", "Dockerfile"];
console.log("\n--- normalizeLanguage ---");
for (const l of langs) console.log(`${JSON.stringify(l)} -> ${normalizeLanguage(l)}`);

console.log("\n--- codeToAnsi with unusual language values ---");
for (const l of ["ts", "typescript", "TS ", "ts title=x", "c++", "text", undefined as any, null as any, 42 as any]) {
  const out = codeToAnsi("const a = 1;", l as any);
  console.log(`${JSON.stringify(l)} colored=${/38;2;/.test(out)}`);
}

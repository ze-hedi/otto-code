import { codeToAnsi, languageFor, normalizeLanguage } from "./src/highlight.js";
const ANSI = /\x1b\[[0-9;]*m/g;
const strip = (t: string) => t.replace(ANSI, "");
const colored = (t: string) => /38;2;\d+;\d+;\d+m/.test(t);

const dockerfile = `FROM node:20 AS build\nRUN npm ci\n# comment\nENV A=1\nCMD ["node", "x"]\n`;
const makefile = `# comment\nbuild: deps\n\t$(CC) -o $@ main.c\n`;
const yaml = `# comment\nkey: true\n`;

console.log("languageFor('Dockerfile') =", JSON.stringify(languageFor("Dockerfile")));
console.log("  -> codeToAnsi(content, 'dockerfile') colored =", colored(codeToAnsi(dockerfile, languageFor("Dockerfile"))));
console.log("  -> codeToAnsi(content, languageFor) strip-equal =", strip(codeToAnsi(dockerfile, languageFor("Dockerfile"))) === dockerfile);
console.log("normalizeLanguage('dockerfile') =", JSON.stringify(normalizeLanguage("dockerfile")));
console.log("normalizeLanguage('makefile') =", JSON.stringify(normalizeLanguage("makefile")));
console.log("languageFor('Makefile') =", JSON.stringify(languageFor("Makefile")));
console.log("  -> colored =", colored(codeToAnsi(makefile, languageFor("Makefile"))));
console.log("control: yaml colored =", colored(codeToAnsi(yaml, languageFor("a.yaml"))));

// which registered ids are not reachable through normalizeLanguage?
const ids = ["bash","c","cpp","csharp","css","diff","dockerfile","go","ini","java","javascript","json","makefile","markdown","php","python","ruby","rust","sql","typescript","xml","yaml"];
console.log("\nregistered ids NOT resolvable via normalizeLanguage(id):",
  ids.filter(id => normalizeLanguage(id) !== id).join(", "));
// every string languageFor can return must be resolvable by normalizeLanguage (else highlighting silently no-ops)
const extSamples = ["a.ts","a.js","a.json","a.py","a.sh","a.go","a.rs","a.java","a.c","a.h","a.cpp","a.css","a.html","a.yaml","a.md","a.sql","a.rb","a.php","a.toml","a.diff","a.mk","Makefile","Dockerfile"];
console.log("\nlanguageFor(x) -> normalizeLanguage(languageFor(x)) round trip failures:");
for (const s of extSamples) {
  const a = languageFor(s);
  const b = a ? normalizeLanguage(a) : undefined;
  if (a !== b) console.log(`  ${s}: languageFor=${JSON.stringify(a)} normalizeLanguage=${JSON.stringify(b)}`);
}

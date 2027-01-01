import hljs from "highlight.js/lib/core";
import { codeToAnsi } from "./src/highlight.js";

const ANSI = /\x1b\[[0-9;]*m/g;
const strip = (t: string) => t.replace(ANSI, "");
const esc = (s: string) => s.replace(/\x1b/g, "\\e");

// multi-line nested spans: markdown with a fenced js block (subLanguage)
const md = "# T\n\n```js\nconst a = 1;\nfunction f() {\n  return `x${a}`;\n}\n```\n\ntext\n";
const html = hljs.highlight(md, { language: "markdown", ignoreIllegals: true }).value;
console.log("RAW HTML:", html.replace(/\n/g, "\\n"));
const out = codeToAnsi(md, "markdown");
console.log("\nANSI:", esc(out));
console.log("strip equal:", strip(out) === md);
out.split("\n").forEach((l, i) => {
  if (/38;2;/.test(l)) console.log(`line ${i} endsReset=${l.endsWith("\x1b[39m")} startsColor=${/^\x1b\[38;2/.test(l)} :: ${esc(l)}`);
});

// nested same-color spans
const py = `"""doc ${'${'}x}"""\n`;
console.log("\npython triple string:", esc(codeToAnsi(py, "python")), "strip ok:", strip(codeToAnsi(py, "python")) === py);

// span-crossing-newline inside a string with nested subst across lines
const js = "const s = `a\n${foo()}\nb`;\n";
console.log("\njs template:", esc(codeToAnsi(js, "javascript")), "strip ok:", strip(codeToAnsi(js, "javascript")) === js);

// source text that literally looks like a span tag
const tricky = 'const s = "<span class=\\"hljs-keyword\\">x</span>";\n';
console.log("\nliteral span text:", esc(codeToAnsi(tricky, "ts")), "strip ok:", strip(codeToAnsi(tricky, "ts")) === tricky);
console.log("hljs escapeHTML check:", hljs.highlight('"<span>"', { language: "ts" }).value);

import React from "react";
import { renderToString } from "ink";
import { codeToAnsi, languageFor } from "./src/highlight.js";
import { EditView, WriteView } from "./src/code-view.js";

const ANSI = /\x1b\[[0-9;]*m/g;
const strip = (t: string) => t.replace(ANSI, "");
const hasColor = (t: string) => /38;2;\d+;\d+;\d+m/.test(t);

const line = (i: number) => `export function f${i}(x: number): string { return \`v\${x + ${i}}\`; } // c${i}`;

// guard boundaries
for (const n of [400, 401, 5000]) {
  const text = Array.from({ length: n }, (_, i) => line(i)).join("\n");
  const t0 = performance.now();
  const out = codeToAnsi(text, "typescript");
  const ms = performance.now() - t0;
  console.log(`guard n=${n}: colored=${hasColor(out)} textPreserved=${strip(out) === text} time=${ms.toFixed(1)}ms outLen=${out.length}`);
}

// unregistered language and undefined
const small = "const a = 1; // x\n";
console.log("unregistered lang 'klingon' identical:", codeToAnsi(small, "klingon") === small);
console.log("language undefined identical:", codeToAnsi(small, undefined) === small);
console.log("empty language '' identical:", codeToAnsi(small, "") === small);
console.log("normalizeLanguage('c++'):", languageFor("a.cpp"), "| normalizeLanguage('c++'):", (await import("./src/highlight.js")).normalizeLanguage("c++"));

// EditView perf, 400-line file fragment
const before = Array.from({ length: 400 }, (_, i) => line(i)).join("\n");
const after = before.replace("// c200", "// CHANGED");
for (const expanded of [false, true]) {
  const t0 = performance.now();
  const out = renderToString(<EditView path="a.ts" oldText={before} newText={after} done={false} expanded={expanded} />, { columns: 100 });
  console.log(`EditView 400-line expanded=${expanded}: ${(performance.now() - t0).toFixed(1)}ms, rendered ${out.split("\n").length} rows, colored=${hasColor(out)}`);
}
// 5000-line write view
const big = Array.from({ length: 5000 }, (_, i) => line(i)).join("\n");
let t0 = performance.now();
const w = renderToString(<WriteView path="a.ts" content={big} expanded />, { columns: 100 });
console.log(`WriteView 5000-line expanded: ${(performance.now() - t0).toFixed(1)}ms, rows=${w.split("\n").length}, colored=${hasColor(w)}`);
// 400-line write view
const mid = Array.from({ length: 400 }, (_, i) => line(i)).join("\n");
t0 = performance.now();
const w2 = renderToString(<WriteView path="a.ts" content={mid} expanded />, { columns: 100 });
console.log(`WriteView 400-line expanded: ${(performance.now() - t0).toFixed(1)}ms, colored=${hasColor(w2)}`);

// EditView with a huge (5000-line) fragment -> guard should leave plain
const beforeBig = big.replace("// c200", "// X");
const beforeBigOld = big;
t0 = performance.now();
const e = renderToString(<EditView path="a.ts" oldText={beforeBigOld} newText={beforeBig} done={false} expanded />, { columns: 100 });
console.log(`EditView 5000-line expanded: ${(performance.now() - t0).toFixed(1)}ms, colored=${hasColor(e)}`);

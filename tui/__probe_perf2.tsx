import React from "react";
import { renderToString } from "ink";
import { EditView, WriteView } from "./src/code-view.js";
import { codeToAnsi } from "./src/highlight.js";

const line = (i: number) => `export function f${i}(x: number): string { return \`v\${x + ${i}}\`; } // c${i}`;
const before = Array.from({ length: 400 }, (_, i) => line(i)).join("\n");
const after = before.replace("// c200", "// CHANGED");
const big = Array.from({ length: 5000 }, (_, i) => line(i)).join("\n");

// warm
codeToAnsi(before, "typescript");
codeToAnsi(before, "typescript");
for (let i = 0; i < 3; i++) {
  let t = performance.now(); codeToAnsi(before, "typescript"); const hl = performance.now() - t;
  t = performance.now(); renderToString(<EditView path="a.ts" oldText={before} newText={after} done={false} expanded />, { columns: 100 }); const c = performance.now() - t;
  t = performance.now(); renderToString(<EditView path="a.unknown" oldText={before} newText={after} done={false} expanded />, { columns: 100 }); const p = performance.now() - t;
  console.log(`400-line EditView run${i}: hl=${hl.toFixed(1)}ms expandedColored=${c.toFixed(1)}ms expandedPlain=${p.toFixed(1)}ms`);
}
for (let i = 0; i < 2; i++) {
  let t = performance.now(); renderToString(<WriteView path="a.ts" content={big} expanded />, { columns: 100 }); const c = performance.now() - t;
  t = performance.now(); renderToString(<WriteView path="a.unknown" content={big} expanded />, { columns: 100 }); const p = performance.now() - t;
  console.log(`5000-line WriteView run${i}: colored=${c.toFixed(1)}ms plain=${p.toFixed(1)}ms`);
}

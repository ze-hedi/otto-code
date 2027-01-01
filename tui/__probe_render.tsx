import React from "react";
import { renderToString } from "ink";
import { EditView, WriteView } from "./src/code-view.js";

const esc = (s: string) => s.replace(/\x1b/g, "\\e");

const before = `const a = 1;
// keep me
function foo() {
  return "old";
}
`;
const after = `const a = 1;
// keep me
function foo() {
  return "new" + 1;
}
`;

const out = renderToString(<EditView path="src/x.ts" oldText={before} newText={after} done={false} expanded />, { columns: 100 });
console.log("=== EditView (ts, columns=100) ===");
console.log(esc(out));

import hljs from "highlight.js/lib/core";
import { codeToAnsi } from "./src/highlight.js";
console.log("languages:", hljs.listLanguages());
console.log("codeToAnsi:", JSON.stringify(codeToAnsi("const a = 1;", "ts")));
console.log("resolve:", import.meta.resolve("highlight.js/lib/core"));

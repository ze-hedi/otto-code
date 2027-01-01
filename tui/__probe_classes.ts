import hljs from "highlight.js/lib/core";
import { codeToAnsi, languageFor, normalizeLanguage } from "./src/highlight.js";
console.log("RESOLVE:", import.meta.resolve("highlight.js/lib/core"));
console.log("LANGS:", hljs.listLanguages().length);
console.log("typeof codeToAnsi:", typeof codeToAnsi, "LANGS2:", hljs.listLanguages().length);

const samples: Record<string,string> = {
  typescript: `/** doc @param x */\nexport class Foo extends Bar {\n  private readonly n: number = 1;\n  constructor(x: string) { super(); this.n = 2; }\n  static greet(name: string): string { return \`hi \${name} <\${this.n}>\`; }\n}\nimport { a } from "./m";\nconst re = /a+b/gi;\ntype T = { a: number };\nfor (const k of Object.keys({})) { console.log(k); }\n`,
  javascript: `import x from "y";\nexport default function f(a = 1) { return a ?? (a || 2); }\nconst o = { get a() { return 1; }, b: \`t\` };\n// comment\n`,
  python: `@decorator\nclass Foo(Base):\n    """doc"""\n    def __init__(self, x=1):\n        self.x = x\n        return None\nfor i in range(10):\n    print(f"{i}", 0x1f, True, None)\nimport os\n`,
  bash: `#!/bin/bash\nset -euo pipefail\nFOO="bar"\nif [[ -n "$FOO" ]]; then\n  echo "hello $FOO" | grep -q bar  # comment\nfi\nfor f in *.txt; do echo "$f"; done\n`,
  json: `{"a": 1, "b": [true, false, null], "c": {"d": "e"}}\n`,
  yaml: `# comment\nkey: value\nlist:\n  - a\n  - b: 2\nnested:\n  true: false\n`,
  xml: `<!DOCTYPE html>\n<div id="a" class="b" data-x='1'>text &amp; more</div>\n<script>var a = 1;</script>\n<style>.b { color: red; }</style>\n`,
  css: `/* c */\n.a #b > c:hover { color: #fff; background: rgb(1,2,3); }\n@media screen and (max-width: 100px) { .d { margin: 0 auto; } }\n`,
  markdown: `# Title\n\n- item\n\n\`\`\`ts\nconst a = 1;\n\`\`\`\n\n[b](http://x) **bold** *it*\n`,
  sql: `-- comment\nSELECT a, b FROM t WHERE x = 'y' AND n > 1 ORDER BY a;\nINSERT INTO t VALUES (1, 'z');\n`,
  rust: `// c\nuse std::io;\n#[derive(Debug)]\npub struct S<'a> { pub f: &'a str }\nimpl S<'_> {\n  pub fn g(&self) -> i32 { 42 }\n}\nfn main() { let s = "x"; println!("{}", s); }\n`,
  go: `package main\nimport "fmt"\n// c\ntype S struct { A int }\nfunc main() {\n  s := &S{A: 1}\n  fmt.Println(\`raw\`, s.A)\n}\n`,
  java: `package a.b;\nimport java.util.List;\n/** doc */\npublic class C {\n  private static final int N = 1;\n  @Override public String toString() { return "x" + N; }\n}\n`,
  c: `#include <stdio.h>\n#define N 10\n/* c */\nint main(int argc, char **argv) { printf("%d\\n", N); return 0; }\n`,
  cpp: `#include <vector>\nnamespace ns {\nclass C { public: virtual int f() const = 0; };\ntemplate<typename T> T g(T t) { return t; }\n}\n`,
  csharp: `using System;\nnamespace N {\n  class C { [Obsolete] public static int Main() { var s = "x"; return 1; } }\n}\n`,
  ruby: `# c\nclass Foo < Bar\n  def initialize(x = 1)\n    @x = x\n  end\n  def to_s; "v#{@x}"; end\nend\nputs Foo.new(2)\n`,
  php: `<?php\n// c\nclass C {\n  public function f($x = 1) { return $x . "s"; }\n}\necho C::f();\n?>\n`,
  diff: `--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n context\n-old\n+new\n`,
  dockerfile: `FROM node:20 AS build\nRUN npm ci\nENV A=1\nCOPY . /app\nCMD ["node", "x"]\n`,
  ini: `[section]\nkey = value\n; comment\n# comment2\nflag = true\n`,
  makefile: `.PHONY: build\nbuild: deps\n\t$(CC) -o $@ $.c\n# comment\n`,
};

const seen = new Set<string>();
for (const [lang, src] of Object.entries(samples)) {
  const html = hljs.highlight(src, { language: lang, ignoreIllegals: true }).value;
  for (const m of html.matchAll(/<span class="([^"]*)">/g)) {
    for (const tok of m[1]!.split(/\s+/)) seen.add(tok);
  }
}
console.log("emitted class tokens:", [...seen].sort().join(", "));
const COLOR_HEX_KEYS = "keyword meta-keyword selector-tag template-tag doctag built_in type class-title link string char attr attribute selector-attr meta-string number literal symbol bullet section addition variable-constant comment quote title function title-function title-class variable variable-language params property attr-name name meta regexp template-variable subst selector-id selector-class deletion".split(" ");
const trivial = (t: string) => t.replace(/^hljs-/, "").replace(/_$/, "");
const used = new Set<string>();
for (const tok of seen) { const c = trivial(tok); if (COLOR_HEX_KEYS.includes(c)) used.add(c); }
console.log("\nCOLOR_HEX keys NEVER matched:", COLOR_HEX_KEYS.filter(k => !used.has(k)).join(", "));
console.log("\nemitted tokens with NO color entry:", [...seen].filter(t => !COLOR_HEX_KEYS.includes(trivial(t))).sort().join(", "));
// raw html of title.class for typescript classes
console.log("\nTS class sample html:", hljs.highlight("class Foo {}", { language: "typescript" }).value);
console.log("python def html:", hljs.highlight("def f(): pass", { language: "python" }).value);
console.log("xml attr html:", hljs.highlight('<div class="a">', { language: "xml" }).value);
console.log("dockerfile html:", hljs.highlight("FROM node:20 AS build", { language: "dockerfile" }).value);
console.log("diff html:", hljs.highlight("-old\n+new", { language: "diff" }).value);

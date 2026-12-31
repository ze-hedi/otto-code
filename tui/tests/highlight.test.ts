import assert from "node:assert/strict";
import test from "node:test";
import { codeToAnsi, languageFor, normalizeLanguage } from "../src/highlight.js";
import { diffLines } from "../src/code-view.js";

const ANSI = /\x1b\[[0-9;]*m/g;
const strip = (text: string) => text.replace(ANSI, "");
const OPEN = /\x1b\[38;2;\d+;\d+;\d+m/;

const snippet = [
  "/** doc <hi> & \"bye\" @param name */",
  "export const greet = (name: string): string => {",
  "  // don't & can't",
  "  return `hello ${name} <${1 + 1}>`;",
  "};",
  "",
].join("\n");

test("languageFor maps extensions and well-known filenames", () => {
  assert.equal(languageFor("src/app.ts"), "typescript");
  assert.equal(languageFor("src/app.tsx"), "typescript");
  assert.equal(languageFor("bin/meri-code.js"), "javascript");
  assert.equal(languageFor("/etc/deep/path/config.yml"), "yaml");
  assert.equal(languageFor("README.md"), "markdown");
  assert.equal(languageFor("Dockerfile"), "dockerfile");
  assert.equal(languageFor("build/Makefile"), "makefile");
  assert.equal(languageFor("rules.mk"), "makefile");
  assert.equal(languageFor("notes.bogus"), undefined);
  assert.equal(languageFor("LICENSE"), undefined);
  assert.equal(languageFor(undefined), undefined);
});

test("normalizeLanguage resolves aliases and rejects what is not registered", () => {
  assert.equal(normalizeLanguage("ts"), "typescript");
  assert.equal(normalizeLanguage(" TSX "), "typescript");
  assert.equal(normalizeLanguage("shell"), "bash");
  assert.equal(normalizeLanguage("console"), "bash");
  assert.equal(normalizeLanguage("yml"), "yaml");
  assert.equal(normalizeLanguage("htm"), "xml");
  assert.equal(normalizeLanguage("ts title=greet"), "typescript");
  assert.equal(normalizeLanguage("klingon"), undefined);
  assert.equal(normalizeLanguage(""), undefined);
  assert.equal(normalizeLanguage(undefined), undefined);
});

test("highlighting preserves the text exactly", () => {
  assert.equal(strip(codeToAnsi(snippet, "typescript")), snippet);
  const xml = "<div data-x='1'>&amp; &lt;b&gt; \"q\"</div>\n";
  assert.equal(strip(codeToAnsi(xml, "xml")), xml);
  const template = "const a = `x<y && z`;\n\n";
  assert.equal(strip(codeToAnsi(template, "typescript")), template);
});

test("unknown or absent languages leave the text untouched", () => {
  assert.equal(codeToAnsi(snippet, "klingon"), snippet);
  assert.equal(codeToAnsi(snippet), snippet);
  assert.equal(codeToAnsi(snippet, undefined), snippet);
  assert.ok(!/\x1b/.test(codeToAnsi(snippet, "klingon")));
});

test("known languages get distinct colors for keywords and strings", () => {
  const colored = codeToAnsi("const s = \"x\";", "typescript");
  assert.match(colored, OPEN);
  const colors = new Set(colored.match(/\x1b\[38;2;\d+;\d+;\d+m/g) ?? []);
  assert.ok(colors.size >= 2, `expected at least two colors, got ${colors.size}`);
});

test("every styled line is self-contained so lines can be rendered apart", () => {
  const colored = codeToAnsi(snippet, "typescript");
  const lines = colored.split("\n");
  assert.equal(lines.length, snippet.split("\n").length);
  lines.forEach((line, index) => {
    if (OPEN.test(line)) assert.ok(line.endsWith("\x1b[39m"), `line ${index} keeps a color open: ${JSON.stringify(line)}`);
  });
  // The line after a mid-comment newline re-opens the comment color.
  const comment = codeToAnsi("/*\n * still inside\n */\nconst x = 1;", "typescript").split("\n");
  assert.match(comment[1]!, /^\x1b\[38;2;\d+;\d+;\d+m/);
  assert.equal(strip(comment.join("\n")), "/*\n * still inside\n */\nconst x = 1;");
});

test("very long inputs are not highlighted", () => {
  const long = Array.from({ length: 401 }, (_, index) => `const x${index} = ${index};`).join("\n");
  assert.equal(codeToAnsi(long, "typescript"), long);
  const atLimit = Array.from({ length: 400 }, (_, index) => `const x${index} = ${index};`).join("\n");
  assert.match(codeToAnsi(atLimit, "typescript"), OPEN);
});

test("diffLines keeps its head/change/tail shape", () => {
  assert.deepEqual(diffLines("a\nb\nc", "a\nB\nc"), [
    { sign: " ", text: "a" },
    { sign: "-", text: "b" },
    { sign: "+", text: "B" },
    { sign: " ", text: "c" },
  ]);
  assert.deepEqual(diffLines("a\nb\nc\nd", "a\nB\nC\nd"), [
    { sign: " ", text: "a" },
    { sign: "-", text: "b" },
    { sign: "-", text: "c" },
    { sign: "+", text: "B" },
    { sign: "+", text: "C" },
    { sign: " ", text: "d" },
  ]);
  assert.deepEqual(diffLines("same", "same"), [{ sign: " ", text: "same" }]);
});

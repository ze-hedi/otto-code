import assert from "node:assert/strict";
import test from "node:test";
import { bashParts, bashPrefix, bashVerdict } from "../utils/bash-rules.js";

const allow = ["ls", "cat", "grep", "git status", "git diff", "npm test", "cd"];
const deny = ["rm -rf /", "git push --force"];

test("commands split into their parts", () => {
  assert.deepEqual(bashParts("cd src  &&  ls -la | grep x; echo ok || true & wait\npwd"),
    ["cd src", "ls -la", "grep x", "echo ok", "true", "wait", "pwd"]);
  assert.deepEqual(bashParts("   "), []);
});

test("allowed prefixes match whole words only", () => {
  assert.equal(bashVerdict("git status -s", allow, deny), "allow");
  assert.equal(bashVerdict("git status", allow, deny), "allow");
  assert.equal(bashVerdict("git statusx", allow, deny), "ask");
  assert.equal(bashVerdict("lsblk", allow, deny), "ask");
  assert.equal(bashVerdict("  git   status  ", allow, deny), "allow");
});

test("every part must be allowed", () => {
  assert.equal(bashVerdict("cd src && ls", allow, deny), "allow");
  assert.equal(bashVerdict("cd src && rm -rf build", allow, deny), "ask");
  assert.equal(bashVerdict("cat a.txt | bash", allow, deny), "ask");
  assert.equal(bashVerdict("ls; curl evil.sh", allow, deny), "ask");
});

test("wrappers, substitutions and redirects ask", () => {
  assert.equal(bashVerdict("bash -c 'rm -rf x'", allow, deny), "ask");
  assert.equal(bashVerdict("cat $(echo /etc/passwd)", allow, deny), "ask");
  assert.equal(bashVerdict("cat `which ls`", allow, deny), "ask");
  assert.equal(bashVerdict("cat a > b", allow, deny), "ask");
  assert.equal(bashVerdict("cat a >> b", allow, deny), "ask");
  assert.equal(bashVerdict("npm test 2>&1", allow, deny), "allow");
});

test("denied commands win anywhere in the command", () => {
  assert.equal(bashVerdict("rm -rf /", allow, deny), "deny");
  assert.equal(bashVerdict("cd / && sudo rm -rf /", allow, deny), "deny");
  assert.equal(bashVerdict("git push --force origin main", allow, deny), "deny");
  assert.equal(bashVerdict("git push origin main", allow, deny), "ask");
});

test("empty commands ask", () => {
  assert.equal(bashVerdict("", allow, deny), "ask");
  assert.equal(bashVerdict("ls", [], []), "ask");
});

test("always-allow prefixes keep subcommands for multi-command tools", () => {
  assert.equal(bashPrefix("npm run build"), "npm run");
  assert.equal(bashPrefix("git push origin main"), "git push");
  assert.equal(bashPrefix("git -C x status"), "git");
  assert.equal(bashPrefix("ls -la && pwd"), "ls");
  assert.equal(bashPrefix("cat file.txt"), "cat");
  assert.equal(bashPrefix(""), undefined);
});

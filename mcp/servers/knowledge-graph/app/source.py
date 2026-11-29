"""Read-only access to the repository a graph describes: path checks, line checks, class scan,
declared namespaces, the git position and the files changed since a commit."""

import re
import subprocess
from pathlib import Path

from app.models import ClassIn

SOURCE_SUFFIXES = {".h", ".hh", ".hpp", ".hxx", ".cpp", ".cc", ".cxx", ".ipp", ".tpp", ".inl"}
TS_SUFFIXES = {".ts", ".tsx"}
SOURCE_SUFFIXES |= TS_SUFFIXES
SKIP_DIRS = {".git", "build", "_build", ".deps", "node_modules", "third_party", "external", "dist"}

# A class/struct definition head: not a forward declaration, `friend class`, or `enum class`.
CLASS_DEF_RE = re.compile(
    r"^\s*(?:template\s*<.*>\s*)?(?:class|struct)\s+(?:\[\[.*?\]\]\s*)?(?:[A-Z][A-Z0-9_]*\s+)?"
    r"([A-Za-z_]\w*)\s*(?:final\b\s*)?(?::(?!:).*)?(?:\{.*)?$"
)
# A TypeScript class or interface definition: `export default abstract class Foo<T> extends ...`.
TS_DEF_RE = re.compile(
    r"^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:class|interface)\s+"
    r"([A-Za-z_$][\w$]*)"
)
# `namespace a::b {` or `namespace a` (brace on the next line); not an alias (`namespace m = x;`).
NAMESPACE_DEF_RE = re.compile(
    r"^\s*(?:inline\s+)?namespace\s+([A-Za-z_]\w*)(?:::\w+)*\s*(?:\{.*)?$"
)


class SourceError(ValueError):
    pass


def name_pattern(name: str) -> re.Pattern:
    name = name.strip()
    if name.startswith("operator"):
        # Spacing varies (`operator ==`), so match the operator with optional whitespace.
        parts = [re.escape(ch) for ch in name.replace(" ", "")[len("operator") :]]
        return re.compile(r"\boperator\s*" + r"\s*".join(parts))
    if name.startswith("~"):
        return re.compile(r"~\s*" + re.escape(name[1:].strip()) + r"(?!\w)")
    return re.compile(r"(?<![\w~])" + re.escape(name) + r"(?!\w)")


def class_pattern(short_name: str, ts: bool = False) -> re.Pattern:
    # TypeScript nodes also cover interfaces, type aliases and services (functions).
    heads = "class|interface|type|enum|function|const|let" if ts else "class|struct"
    return re.compile(rf"\b(?:{heads})\b[^;]*?(?<!\w)" + re.escape(short_name) + r"(?!\w)")


class SourceTree:
    def __init__(self, root: str):
        self.root = Path(root).resolve()
        self._lines: dict[str, list[str]] = {}

    def rel(self, path: str) -> str:
        """Repo-relative POSIX path of an existing file inside the repository."""
        p = Path(path.strip())
        full = (p if p.is_absolute() else self.root / p).resolve()
        if not full.is_relative_to(self.root):
            raise SourceError(f"{path}: outside the repository")
        if not full.is_file():
            raise SourceError(f"{path}: no such file in the repository")
        return full.relative_to(self.root).as_posix()

    def lines(self, rel: str) -> list[str]:
        if rel not in self._lines:
            self._lines[rel] = (self.root / rel).read_text(errors="replace").splitlines()
        return self._lines[rel]

    def check(self, rel: str, line: int, pattern: re.Pattern, what: str) -> str | None:
        lines = self.lines(rel)
        if 1 <= line <= len(lines) and pattern.search(lines[line - 1]):
            return None
        hits = [i + 1 for i, text in enumerate(lines) if pattern.search(text)]
        if hits:
            where = f"it is on line(s) {', '.join(map(str, hits[:8]))}"
        else:
            where = f"it does not appear anywhere in {rel}"
        if line > len(lines):
            return f"{what}: {rel} has only {len(lines)} lines; {where}"
        return f"{what}: line {line} of {rel} does not contain it; {where}"

    def scan_classes(self, dirs: list[str]) -> list[dict]:
        """Class/struct definitions found by a regex scan (a cross-check, not a parser)."""
        found = []
        for d in dirs:
            base = (self.root / d).resolve()
            if not base.is_relative_to(self.root) or not base.is_dir():
                continue
            for f in sorted(base.rglob("*")):
                rel_parts = f.relative_to(self.root).parts
                if f.suffix not in SOURCE_SUFFIXES or SKIP_DIRS.intersection(rel_parts):
                    continue
                rel = f.relative_to(self.root).as_posix()
                def_re = TS_DEF_RE if f.suffix in TS_SUFFIXES else CLASS_DEF_RE
                for i, text in enumerate(self.lines(rel)):
                    if m := def_re.match(text):
                        found.append({"name": m.group(1), "file": rel, "line": i + 1})
        return found

    def declared_namespaces(self, dirs: list[str]) -> set[str]:
        """First segment of every namespace the code declares (`xpansion` for
        `namespace xpansion::logger`), to tell the project's namespaces from libraries'."""
        found = set()
        for d in dirs:
            base = (self.root / d).resolve()
            if not base.is_relative_to(self.root) or not base.is_dir():
                continue
            for f in sorted(base.rglob("*")):
                rel_parts = f.relative_to(self.root).parts
                if f.suffix not in SOURCE_SUFFIXES - TS_SUFFIXES or SKIP_DIRS.intersection(rel_parts):
                    continue
                for text in self.lines(f.relative_to(self.root).as_posix()):
                    if m := NAMESPACE_DEF_RE.match(text):
                        found.add(m.group(1))
        return found

    def _git(self, *args: str) -> str | None:
        """Output of a git command run in the repository; None if git fails."""
        try:
            out = subprocess.run(
                ["git", "-C", str(self.root), *args],
                check=False,
                capture_output=True,
                text=True,
                timeout=5,
            )
        except (OSError, subprocess.TimeoutExpired):
            return None
        return out.stdout.strip() if out.returncode == 0 else None

    def git_position(self, commit: str | None) -> dict | None:
        """The repository's HEAD and how many commits it is ahead of `commit` (the commit a
        graph was synced to). None when the source root is not a git repository."""
        head = self._git("rev-parse", "--short", "HEAD")
        if head is None:
            return None
        behind = self._git("rev-list", "--count", f"{commit}..HEAD") if commit else None
        return {"head": head, "behind": int(behind) if behind is not None else None}

    def changed_files(self, commit: str | None) -> list[str] | None:
        """Source files of the working tree that differ from `commit`: changed by a later
        commit, changed but not committed, deleted, or new. None when there is no commit or the
        source root is not a git repository."""
        if not commit:
            return None
        changed = self._git("diff", "--name-only", "--relative", commit, "--")
        if changed is None:
            return None
        new = self._git("ls-files", "--others", "--exclude-standard") or ""
        return sorted(
            {
                f
                for f in (changed + "\n" + new).splitlines()
                if Path(f).suffix in SOURCE_SUFFIXES and not SKIP_DIRS.intersection(Path(f).parts)
            }
        )


def verify_class(tree: SourceTree, cls: ClassIn) -> list[str]:
    """Normalize every path of `cls` in place; return what is wrong (empty when all is fine)."""
    errors: list[str] = []

    def loc(path: str, line: int, pattern: re.Pattern, what: str) -> str:
        try:
            rel = tree.rel(path)
        except SourceError as e:
            errors.append(f"{what}: {e}")
            return path
        if err := tree.check(rel, line, pattern, what):
            errors.append(err)
        return rel

    short = cls.qualified_name.rsplit("::", 1)[-1]
    ts = Path(cls.file).suffix in TS_SUFFIXES
    cls.file = loc(cls.file, cls.line, class_pattern(short, ts), f"class {cls.qualified_name}")
    for m in cls.methods:
        pattern = name_pattern(m.name)
        m.file = loc(m.file, m.line, pattern, f"method {m.name}{m.signature}")
        if (m.decl_file is None) != (m.decl_line is None):
            errors.append(
                f"method {m.name}{m.signature}: give both decl_file and decl_line, or neither"
            )
        elif m.decl_file is not None:
            what = f"method {m.name}{m.signature} (declaration)"
            m.decl_file = loc(m.decl_file, m.decl_line, pattern, what)
    for a in cls.attributes:
        a.file = loc(a.file, a.line, name_pattern(a.name), f"attribute {a.name}")
    return errors

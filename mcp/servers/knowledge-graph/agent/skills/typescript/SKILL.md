---
name: typescript
description: How to map TypeScript code (Node backends, React frontends) to the knowledge graph - class, interface and service nodes, their relations, inventory, batching and upsert_class payload rules.
---

# TypeScript in the knowledge graph

## Nodes

| `kind` | What it is |
|---|---|
| `class` | A `class` declaration, abstract or not. |
| `interface` | An `interface`, or a `type` alias of an object shape (`type AgentDoc = { ... }`). |
| `service` | A named function outside any class: `function foo()`, `const foo = (...) => ...`, a React component, a hook. Also an Express router: one node for the router variable. |

Skip: type aliases that are unions or primitives (`type Mode = 'a' | 'b'`), enums, constants
that are not functions, `.d.ts` files, tests, and functions nested inside another function.

## Relations (`uses` kinds)

- `inherits`: `class A extends B`, `interface A extends B`.
- `implements`: `class A implements B`.
- `member`: the type of a class property or an interface field (also inside `B[]`,
  `Map<string, B>`, `Promise<B>`).
- `signature`: a parameter or return type of a method or service.
- `body`: used inside a body: `new B()`, a call to service `b()`, a static call `B.x()`, a
  rendered component `<B />`, a type annotation on a local variable.

Put all kinds for one target in one entry. Imports alone are not uses: only what the code
actually uses. A service calling another service is a `body` use of it.

## Naming (`qualified_name`)

- `class` and `interface`: the bare name, `AgentManager`, `KgClass`. If two files define the
  same name, prefix both with their package folder: `frontend::AgentDoc`, `backend::AgentDoc`.
- `service`: `<file stem>::<name>`, with `-` and `.` in the stem turned into `_`:
  `agent_manager::createAgent`, `KnowledgeGraphPage::KnowledgeGraphPage`,
  `agents::router` (for `routes/agents.ts`). This keeps `main`, `router`, `handler` apart.
- In `uses`, give the target's qualified name when it is a service; a bare name is accepted
  for classes and interfaces.

## Inventory (creator)

```bash
# classes and interfaces
grep -rnE '^\s*(export\s+)?(default\s+)?(abstract\s+)?(class|interface)\s+\w+' <folders> \
  --include='*.ts' --include='*.tsx' | grep -v node_modules
# object-shape type aliases
grep -rnE '^\s*(export\s+)?type\s+\w+(<[^>]*>)?\s*=\s*\{' <folders> --include='*.ts' --include='*.tsx'
# services: top-level functions, arrow functions, routers
grep -rnE '^(export\s+)?(default\s+)?(async\s+)?function\s*\*?\s*\w+|^(export\s+)?const\s+\w+\s*(:[^=]+)?=\s*(async\s+)?(\([^)]*\)|\w+)\s*(:[^=]+)?=>|^(export\s+)?const\s+\w+\s*=\s*(express\.)?Router\(' \
  <folders> --include='*.ts' --include='*.tsx'
```

Exclude `node_modules`, `dist` and test files. Arrow functions with a multi-line parameter
list may be missed: skim each file's top-level `const` lines too.

Batching: one folder at a time. A file with its types and services goes in one batch; a big
React page (over ~600 lines) can be a batch on its own. Pass the shared types files (e.g.
`types.ts`) as context to the batches that use them.

## Payload rules (extractor)

**Node.** `file`/`line`: the line with the name (`class Foo`, `interface Foo`,
`function foo`, `const foo =`). `template_params`: the generics as written, e.g. `<T extends
Base>`, else empty. `description`: the node's role in one or two sentences. `namespaces`:
the external packages the node's code uses, as imported (`express`, `@sinclair/typebox`,
`node:fs` as `fs`); not relative imports.

**class.** `methods`: the constructor (`name: "constructor"`), methods, getters/setters
(`get name`) and arrow-function properties. `attributes`: the properties, including the
constructor's parameter properties (`constructor(private store: Store)`). `visibility`: the
TypeScript modifier; `#name` is `private`; no modifier is `public`.

**interface.** `attributes`: the fields (`type` as written, `visibility: public`). `methods`:
the method signatures (`run(x: string): void`, or a field whose type is a function).

**service.** `methods`: exactly one entry, the function itself: `name` = the function name,
`signature` = its parameter list as written, `return_type` = the annotated return type (empty
if none), `visibility`: `public` if exported, else `private`. No attributes.
- A React component: `signature` holds the props; the `description` says what it renders.
  Rendered child components are `body` uses, the props type is a `signature` use.
- An Express router: `methods` holds one entry per route: `name` = the path as written
  (`/:id/clone`), `signature` = the HTTP verb (`POST`), `line` = the line of
  `router.post(...)`. Services and classes a handler calls are `body` uses of the router.

Every method needs `file`, `line` (the line with its name) and a one-sentence `description`.
`decl_file`/`decl_line` are not used in TypeScript.

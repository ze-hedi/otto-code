---
name: cpp
description: How to map C++ code to the knowledge graph - inventory, batching and upsert_class payload rules for classes and structs.
---

# C++ in the knowledge graph

Nodes are classes and structs (`kind`: `class` or `struct`). Free functions are not extracted.

## Inventory (creator)

```bash
grep -rnE '^\s*(template\s*<.*>\s*)?(class|struct)\s+[A-Za-z_]\w*' <source folders> \
  --include='*.h' --include='*.hh' --include='*.hpp' --include='*.hxx' --include='*.cpp' \
  | grep -vE ';\s*$'
```

Drop lines that are not definitions (comments, `friend class`). Also collect the namespace
aliases (`namespace math_opt = ::operations_research::math_opt;`) with
`grep -rnE '^\s*namespace\s+\w+\s*=' <source folders>` and pass them in every task.

Batching: keep a header and its implementation files (`.cpp`, `.hxx`) in the same batch. A
header with many small structs can be a batch on its own.

## Methods defined outside the class (extractor)

```bash
grep -rnE '\b<ClassName>(<[^>]*>)?::(~?[A-Za-z_]\w*|operator[^(]*)\s*\(' <source folder> \
  --include='*.cpp' --include='*.hxx' --include='*.hpp' --include='*.h'
```

Read those definitions: you need them for descriptions and for the `body` uses.

## Payload rules

**Node.** `qualified_name`: enclosing namespaces and classes plus the name, without template
arguments: `xpansion::logger::User`, `Outer::Inner`. `file`/`line`: the line with
`class <Name>` (not the `template<...>` line). `template_params`: e.g. `<typename Derived>`,
else empty.

**Methods.** Every member function: constructors, destructor, operators, static, virtual and
template methods; skip `= delete`.
- `name` as written: `solve`, `~Solver`, `Solver`, `operator=`.
- `signature`: parameter list with qualifiers, e.g. `(const std::filesystem::path& f) const`.
- `return_type`: empty for constructors and destructors.
- `visibility`: from the access section; a `class` starts `private`, a `struct` `public`.
- `file`/`line`: the **definition** (the body: `Class::name` in the `.cpp`/`.hxx`, or the
  in-class line when inline). With no body anywhere (pure virtual, `= default`), the
  declaration.
- `decl_file`/`decl_line`: the in-class declaration when the definition is elsewhere; else omit.

**Attributes.** Every data member, static ones too. `int a, b;` gives two entries.

**uses** (one entry per project class, all kinds in one entry):
- `inherits`: a base class; a CRTP base counts (`class A : public B<A>` uses `B`).
- `member`: an attribute's type, also inside smart pointers or containers.
- `signature`: a parameter or return type.
- `body`: used inside a method body (variable, construction, static call, cast).

A type alias of a project class counts as that class
(`using DataMap = std::map<std::string, SubProblemData>` uses `SubProblemData`).

**namespaces.** The namespaces the class's code refers to, other than `std` and its own:
qualified names, `using namespace`, aliases. Full names with aliases resolved
(`math_opt` -> `operations_research::math_opt`).

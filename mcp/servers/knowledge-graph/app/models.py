import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

Visibility = Literal["public", "protected", "private"]
UseKind = Literal["inherits", "implements", "member", "signature", "body"]
# `service`: a function outside any class (its one method is the function itself).
ClassKind = Literal["class", "struct", "interface", "service"]

GRAPH_NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
QUALIFIED_RE = re.compile(r"^[A-Za-z_]\w*(::[A-Za-z_]\w*)*$")


def normalize_qualified(name: str) -> str:
    """`::Foo::Bar<T> ` -> `Foo::Bar` (graph keys never carry template args or a leading ::)."""
    name = re.sub(r"<.*>", "", name.strip())
    name = re.sub(r"\s+", "", name)
    return name.removeprefix("::")


class MethodIn(BaseModel):
    model_config = ConfigDict(extra="forbid")  # a misspelled key must fail, not vanish

    name: str = Field(
        description="Name as written: `Run`, `~BendersBase` (destructor), `BendersBase` "
        "(constructor), `operator=`."
    )
    signature: str = Field(
        "",
        description="Parameter list with qualifiers, e.g. `(const std::string& path) const`. "
        "Tells overloads apart.",
    )
    return_type: str = Field("", description="Empty for constructors and destructors.")
    visibility: Visibility
    file: str = Field(
        description="Repo-relative file of the definition (the body). For a method without a "
        "body (pure virtual, = default/delete, declared only) use the declaration."
    )
    line: int = Field(ge=1, description="Line of `file` that contains the method name.")
    decl_file: str | None = Field(
        None, min_length=1, description="Header with the declaration, when it differs from `file`."
    )
    decl_line: int | None = Field(None, ge=1)
    description: str = Field(min_length=3, description="One sentence: what the method does.")

    @field_validator("decl_file", "decl_line", mode="before")
    @classmethod
    def _blank_is_none(cls, v):
        # Some clients coerce an explicit null to "" or 0 (pi-ai does for string/integer unions).
        return None if v in ("", 0) or (isinstance(v, str) and not v.strip()) else v


class AttributeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")  # a misspelled key must fail, not vanish

    name: str
    type: str
    visibility: Visibility
    file: str
    line: int = Field(ge=1)
    description: str = Field(min_length=3, description="One sentence: what it holds.")


class UseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")  # a misspelled key must fail, not vanish

    target: str = Field(
        description="The used class, as qualified as you know it (`Output::JsonWriter` or "
        "`JsonWriter`). No template arguments, pointers or references."
    )
    kinds: list[UseKind] = Field(
        min_length=1,
        description="How it is used: `inherits` (base class), `implements` (an interface it "
        "implements), `member` (attribute type), "
        "`signature` (parameter or return type), `body` (inside a method body).",
    )


class ClassIn(BaseModel):
    model_config = ConfigDict(extra="forbid")  # a misspelled key must fail, not vanish

    qualified_name: str = Field(
        description="Fully qualified name without template arguments, e.g. "
        "`xpansion::logger::User`, `BendersBase`; nested: `Outer::Inner`."
    )
    kind: ClassKind = Field(
        description="`class`, `struct`, `interface`, or `service` (a function outside any class)."
    )
    file: str = Field(description="Repo-relative file of the class definition.")
    line: int = Field(ge=1, description="Line with the definition (`class <Name>`, "
        "`interface <Name>`, `function <name>`, ...).")
    description: str = Field(min_length=3, description="1-2 sentences: the class's role.")
    template_params: str = Field("", description="e.g. `<typename Derived>`; empty if none.")
    methods: list[MethodIn] = []
    attributes: list[AttributeIn] = []
    uses: list[UseIn] = []
    namespaces: list[str] = Field(
        [],
        description="Namespaces the class's code uses (qualified names, aliases resolved: "
        "`math_opt` -> `operations_research::math_opt`). `std` and the class's own namespace "
        "are ignored.",
    )

    @field_validator("qualified_name")
    @classmethod
    def _qualified(cls, v: str) -> str:
        v = normalize_qualified(v)
        if not QUALIFIED_RE.match(v):
            raise ValueError(f"invalid qualified name {v!r}")
        return v


class QueryIn(BaseModel):
    cypher: str
    params: dict = {}


class GraphIn(BaseModel):
    name: str | None = None
    source_root: str | None = None


class FinalizeIn(BaseModel):
    commit: str | None = None

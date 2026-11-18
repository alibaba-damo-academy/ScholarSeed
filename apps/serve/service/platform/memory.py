"""Session-scoped memory request contracts; no storage or model dependencies."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from service.platform.vocabulary import BRIDGE_ROUTE_PREFIX

MEMORY_CAPABILITY = "memory"
MEMORY_SYNC_TURNS = 5
MEMORY_SETTINGS_KEY = "memory"
MEMORY_GLOBAL_DIMENSIONS = frozenset(
    ("personal_context", "collaboration_process", "output_requirements")
)
MEMORY_ROUTE_PREFIX = BRIDGE_ROUTE_PREFIX + "memory/"
MEMORY_API_PREFIX = "/api/serve/memory"
MEMORY_GLOBAL_NAMESPACE = "global"
MEMORY_PROJECT_PREFIX = "project-v3:"
MEMORY_QUERY_CHARS = 1024
MEMORY_REFERENCE_LIMIT = 16
MEMORY_SEARCH_PREVIEW_CHARACTERS = 200
MEMORY_SEARCH_DEFAULT_LIMIT = 8
MEMORY_SEARCH_LIMIT = 16
MEMORY_EVIDENCE_PAGE_LIMIT = 16
MEMORY_SOURCE_CHARS = 12000
MEMORY_RESPONSE_CHARACTERS = 12288
MEMORY_OVERVIEW_CHARACTERS = 3200
MEMORY_NAMESPACE_CHARS = 128
MEMORY_INPUT_BYTES = 2_000_000
MEMORY_RESPONSE_OVERHEAD_CHARACTERS = 480
MEMORY_CREDENTIAL_ENV = "MODEL_STUDIO_API_KEY"
MEMORY_DIMENSIONS = (
    "personal_context",
    "collaboration_process",
    "research_question",
    "research_implementation",
    "output_requirements",
)
MemoryDimension = Literal[
    "personal_context",
    "collaboration_process",
    "research_question",
    "research_implementation",
    "output_requirements",
]


def project_memory_namespace(project_id: str) -> str:
    if not isinstance(project_id, str) or not project_id.strip():
        raise ValueError("memory_project_required")
    return MEMORY_PROJECT_PREFIX + project_id


class MemorySearch(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    query: str = Field(
        max_length=MEMORY_QUERY_CHARS,
        description="Keywords, or an empty string to list consolidated entries by dimension.",
    )
    dimensions: list[MemoryDimension] | None = Field(default=None, max_length=5)
    limit: int = Field(
        default=MEMORY_SEARCH_DEFAULT_LIMIT,
        ge=1,
        le=MEMORY_SEARCH_LIMIT,
        description=(
            "Maximum consolidated entries to return per page; a positive integer "
            f"up to {MEMORY_SEARCH_LIMIT} (default {MEMORY_SEARCH_DEFAULT_LIMIT})."
        ),
    )
    offset: int = Field(
        default=0,
        ge=0,
        description="Directory-page offset for an empty query; use the returned next_offset.",
    )


class MemoryRead(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    refs: list[str] = Field(min_length=1, max_length=MEMORY_REFERENCE_LIMIT)
    evidence_offset: int = Field(
        default=0,
        ge=0,
        description="Offset in distinct supporting memories. Continue with the returned next_offset and the same refs.",
    )
    evidence_limit: int = Field(
        default=MEMORY_EVIDENCE_PAGE_LIMIT,
        ge=1,
        le=MEMORY_EVIDENCE_PAGE_LIMIT,
        description=(
            "Maximum distinct supporting memories per page; a positive "
            f"integer up to {MEMORY_EVIDENCE_PAGE_LIMIT} "
            f"(default {MEMORY_EVIDENCE_PAGE_LIMIT})."
        ),
    )
    evidence_source_offset: int = Field(
        default=0,
        ge=0,
        description="For an oversized source list, pass the returned next_source_offset together with next_offset.",
    )
    evidence_only: bool = Field(
        default=False,
        description="Omit memory text, including at offset 0. Later evidence pages always omit text.",
    )


class MemorySourceRead(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    source_ids: list[str] = Field(min_length=1, max_length=MEMORY_REFERENCE_LIMIT)
    offset: int = Field(
        default=0,
        ge=0,
        description="Zero-based Unicode-character offset within each source message.",
    )
    limit: int = Field(
        default=MEMORY_SOURCE_CHARS,
        ge=1,
        le=MEMORY_SOURCE_CHARS,
        description="Maximum Unicode characters to return from each source message.",
    )


class MemoryBindingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    enabled: bool | None = None
    global_enabled: bool | None = None
    project_enabled: bool | None = None

    @model_validator(mode="after")
    def validate_switches(self):
        if (
            self.enabled is not None
            and self.project_enabled is not None
            and self.enabled != self.project_enabled
        ):
            raise ValueError("inconsistent_project_memory_switch")
        return self

    @property
    def project_switch(self) -> bool | None:
        return self.project_enabled if self.project_enabled is not None else self.enabled


class MemoryRemember(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


MEMORY_REQUESTS = {
    "remember": MemoryRemember,
    "search": MemorySearch,
    "read": MemoryRead,
    "source": MemorySourceRead,
}
MEMORY_NATIVE_OPERATIONS = {
    "remember_memory": "remember",
    "search_memory": "search",
    "read_memory": "read",
    "read_source": "source",
}

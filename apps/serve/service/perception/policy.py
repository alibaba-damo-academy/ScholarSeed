"""Object rehearsal and forgetting policy; values are tunable design defaults."""

from __future__ import annotations

import math
from enum import StrEnum
from pathlib import Path

KINDS = frozenset({"literature", "artifact", "behavior"})
WEIGHTS = {
    "change": 1.0,
    "pause": 1.0,
    "interrupt": 1.0,
    "resume": 1.0,
    "confirm": 2.0,
    "accept": 2.0,
    "reject": 2.0,
    "rewrite": 2.0,
    "edit": 2.0,
    "comment": 2.0,
    "mark": 1.0,
    "page": 0.2,
    "scroll": 0.2,
    "zoom": 0.2,
    "open": 0.0,
    "close": 0.0,
}
WEIGHT_POLICY_VERSION = "operation-v1"
REPLAY_WEIGHT_POLICY_VERSION = "operation-v1-reconstructed"
REINFORCEMENT_DIVISOR = 4.0
DURABLE_LITERATURE_ACTIONS = frozenset({"edit", "mark", "comment", "rewrite"})
READ_ACTIONS = frozenset({"page", "scroll", "zoom", "open", "close"})
DAY = 86400.0
INITIAL_HALF_LIFE = 7 * DAY
MAX_HALF_LIFE = 180 * DAY
MAX_STRENGTH = 8.0
REVIEW_INTERVAL = 1800.0
RECALL_THRESHOLD = 0.15
DELETE_THRESHOLD = 0.01
RAW_RETENTION = 30 * DAY
MEMORY_RETENTION = 180 * DAY
MAX_PAYLOAD_CHARS = 24000
MAX_MEMORIES = 12
MAX_FILE_MEMORIES = 1
MAX_MEMORY_CHARS = 1200
MAX_BATCH_EVENTS = 30
MAX_BATCH_OBJECTS = 8
MAX_REBUILD_EVENTS = 2000
MAX_REBUILD_FILES = 100
REBUILD_TIMEOUT = 300.0
WITHDRAWN_SOURCE_DIGEST = "withdrawn"
MAX_SUMMARY_CHARS = 4000
MAX_SUMMARY_ITEMS = 8
EXTRACTION_TIMEOUT = 90.0
TURN_EXTRACTION_BUDGET = 15.0
MAX_INPUT_CHARS = 100000
MAX_OUTPUT_TOKENS = 2500
PURPOSE = "memory.extract"
RECENT_WINDOW = 7 * DAY
MAX_RECENT_EVENTS = 2000
MAX_RECENT_FILES = 8
MAX_CONTEXT_CHARS = 6000
MAX_RECENT_ABSTRACT_CHARS = 500
ARTIFACT_EXCERPT_CHARS = 3000
MAX_DELTA_CHARS = 6000
MAX_RECENT_PROMPT_CHARS = 1500
MAX_SUMMARY_SOURCES = 20

BEHAVIOR_SUBJECTS = frozenset({"setting", "panel", "document_view", "task"})
BEHAVIOR_ACTIONS = frozenset(
    {"change", "pause", "resume", "confirm", "accept", "reject", "rewrite"}
)


UI_WEIGHTS = {"setting": 2.0, "panel": 0.2, "document_view": 0.2}


def strength(value: float, last_review: float, half_life: float, now: float) -> float:
    return value * math.exp2(-max(0.0, now - last_review) / half_life)


INTERRUPT_ACTION = "interrupt"
PERSISTENT_SETTING_PREFIX = "setting:"


class SourceStatus(StrEnum):
    AVAILABLE = "available"
    CHANGED = "changed"
    UNAVAILABLE = "unavailable"
    ARCHIVED = "archived"
    NOT_APPLICABLE = "not_applicable"


SOURCE_FILE_MISSING = "source_file_missing"
SOURCE_CONTEXT_UNAVAILABLE = "source_context_unavailable"

MAX_OBSERVATIONS = 2000
OBSERVATION_HALF_LIFE_DAYS = 7
OBSERVATION_HALF_LIFE = OBSERVATION_HALF_LIFE_DAYS * DAY
OBSERVATION_RANKING_POLICY = "time-category-v1"

MEMORY_DIRECTORY_NAME = "memory"
MEMORY_DATABASE_NAME = "memory.sqlite3"
MEMORY_DATABASE_FILES = frozenset(
    f"{MEMORY_DATABASE_NAME}{suffix}" for suffix in ("", "-wal", "-shm", "-journal")
)


def is_project_memory_database(project_root: Path, path: Path) -> bool:
    return any(
        path == project_root / MEMORY_DIRECTORY_NAME / name for name in MEMORY_DATABASE_FILES
    )


GLOBAL_SCOPE = "global"
PROJECT_SCOPE = "project"
MEMORY_SCOPES = frozenset({GLOBAL_SCOPE, PROJECT_SCOPE})

DIMENSIONS = (
    "personal_background",
    "collaboration",
    "research_focus",
    "research_progress",
    "content_requirements",
)

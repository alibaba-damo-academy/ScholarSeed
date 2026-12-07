from datetime import date, datetime, timedelta
from enum import StrEnum
from typing import Any, Literal, Mapping
from zoneinfo import ZoneInfo

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from service.platform.context import (
    ContextLabelFallback,
    ContextOrigin,
    ContextRefKind,
    ContextRetention,
    SelectionAnchor,
)
from service.scheduling.utils import CRON_LIMIT, cron_date_matches, cron_fields

CARD_TYPE = "scheduled-task"
TITLE_LIMIT = 200
PROMPT_LIMIT = 20000
TASK_ID_LIMIT = 200
REQUEST_ID_LIMIT = 100
WEEK_DAYS = 7
SEARCH_DAYS = 366 * 8
MINUTES_PER_HOUR = 60
HOURS_PER_DAY = 24
INTERVAL_LIMIT = 525600
NO_NEXT_RUN = 0
SCHEDULE_RETRY_SECONDS = 30
MISFIRE_SECONDS = 300


class Frequency(StrEnum):
    ONCE = "once"
    INTERVAL = "interval"
    HOURLY = "hourly"
    DAILY = "daily"
    WEEKLY = "weekly"
    MONTHLY = "monthly"
    CUSTOM = "custom"


class RunState(StrEnum):
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    INTERRUPTED = "interrupted"
    MISSED = "missed"


class RunFailure(StrEnum):
    MISSED = "schedule_missed"
    OFFLINE = "schedule_missed_offline"
    EXECUTION = "schedule_execution_failed"
    INTERRUPTED = "schedule_interrupted"
    SESSION = "schedule_session_unavailable"
    MODEL = "schedule_model_unavailable"
    TURN = "schedule_turn_unavailable"
    REFERENCE = "schedule_reference_unavailable"


class ScheduleExecutionError(RuntimeError):
    def __init__(self, reason: RunFailure, detail: str | None = None) -> None:
        self.reason = reason
        self.detail = detail
        super().__init__(reason)


class ExecutionReference(BaseModel):
    """Conversation input reference saved with a task; re-authorized at execution time, never trusting values derived at save time."""

    model_config = ConfigDict(extra="allow", str_strip_whitespace=True)

    type: Literal["skill", "file", "directory"]
    id: str = Field(min_length=1)
    title: str
    path: str = Field(min_length=1)


class ExecutionContext(BaseModel):
    """Context attachment candidate saved with a task, shaped like the Desktop picker candidates."""

    model_config = ConfigDict(extra="allow", populate_by_name=True, str_strip_whitespace=True)

    kind: ContextRefKind
    source_id: str = Field(min_length=1)
    label: str
    source_revision: str | None = None
    project_id: str | None = None
    retention: ContextRetention = ContextRetention.SESSION
    origin: ContextOrigin = ContextOrigin.EXPLICIT
    label_fallback: ContextLabelFallback | None = Field(default=None, alias="labelFallback")
    selection_source_label: str | None = None
    anchor: SelectionAnchor | None = None

    @field_validator("label_fallback", mode="before")
    @classmethod
    def valid_label_fallback(cls, value: Any) -> Any:
        # Desktop 候选使用页面驼峰值；服务端契约使用蛇形枚举值。
        return {"untitledSession": "untitled_session", "newSession": "new_session"}.get(
            value, value
        )


class ScheduleExecution(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    model_key: str = Field(min_length=1)
    reasoning_effort: str = ""
    references: list[ExecutionReference] = Field(default_factory=list)
    contexts: list[ExecutionContext] = Field(default_factory=list)


class Schedule(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=TITLE_LIMIT)
    prompt: str = Field(min_length=1, max_length=PROMPT_LIMIT)
    frequency: Frequency = Frequency.WEEKLY
    time: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    timezone: str = Field(min_length=1, max_length=100)
    weekdays: list[int] = Field(default_factory=lambda: [0], max_length=WEEK_DAYS)
    month_day: int = Field(default=1, ge=1, le=31)
    once_date: str = Field(default="", max_length=10)
    interval_minutes: int = Field(default=30, ge=1, le=INTERVAL_LIMIT)
    cron: str = Field(default="", max_length=CRON_LIMIT)
    execution: ScheduleExecution | None = None

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (KeyError, ValueError) as error:
            raise ValueError("invalid_timezone") from error
        return value

    @model_validator(mode="after")
    def valid_weekdays(self) -> "Schedule":
        if any(day not in range(WEEK_DAYS) for day in self.weekdays):
            raise ValueError("invalid_weekdays")
        self.weekdays = sorted(set(self.weekdays))
        if self.frequency == Frequency.WEEKLY and not self.weekdays:
            raise ValueError("weekdays_required")
        if self.frequency == Frequency.ONCE:
            if date.fromisoformat(self.once_date).isoformat() != self.once_date:
                raise ValueError("invalid_once_date")
        if self.frequency == Frequency.CUSTOM:
            cron_fields(self.cron)
        return self

    def next_after(self, timestamp: float, *, anchor: float | None = None) -> float:
        zone = ZoneInfo(self.timezone)
        if self.frequency == Frequency.INTERVAL:
            interval = self.interval_minutes * MINUTES_PER_HOUR
            start = timestamp if anchor is None else anchor
            return start + (max(0, (timestamp - start) // interval) + 1) * interval
        start = datetime.fromtimestamp(timestamp, zone).date()
        hour, minute = map(int, self.time.split(":"))
        if self.frequency == Frequency.ONCE:
            candidate = datetime.combine(
                date.fromisoformat(self.once_date), datetime.min.time(), zone
            ).replace(hour=hour, minute=minute)
            instant = candidate.timestamp()
            if datetime.fromtimestamp(instant, zone).replace(tzinfo=None) != candidate.replace(
                tzinfo=None
            ):
                raise ValueError("schedule_time_unavailable")
            return instant if instant > timestamp else NO_NEXT_RUN
        fields, either_day = (
            cron_fields(self.cron) if self.frequency == Frequency.CUSTOM else (None, False)
        )
        hours = (
            sorted(fields[1])
            if fields
            else range(HOURS_PER_DAY) if self.frequency == Frequency.HOURLY else [hour]
        )
        minutes = sorted(fields[0]) if fields else [minute]
        for offset in range(SEARCH_DAYS):
            day = start + timedelta(days=offset)
            if self.frequency == Frequency.WEEKLY and day.weekday() not in self.weekdays:
                continue
            if self.frequency == Frequency.MONTHLY and day.day != self.month_day:
                continue
            if fields and not cron_date_matches(day, fields, either_day):
                continue
            for clock_hour in hours:
                for clock_minute in minutes:
                    candidate = datetime(
                        day.year, day.month, day.day, clock_hour, clock_minute, tzinfo=zone
                    )
                    instant = candidate.timestamp()
                    if datetime.fromtimestamp(instant, zone).replace(
                        tzinfo=None
                    ) != candidate.replace(tzinfo=None):
                        continue
                    if instant > timestamp:
                        return instant
        raise ValueError("schedule_time_unavailable")


class CreateSchedule(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    request_id: str = Field(min_length=1, max_length=REQUEST_ID_LIMIT)
    schedule: Schedule

    @model_validator(mode="after")
    def server_execution(self) -> "CreateSchedule":
        if self.schedule.execution is not None:
            raise ValueError("schedule_execution_is_server_owned")
        return self


class ScheduleCard(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task_id: str = Field(min_length=1, max_length=TASK_ID_LIMIT)


class CreatedSchedule(ScheduleCard):
    ok: Literal[True] = True
    first_run_at: AwareDatetime


class ScheduleList(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ScheduleRevision(ScheduleCard):
    revision: int = Field(ge=1, strict=True)


class UpdateSchedule(ScheduleRevision):
    schedule: Schedule
    enabled: bool | None = None

    @model_validator(mode="after")
    def server_execution(self) -> "UpdateSchedule":
        if self.schedule.execution is not None:
            raise ValueError("schedule_execution_is_server_owned")
        return self


class RunSchedule(ScheduleRevision):
    request_id: str = Field(min_length=1, max_length=REQUEST_ID_LIMIT)


def validate_card(value: Mapping[str, Any]) -> dict[str, Any]:
    if "task_id" in value:
        return ScheduleCard.model_validate(value).model_dump(mode="json")
    schedule = Schedule.model_validate(value)
    dumped = schedule.model_dump(mode="json")
    # 缺省与 null 同义；卡片不输出空 execution，消费端无需区分两者。
    if schedule.execution is None:
        del dumped["execution"]
    return dumped

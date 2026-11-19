"""Synchronize completed conversation batches without adding a second scheduler."""

from datetime import UTC, datetime

from service.memory.service.history import conversation_snapshot
from service.platform.memory import MEMORY_SYNC_TURNS


class MemorySynchronization:
    def __init__(self, sessions, events, memory, bindings, submit) -> None:
        self.sessions, self.events, self.memory = sessions, events, memory
        self.bindings, self.submit = bindings, submit

    def completed(self, session_id: str, owner: str) -> None:
        pending_release = self.memory.versions.pending(session_id)
        self.generate(session_id, owner, automatic=not pending_release)

    def generate(self, session_id: str, owner: str, *, automatic=False) -> dict | None:
        if self.sessions.is_readonly(session_id):
            return None
        switches = self.memory.switches(session_id)
        scopes = tuple(label for label in ("global", "project") if switches[f"{label}_enabled"])
        if not scopes:
            if automatic:
                return None
            raise ValueError("memory_generation_disabled")
        _, namespace = self.memory.scope(session_id, owner)
        activity = self.events.turn_activity_snapshot(session_id)
        completed = {str(row["turn_id"]) for row in activity if row.get("outcome") == "completed"}
        processed = {scope: set() for scope in scopes}
        for job in self.bindings.session_jobs(owner, namespace, session_id):
            if job["state"] not in ("completed", "queued", "running"):
                continue
            for scope in set(scopes).intersection(job["input"].get("maintenance_scopes", ())):
                processed[scope].update(job["input"]["snapshot"].get("completed_turn_ids", ()))
        explicit = self.memory.consume_sync_request(session_id, completed)
        batches = {}
        for scope in scopes:
            pending = frozenset(completed - processed[scope])
            if pending and (not automatic or explicit or len(pending) >= MEMORY_SYNC_TURNS):
                batches.setdefault(pending, []).append(scope)
        if not batches:
            return None
        history = self.sessions.history(session_id)
        history["turns"] = self.events.decorate_history(session_id, history["turns"])
        history["activity_events"] = self.events.activity_snapshot(session_id)
        for message in history["turns"]:
            sent_at = message.get("sent_at")
            if message.get("role") == "user" and isinstance(sent_at, (int, float)):
                message["time"] = datetime.fromtimestamp(sent_at, UTC).isoformat()
        context = conversation_snapshot(
            session_id,
            {
                **history,
                "turns": [row for row in history["turns"] if str(row.get("turn_id")) in completed],
            },
            activity,
        )
        result = None
        for pending, batch_scopes in batches.items():
            batch_history = {
                **history,
                "turns": [row for row in history["turns"] if str(row.get("turn_id")) in pending],
            }
            new_messages = conversation_snapshot(session_id, batch_history, activity)["messages"]
            snapshot = {
                **context,
                "new_message_ids": [message["id"] for message in new_messages],
                "completed_turn_ids": sorted(pending),
            }
            result = self.submit(owner, namespace, session_id, snapshot, tuple(batch_scopes))
        return result

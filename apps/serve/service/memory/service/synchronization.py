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

    def generate(
        self, session_id: str, owner: str, *, automatic=False, idle_before: float | None = None
    ) -> dict | None:
        batches = self.prepare(session_id, owner, automatic=automatic, idle_before=idle_before)
        result = None
        for namespace, snapshot, scopes in batches:
            result = self.submit(owner, namespace, session_id, snapshot, scopes)
        return result

    def prepare(self, session_id, owner, *, automatic=False, idle_before=None):
        if self.sessions.is_readonly(session_id):
            return []
        if idle_before is not None:
            last_activity = self.events.last_conversation_activity_at(session_id)
            if last_activity is None or last_activity > idle_before:
                return []
        switches = self.memory.switches(session_id)
        scopes = tuple(label for label in ("global", "project") if switches[f"{label}_enabled"])
        if not scopes:
            if automatic:
                return []
            raise ValueError("memory_generation_disabled")
        _, namespace = self.memory.scope(session_id, owner)
        activity = self.events.turn_activity_snapshot(session_id)
        completed = {str(row["turn_id"]) for row in activity if row.get("outcome") == "completed"}
        processed = {scope: set() for scope in scopes}
        for job in self.bindings.session_jobs(owner, namespace, session_id):
            # Polling idle sessions must not turn a failed attempt into a 30-second
            # retry loop. Other triggers retain their existing retry behavior.
            recent_attempt = (
                idle_before is not None
                and (job.get("finished_at") or job.get("created_at") or 0) > idle_before
            )
            if job["state"] not in ("completed", "queued", "running") and not recent_attempt:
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
            return []
        if idle_before is not None:
            # Synchronize local edits only for eligible work, not on every idle poll.
            for binding in self.memory._scopes(session_id).values():
                self.memory.service.documents.synchronize(binding["owner"], binding["namespace"])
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
        prepared = []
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
            prepared.append((namespace, snapshot, tuple(batch_scopes)))
        return prepared

#!/usr/bin/env python3
"""Bounded file delivery for ordinary skill callers and evaluation supervisors.

The watcher owns file publication, not the host's native tool scheduler. All
bundled research writes are fenced by state.py. Hosts must cancel their own
native/remote work; its late output cannot enter a frozen budget segment.
"""
import argparse
import copy
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
import state
import finalize
import search_policy
from transport import redact, redact_json

CHECKPOINT_INTERVAL = 30.0
CHECKPOINT_CANDIDATES = 100
CHECKPOINT_TIMEOUT = 10.0
WATCHER_HEARTBEAT_INTERVAL = 2.0
WATCHER_HEARTBEAT_TTL = 10.0
WATCHER_POLL_INTERVAL = .25
WATCHER_RETRY_LIMIT = 12
WATCHER_START_TIMEOUT = 3.0
WATCHER_CLEANUP_TIMEOUT = 1.0
RECEIPT_LOCK_TIMEOUT = .5
DELIVERY_ENVIRONMENT_KEYS = frozenset(
    {"SYSTEMROOT", "WINDIR", "TMP", "TEMP", "TMPDIR", "PYTHONHOME", "PYTHONPATH"}
)


def _worker_environment():
    environment = {name: value for name, value in os.environ.items()
                   if name.upper() in DELIVERY_ENVIRONMENT_KEYS}
    return {**environment, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1"}


def _read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _validated_control(value):
    if not isinstance(value, dict) or value.get("schema_version") != 1:
        raise ValueError("expected an initialized exhaustive-literature-search session")
    budget, revision, run_id = value.get("budget"), value.get("revision"), value.get("run_id")
    if not isinstance(run_id, str) or not run_id or type(revision) is not int or revision < 0:
        raise ValueError("delivery state requires a run_id and a nonnegative revision")
    segment = budget.get("segment_id") if isinstance(budget, dict) else None
    if type(segment) is not int or segment < 1:
        raise ValueError("delivery state requires a budget with a positive segment_id")
    state.research_deadline(budget)
    return value


def _control(session):
    # The authority is atomically replaced. This preliminary read only obtains
    # clock/segment information; freeze_for_delivery rechecks it under its lock.
    return _validated_control(_read_json(state.state_path(session)))


def _directory(session):
    path = Path(session).resolve() / "delivery"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _segment_receipt(directory, segment_id):
    return directory / ("receipt-segment-" + str(segment_id) + ".json")


def _receipt_identity(receipt):
    run_id, segment = receipt.get("run_id"), receipt.get("segment_id")
    if not isinstance(run_id, str) or not run_id or type(segment) is not int or segment < 1:
        raise ValueError("delivery receipt requires a run_id and positive segment_id")
    return run_id, segment


def _read_segment_receipt(path, run_id, segment):
    try:
        receipt = _read_json(path)
    except FileNotFoundError:
        return None
    if not isinstance(receipt, dict) or _receipt_identity(receipt) != (run_id, segment):
        raise ValueError("delivery receipt does not match its run and segment")
    if receipt.get("phase") not in ("checkpoint", "finished"):
        raise ValueError("invalid delivery receipt phase")
    if type(receipt.get("delivered")) is not bool:
        raise ValueError("delivery receipt requires a boolean delivered flag")
    if receipt["delivered"]:
        artifacts = receipt.get("artifacts")
        if (type(receipt.get("exported_revision")) is not int or receipt["exported_revision"] < 0
                or not isinstance(artifacts, dict) or not artifacts
                or not all(isinstance(item, str) and item for item in artifacts.values())):
            raise ValueError("delivered receipt requires valid artifact paths and exported_revision")
    if receipt["phase"] == "finished":
        _receipt_times(receipt, receipt.get("ended_at_epoch"))
    return receipt


def _window(snapshot):
    budget = snapshot["budget"]
    seconds = float(budget.get("delivery_window_seconds", 120))
    if not 0 <= seconds <= 120:
        raise ValueError("delivery window must be between zero and 120 seconds")
    return seconds


def _maximum_deadline(snapshot):
    budget = snapshot["budget"]
    if state.is_unlimited(budget):
        return budget["delivery_deadline_epoch"]
    return state.research_deadline(budget) + _window(snapshot)


def _error(exc):
    return {"type": type(exc).__name__, "message": redact(str(exc))}


def _diagnostic_tail(stderr, limit):
    return redact(stderr.strip())[-limit:]


def _latest(session, run_id, segment_id=None, max_revision=None, deadline=None, *, allow_missing=False):
    """Verify a fallback in a bounded worker, including slow file reads."""
    deadline = time.time() + 5 if deadline is None else deadline
    if time.time() >= deadline:
        raise TimeoutError("no time remains to verify a complete export")
    command = [sys.executable, str(Path(__file__).resolve()), "_lookup", "--session", str(Path(session).resolve()),
               "--run-id", run_id, "--deadline-epoch", str(deadline)]
    if segment_id is not None:
        command.extend(["--segment-id", str(segment_id)])
    if max_revision is not None:
        command.extend(["--max-revision", str(max_revision)])
    if allow_missing:
        command.append("--allow-missing-export")
    result = subprocess.run(command, env=_worker_environment(), capture_output=True, encoding="utf-8",
                            timeout=max(.001, deadline - time.time()), check=False)
    if result.returncode:
        raise ValueError("no verified export: " + _diagnostic_tail(result.stderr, 1500))
    return json.loads(result.stdout)


def _publish_bounded(session, snapshot, deadline):
    """A stalled renderer cannot keep the coordinator in I/O indefinitely.

    Only this package's trusted Python entrypoint is executed, with argv, never
    a shell or a command supplied by a paper. A killed staging export cannot
    replace the prior complete publication.
    """
    if time.time() >= deadline:
        raise TimeoutError("no delivery time remains for export")
    root = finalize.export_directory(session)
    root.mkdir(parents=True, exist_ok=True)
    with (tempfile.TemporaryFile(mode="w+t", encoding="utf-8", dir=_directory(session)) as source,
          tempfile.TemporaryDirectory(prefix=finalize.EXPORT_STAGING_PREFIX, dir=root) as staging):
        json.dump(snapshot, source, ensure_ascii=False, allow_nan=False)
        source.seek(0)
        remaining = deadline - time.time()
        if remaining <= 0:
            raise TimeoutError("export deadline expired before launch")
        result = subprocess.run(
            [sys.executable, str(Path(__file__).resolve()), "_export", "--session", str(Path(session).resolve()),
             "--snapshot-file", "-", "--staging-directory", staging, "--deadline-epoch", str(deadline)],
            stdin=source, env=_worker_environment(), capture_output=True, encoding="utf-8", timeout=remaining, check=False)
        if result.returncode:
            raise RuntimeError("export failed: " + _diagnostic_tail(result.stderr, 2000))
        receipt = json.loads(result.stdout)
        if not isinstance(receipt, dict) or not receipt.get("artifacts"):
            raise ValueError("exporter returned no validated artifact receipt")
        return receipt


def _write_receipt(session, receipt, deadline=None, *, replace_prior=None):
    """Publish machine delivery independently of a model's final message."""
    directory = _directory(session)
    run_id, segment = _receipt_identity(receipt)
    with state.file_lock(str(directory / ".receipt.lock"), deadline=deadline):
        current = _control(session)
        if current["run_id"] != run_id or segment > current["budget"]["segment_id"]:
            raise ValueError("delivery receipt does not belong to an existing segment of this run")
        per_segment = _segment_receipt(directory, segment)
        try:
            previous = _read_segment_receipt(per_segment, run_id, segment)
        except ValueError as exc:
            quarantine = per_segment.with_suffix(".invalid-" + uuid.uuid4().hex + ".json")
            os.replace(per_segment, quarantine)
            receipt["quarantined_receipt"] = str(quarantine)
            receipt.setdefault("errors", []).append({**_error(exc), "operation": "quarantine_receipt"})
            previous = None
        if previous and previous.get("phase") == "finished":
            if receipt.get("phase") != "finished" or (
                    previous.get("export_succeeded") and not receipt.get("export_succeeded")
                    and previous != replace_prior):
                return previous
        state._atomic_json_write(str(per_segment), receipt)
        with state.delivery_state(session, deadline=deadline) as current:
            if current["run_id"] == run_id and current["budget"]["segment_id"] == segment:
                state._atomic_json_write(str(Path(session) / "delivery.json"), receipt)


def _record_error(session, operation, exc):
    # This diagnostic is separate from frozen research state. Failure to write
    # it must not undo a candidate commit or turn a failed export into success.
    try:
        state._atomic_json_write(str(_directory(session) / "last-error.json"), {
            "at_epoch": time.time(), "operation": operation, "error": _error(exc)})
    except (OSError, ValueError):
        pass


def checkpoint(session, force=False):
    """Publish first persisted candidates and bounded periodic full snapshots.

    Called after commits, outside the state lock, as well as by the watcher.
    Export failures never invalidate a successful research-state commit.
    """
    try:
        initial = _control(session)
        research_deadline = state.research_deadline(initial["budget"])
        if time.time() >= research_deadline or initial.get("stop_reason") or initial.get("delivery", {}).get("phase") == "frozen":
            return None
        deadline = min(research_deadline, time.time() + CHECKPOINT_TIMEOUT)
        directory = _directory(session)
        with state.file_lock(str(directory / ".checkpoint.lock"), deadline=min(deadline, time.time() + .2)):
            snapshot = state.read_state(session, deadline=deadline)
            if snapshot["budget"]["segment_id"] != initial["budget"]["segment_id"]:
                return None
            if snapshot.get("stop_reason") or time.time() >= research_deadline:
                return None
            try:
                previous = _read_segment_receipt(Path(session) / "delivery.json", snapshot["run_id"],
                                                 snapshot["budget"]["segment_id"]) or {}
            except (OSError, ValueError):
                previous = {}
            count = len(snapshot["pool"])
            counts = previous.get("counts")
            previous_count = counts.get("total") if isinstance(counts, dict) else None
            try:
                previous_time = float(previous["published_at_epoch"])
            except (KeyError, TypeError, ValueError, OverflowError):
                previous_time = math.nan
            previous_checkpoint = (previous.get("phase") == "checkpoint" and previous["delivered"]
                                   and type(previous_count) is int and previous_count >= 0
                                   and math.isfinite(previous_time))
            due = (force or not previous_checkpoint
                   or (count > 0 and previous_count == 0)
                   or (snapshot["revision"] != previous.get("exported_revision") and
                       (time.time() - previous_time >= CHECKPOINT_INTERVAL
                        or abs(count - previous_count) >= CHECKPOINT_CANDIDATES)))
            if not due:
                return None
            exported = _publish_bounded(session, snapshot, deadline)
            exported_run, exported_segment = _receipt_identity(exported)
            if exported_run != snapshot["run_id"]:
                raise ValueError("checkpoint export belongs to another run")
            if exported_segment != snapshot["budget"]["segment_id"]:
                if (exported.get("publication_status") == "superseded"
                        and exported_segment > snapshot["budget"]["segment_id"]):
                    return None
                raise ValueError("checkpoint export belongs to another segment")
            receipt = {**exported, "phase": "checkpoint", "delivered": True,
                       "export_succeeded": True, "fallback": False,
                       "exported_revision": exported["revision"], "frozen_revision": None,
                       "published_at_epoch": time.time(), "errors": [],
                       "research_deadline_epoch": snapshot["budget"]["deadline_epoch"],
                       "delivery_deadline_epoch": _maximum_deadline(snapshot),
                       "status_note": "Interim snapshot; research may still be running."}
            preserved = _write_receipt(session, receipt, deadline=deadline)
            return receipt if preserved is None else None
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, subprocess.SubprocessError) as exc:
        _record_error(session, "checkpoint", exc)
        return {"phase": "checkpoint_failed", "delivered": False, "errors": [_error(exc)]}


def _pending(snapshot, session):
    import scoring
    papers = list(snapshot.get("pool", {}).values())
    batches = snapshot.get("scoring_batches", {})
    result = {"unreviewed": sum(p.get("status") == "unreviewed" for p in papers),
              "possible": sum(p.get("status") == "possible" for p in papers),
              "scoring_batches": [key for key, batch in batches.items() if batch.get("pending_ids")],
              "source_continuations": [key for key, batch in snapshot.get("batches", {}).items()
                                       if batch.get("cursor") or (batch.get("outcome") or {}).get("truncated")],
              "plans_not_observed_finished": [],
              "late_results_policy": "Raw returns may finish later; no post-stop candidate/evidence/score commits enter this segment. Resume explicitly to recover raw returns."}
    if any(batch.get("protocol_version") == 2 for batch in batches.values()):
        observed = (snapshot.get("delivery") or {}).get("research_stopped_at_epoch", time.time())
        result["scoring_at_snapshot"] = scoring.queue_snapshot(snapshot, now=observed)
        result["scoring_recovery"] = "Inspect pipeline.py inbox for validation failures or unfinished work. Valid received judgments commit automatically. After research closes, resume explicitly and create current assignments before scoring again."
    for path in (Path(session) / "plans").glob("*.json"):
        try:
            plan = _read_json(path)
            if not plan.get("finished_at_epoch"):
                result["plans_not_observed_finished"].append(path.name)
        except (OSError, ValueError):
            result["plans_not_observed_finished"].append(path.name)
    return result


def _receipt_times(receipt, ended_at):
    if not isinstance(receipt, dict) or receipt.get("phase") != "finished":
        raise ValueError("delivery requires a finished receipt")
    times = {field: receipt.get(field) for field in (
        "started_at_epoch", "research_stopped_at_epoch", "delivery_deadline_epoch")}
    times["ended_at_epoch"] = ended_at
    for field, value in times.items():
        if type(value) not in (int, float) or not math.isfinite(value):
            raise ValueError("finished delivery receipt requires a finite " + field)
    return times


def _timing(receipt, ended_at):
    times = _receipt_times(receipt, ended_at)
    started = times["started_at_epoch"]
    stopped = times["research_stopped_at_epoch"]
    receipt.update(ended_at_epoch=ended_at,
                   research_elapsed_seconds=max(0., stopped - started),
                   delivery_elapsed_seconds=max(0., ended_at - stopped),
                   total_elapsed_seconds=max(0., ended_at - started),
                   delivery_window_exceeded=ended_at > times["delivery_deadline_epoch"])
    return receipt


def record_completion(session, receipt, ended_at=None, cleanup=None):
    """Include host cleanup in timing, without changing any exported snapshot."""
    return _record_completion(session, receipt, ended_at, cleanup)


def _record_completion(session, receipt, ended_at=None, cleanup=None, *, replace_prior=None):
    receipt = _timing(copy.deepcopy(receipt), time.time() if ended_at is None else ended_at)
    _receipt_identity(receipt)
    if cleanup is not None:
        try:
            cleaned = redact_json(cleanup)
            json.dumps(cleaned, allow_nan=False)
        except (TypeError, ValueError, RecursionError) as exc:
            receipt.setdefault("errors", []).append({**_error(exc), "operation": "cleanup"})
        else:
            receipt["cleanup"] = cleaned
    try:
        receipt["receipt_persisted"] = True
        preserved = _write_receipt(session, receipt, deadline=time.time() + RECEIPT_LOCK_TIMEOUT,
                                   replace_prior=replace_prior)
    except (OSError, ValueError, TypeError) as exc:
        receipt["receipt_persisted"] = False
        receipt.setdefault("errors", []).append(_error(exc))
        return receipt
    if preserved is not None:
        return preserved
    # Include the completed publication in the returned timing. If that
    # write crosses the boundary, persist the overrun instead of leaving a
    # misleading in-window status on disk.
    try:
        receipt = _timing(receipt, max(receipt["ended_at_epoch"], time.time()))
        if receipt["delivery_window_exceeded"]:
            preserved = _write_receipt(session, receipt, deadline=time.time() + RECEIPT_LOCK_TIMEOUT,
                                       replace_prior=replace_prior)
            if preserved is not None:
                return preserved
    except (OSError, ValueError, TypeError) as exc:
        receipt.setdefault("errors", []).append({**_error(exc), "operation": "timing_update"})
    return receipt


def finish(session, reason="budget_limit", segment_id=None, details=None):
    """Freeze persisted work, independently export, or locate a complete fallback."""
    session = str(Path(session).resolve())
    initial = _control(session)
    untimed = state.is_unlimited(initial["budget"])
    segment = initial["budget"]["segment_id"] if segment_id is None else segment_id
    directory = _directory(session)
    prior_path = _segment_receipt(directory, segment)
    # Looking up an already finished delivery is a read operation, not a new
    # delivery attempt with a fresh clock. Preserve its original completion.
    errors = []
    replace_prior = None
    try:
        prior = _read_segment_receipt(prior_path, initial["run_id"], segment)
    except ValueError as exc:
        prior = None
        errors.append({**_error(exc), "operation": "read_prior_receipt"})
    if (prior and prior.get("phase") == "finished" and prior.get("delivered")
            and (not untimed or prior.get("frozen_revision") is not None)):
        try:
            verified = _latest(session, initial["run_id"], segment_id=segment,
                               max_revision=prior["exported_revision"], allow_missing=True)
            if (verified and verified["revision"] == prior["exported_revision"]
                    and verified["artifacts"] == prior["artifacts"]):
                return {**prior, "superseded_segment": segment != initial["budget"]["segment_id"]}
            replace_prior = prior
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
            errors.append({**_error(exc), "operation": "verify_prior_export"})
    if segment != initial["budget"]["segment_id"]:
        raise state.SupersededSegmentError("old delivery coordinator cannot freeze a resumed segment")
    if reason == "budget_limit" and untimed:
        reason = initial.get("stop_reason")
        if reason is None:
            raise ValueError("untimed research requires an explicit stop reason")
    if not initial.get("stop_reason"):
        state.validate_stop_time(initial["budget"], reason, time.time())
    deadline = _maximum_deadline(initial)
    if deadline is None:
        # Bound the freeze attempt while starting the delivery window at the actual stop.
        deadline = time.time() + CHECKPOINT_TIMEOUT + _window(initial)
    current_delivery = initial.get("delivery") or {}
    if current_delivery.get("phase") == "frozen":
        deadline = min(deadline, current_delivery.get("delivery_deadline_epoch", deadline))
    frozen, exported, fallback = None, None, None
    fresh = False
    # A coordinator that woke too late may locate a previous complete export,
    # but cannot pretend to have a fresh delivery window.
    try:
        if time.time() >= deadline:
            raise TimeoutError("delivery window expired before coordinator completed")
        with state.file_lock(str(directory / (".finish-" + str(segment) + ".lock")), deadline=deadline):
            frozen = state.freeze_for_delivery(session, reason=reason, deadline=deadline,
                                               expected_segment_id=segment, details=redact_json(details))
            delivery = frozen["delivery"]
            deadline = min(deadline, delivery["delivery_deadline_epoch"])
            # Reserve a little of the same delivery window for the receipt.
            # Verify fallback before spending the rest on the final exporter.
            reserve = min(1., max(.02, (deadline - time.time()) * .1))
            export_deadline = deadline - reserve
            try:
                fallback = _latest(session, frozen["run_id"], segment_id=segment,
                                   max_revision=frozen["revision"], deadline=min(export_deadline, time.time() + 2))
            except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
                fallback_error = _error(exc)
            else:
                fallback_error = None
            try:
                exported = _publish_bounded(session, frozen, export_deadline)
                fresh = (exported["revision"] == frozen["revision"] and exported.get("segment_id") == segment)
                if not fresh:
                    raise ValueError("published generation does not match this frozen revision")
            except (OSError, ValueError, TypeError, RuntimeError, subprocess.SubprocessError) as exc:
                errors.append(_error(exc))
                if fallback_error:
                    errors.append(fallback_error)
    except state.SupersededSegmentError:
        raise
    except (OSError, ValueError, TypeError, KeyError, RuntimeError) as exc:
        errors.append(_error(exc))
    if frozen is None and current_delivery.get("phase") != "frozen":
        current = _control(session)
        if current["run_id"] != initial["run_id"] or current["budget"]["segment_id"] != segment:
            raise state.SupersededSegmentError("delivery segment was superseded")
        if current.get("delivery", {}).get("phase") != "frozen":
            return {"phase": "finish_failed", "delivered": False, "segment_id": segment, "errors": errors,
                    "retryable": time.time() < deadline,
                    "status_note": "Research was not frozen; the last complete checkpoint remains available."}
        initial = current
        deadline = min(deadline, current["delivery"]["delivery_deadline_epoch"])
    snapshot = frozen or initial
    if not fresh:
        now = time.time()
        within_window = now + .02 < deadline
        already_frozen = snapshot.get("delivery", {}).get("phase") == "frozen"
        if fallback is None and (within_window or already_frozen):
            try:
                lookup_deadline = min(deadline - .02, now + 2) if within_window else now + 2
                fallback = _latest(session, snapshot["run_id"], segment_id=segment,
                                   max_revision=snapshot["revision"], deadline=lookup_deadline)
            except (OSError, ValueError, TypeError, RuntimeError, subprocess.SubprocessError) as exc:
                errors.append(_error(exc))
        exported = fallback
    delivery = snapshot.get("delivery") or {}
    stopped = delivery.get("research_stopped_at_epoch", min(time.time(), state.research_deadline(snapshot["budget"])))
    frozen_revision = snapshot["revision"] if delivery.get("phase") == "frozen" else None
    recovered_frozen = bool(not fresh and exported and exported.get("revision") == frozen_revision)
    diagnostics = {}
    for field, read in (("current_persisted_counts", lambda: state.snapshot_counts(snapshot)),
                        ("pending", lambda: _pending(snapshot, session))):
        try:
            diagnostics[field] = read()
        except (OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
            diagnostics[field] = None
            errors.append({**_error(exc), "operation": field})
    receipt = {**(exported or {}), "phase": "finished", "session_dir": session,
               "run_id": snapshot["run_id"], "segment_id": segment,
               "delivered": bool(exported and exported.get("artifacts")),
               "export_succeeded": fresh, "fallback": bool(exported and not fresh),
               "frozen_revision": frozen_revision,
               "exported_revision": exported.get("revision") if exported else None,
               "artifacts": (exported or {}).get("artifacts", {}),
               "counts": (exported or {}).get("counts"),
               **diagnostics,
               "stop_reason": snapshot.get("stop_reason") or reason,
               "stop_details": delivery.get("stop_details", redact_json(details)),
               "errors": errors,
               "started_at_epoch": snapshot["budget"]["started_at_epoch"],
               "research_deadline_epoch": snapshot["budget"]["deadline_epoch"],
               "research_stopped_at_epoch": stopped,
               "delivery_deadline_epoch": deadline,
               "unincorporated_revision": snapshot["revision"] if not fresh and not recovered_frozen else None,
               "status_note": ("Frozen snapshot delivered." if fresh else
                               "Previously verified frozen snapshot recovered." if recovered_frozen else
                               "Latest verified complete export returned; newer persisted work was not included." if exported else
                               "No verified complete export could be delivered.")}
    return _record_completion(session, receipt, replace_prior=replace_prior)


def _state_stamp(session):
    return state.state_file_signature(session)


def _write_heartbeat(directory, snapshot, nonce, now):
    segment = snapshot["budget"]["segment_id"]
    with state.delivery_state(directory.parent, deadline=time.time() + RECEIPT_LOCK_TIMEOUT) as current:
        budget = _validated_control(current)["budget"]
        if current["run_id"] != snapshot["run_id"] or budget["segment_id"] != segment:
            raise state.SupersededSegmentError("watcher segment was superseded")
        state._atomic_json_write(str(directory / "watcher.json"), {
            "pid": os.getpid(), "segment_id": segment, "nonce": nonce,
            "heartbeat_at_epoch": now, "research_deadline_epoch": budget["deadline_epoch"]})


def _watcher(directory):
    try:
        value = _read_json(directory / "watcher.json")
        return value if isinstance(value, dict) else None
    except (OSError, ValueError):
        return None


def _recent_watcher(watcher, segment_id):
    return bool(watcher and watcher.get("segment_id") == segment_id
                and type(watcher.get("heartbeat_at_epoch")) in (int, float)
                and 0 <= time.time() - watcher["heartbeat_at_epoch"] < WATCHER_HEARTBEAT_TTL)


def status(session):
    """Report delivery for the active segment, never for a prior checkpoint."""
    directory = Path(session) / "delivery"
    with state.delivery_state(session, deadline=time.time() + RECEIPT_LOCK_TIMEOUT) as snapshot:
        segment = snapshot["budget"]["segment_id"]
        run_id = snapshot["run_id"]
        revision = snapshot["revision"]
        receipt_error = None
        try:
            receipt = _read_segment_receipt(_segment_receipt(directory, segment), run_id, segment)
        except (OSError, ValueError) as exc:
            receipt, receipt_error = None, _error(exc)
    latest = _latest(session, run_id, segment_id=segment, max_revision=revision, allow_missing=True)
    watcher = _watcher(directory)
    return {"segment_id": segment, "latest": latest, "delivery": receipt, "receipt_error": receipt_error, "watcher": watcher,
            "watcher_heartbeat_recent": _recent_watcher(watcher, segment)}


def watch(session, segment_id, nonce):
    directory = _directory(session)
    lease = directory / (".watcher-" + str(segment_id) + ".lock")
    with state.file_lock(str(lease), deadline=time.time() + RECEIPT_LOCK_TIMEOUT):
        last_stamp, heartbeat_at, checked_revision, checked_at = None, 0., None, 0.
        snapshot = None
        consecutive_failures = 0
        while True:
            now = time.time()
            heartbeat_due = now - heartbeat_at >= WATCHER_HEARTBEAT_INTERVAL
            operation, finish_result = "watch", None
            try:
                stamp = _state_stamp(session)
                if (snapshot is None or stamp != last_stamp or heartbeat_due
                        or now >= state.research_deadline(snapshot["budget"])):
                    snapshot = _control(session)
                    last_stamp = stamp
                if snapshot["budget"]["segment_id"] != segment_id:
                    return {"superseded_segment": True}
                revision = snapshot["revision"]
                deadline = state.research_deadline(snapshot["budget"])
                should_finish = snapshot.get("stop_reason") or time.time() >= deadline
                if heartbeat_due and not should_finish:
                    _write_heartbeat(directory, snapshot, nonce, now)
                    heartbeat_at = now
                if should_finish:
                    operation = "finish"
                    finish_result = finish(session, reason=snapshot.get("stop_reason") or "budget_limit",
                                           segment_id=segment_id)
                    if finish_result.get("retryable"):
                        raise OSError("research freeze did not persist")
                    if finish_result.get("receipt_persisted") is False:
                        raise OSError("completion receipt could not be persisted")
                    return finish_result
                if revision != checked_revision or time.time() - checked_at >= CHECKPOINT_INTERVAL:
                    checkpoint(session)
                    checked_revision, checked_at = revision, time.time()
            except state.SupersededSegmentError:
                return {"superseded_segment": True}
            except (OSError, ValueError, KeyError, TypeError) as exc:
                _record_error(session, operation, exc)
                consecutive_failures += 1
                if consecutive_failures >= WATCHER_RETRY_LIMIT:
                    errors = [*(finish_result or {}).get("errors", []), _error(exc)]
                    return {"phase": operation + "_failed", "delivered": False, "supervised": False,
                            "segment_id": segment_id, "errors": errors}
                snapshot = None
                time.sleep(WATCHER_POLL_INTERVAL)
                continue
            consecutive_failures = 0
            time.sleep(min(WATCHER_POLL_INTERVAL, max(0., deadline - time.time())))


def _unsupervised(session):
    return {"supervised": False, "status": "background_watcher_unavailable",
            "delivery_receipt": str(Path(session) / "delivery.json"),
            "limitation": "Only synchronous checkpoints and state deadline guards are available. Host must run watch in a retained process or call finish."}


def _pending_watcher(session, pid=None):
    receipt = {**_unsupervised(session), "status": "watcher_start_pending",
               "limitation": "Watcher ownership or cleanup is not yet confirmed. Check delivery.py status; "
                             "do not launch another watcher while this segment's supervision is unresolved."}
    if pid is not None:
        receipt["watcher_pid"] = pid
    return receipt


def _reap_unclaimed_watcher(process):
    """Reap only the child we launched, while its segment lease is unavailable to it."""
    try:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=WATCHER_CLEANUP_TIMEOUT)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=WATCHER_CLEANUP_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired):
        return process.poll() is not None
    return True


def start(session):
    """Start a file-only child without detaching from the host process group."""
    session = str(Path(session).resolve())
    snapshot = _control(session)
    segment = snapshot["budget"]["segment_id"]
    directory = _directory(session)
    checkpoint(session, force=True)
    if snapshot.get("stop_reason") or time.time() >= state.research_deadline(snapshot["budget"]):
        return finish(session, reason=snapshot.get("stop_reason") or "budget_limit", segment_id=segment)
    watcher_lock = str(directory / (".watcher-" + str(segment) + ".lock"))
    with state.file_lock(str(directory / ".launcher.lock"), deadline=time.time() + WATCHER_START_TIMEOUT):
        try:
            with state.file_lock(watcher_lock, deadline=time.time() + .1):
                pass
        except TimeoutError:
            heartbeat = _watcher(directory)
            if _recent_watcher(heartbeat, segment):
                return {**heartbeat, "supervised": True, "existing_watcher": True}
            return _pending_watcher(session)
        nonce = uuid.uuid4().hex
        with (directory / "watcher.log").open("a", encoding="utf-8") as log:
            process = subprocess.Popen(
                [sys.executable, str(Path(__file__).resolve()), "watch", "--session", session,
                 "--segment-id", str(segment), "--nonce", nonce],
                stdin=subprocess.DEVNULL, stdout=log, stderr=log, env=_worker_environment())
        until = time.time() + WATCHER_START_TIMEOUT
        maximum = _maximum_deadline(snapshot)
        if maximum is not None:
            until = min(until, maximum)
        def registered_watcher():
            heartbeat = _watcher(directory)
            if (_recent_watcher(heartbeat, segment) and heartbeat.get("nonce") == nonce
                    and heartbeat.get("pid") == process.pid):
                return {"supervised": True, "watcher_pid": process.pid,
                        "research_deadline_epoch": snapshot["budget"]["deadline_epoch"],
                        "delivery_deadline_epoch": _maximum_deadline(snapshot),
                        "delivery_receipt": str(Path(session) / "delivery.json")}
            return None

        while process.poll() is None:
            if receipt := registered_watcher():
                return receipt
            remaining = until - time.time()
            if remaining <= 0:
                break
            time.sleep(min(.05, remaining))
        if process.poll() is not None:
            return _unsupervised(session)
        try:
            with state.file_lock(watcher_lock, deadline=time.time() + .1):
                if _reap_unclaimed_watcher(process):
                    return _unsupervised(session)
        except TimeoutError:
            pass
        except OSError as error:
            _record_error(session, "watcher_start_cleanup", error)
        if process.poll() is not None:
            return _unsupervised(session)
        return registered_watcher() or _pending_watcher(session, process.pid)


def initialize(session, query, scope=None, time_budget_minutes=None, started_at_epoch=None,
               delivery_window_seconds=120, mode=None):
    """Ordinary caller entry: persist the run and start its delivery supervisor."""
    captured_start = time.time() if started_at_epoch is None else float(started_at_epoch)
    state.init_state(session, query, scope=scope, mode=mode, time_budget_minutes=time_budget_minutes,
                     started_at_epoch=captured_start, delivery_window_seconds=delivery_window_seconds)
    return start(session)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("init", "start", "watch", "checkpoint", "finish", "status", "guard", "_export", "_lookup"))
    parser.add_argument("--session", required=True)
    parser.add_argument("--reason", default="budget_limit", choices=state.STOP_REASONS)
    parser.add_argument("--segment-id", type=int)
    parser.add_argument("--nonce", default="foreground")
    parser.add_argument("--snapshot-file")
    parser.add_argument("--staging-directory")
    parser.add_argument("--deadline-epoch", type=float)
    parser.add_argument("--query")
    parser.add_argument("--scope")
    parser.add_argument("--time-budget-minutes", type=float)
    parser.add_argument("--mode", choices=tuple(search_policy.USER_MODES))
    parser.add_argument("--started-at-epoch", type=float)
    parser.add_argument("--delivery-window-seconds", type=float, default=120)
    parser.add_argument("--run-id")
    parser.add_argument("--max-revision", type=int)
    parser.add_argument("--allow-missing-export", action="store_true")
    args = parser.parse_args()
    try:
        if args.action == "init":
            if not args.query:
                raise ValueError("init requires the original query")
            result = initialize(args.session, args.query, scope=_read_json(args.scope) if args.scope else None,
                                time_budget_minutes=args.time_budget_minutes, started_at_epoch=args.started_at_epoch,
                                delivery_window_seconds=args.delivery_window_seconds, mode=args.mode)
        elif args.action == "_lookup":
            try:
                result = finalize.read_latest(args.session, run_id=args.run_id, segment_id=args.segment_id,
                                              max_revision=args.max_revision, deadline=args.deadline_epoch)
            except finalize.NoVerifiedExportError:
                if not args.allow_missing_export:
                    raise
                result = None
        elif args.action == "_export":
            if not args.snapshot_file or args.deadline_epoch is None:
                raise ValueError("bounded export requires snapshot and deadline")
            snapshot = json.load(sys.stdin) if args.snapshot_file == "-" else _read_json(args.snapshot_file)
            result = finalize.export_snapshot(args.session, snapshot=snapshot, deadline=args.deadline_epoch,
                                              staging_directory=args.staging_directory)
        elif args.action == "start":
            result = start(args.session)
        elif args.action == "watch":
            segment = args.segment_id or _control(args.session)["budget"]["segment_id"]
            result = watch(args.session, segment, args.nonce)
        elif args.action == "checkpoint":
            result = checkpoint(args.session, force=True)
        elif args.action == "finish":
            result = finish(args.session, reason=args.reason, segment_id=args.segment_id)
        elif args.action == "guard":
            snapshot = _control(args.session)
            state.ensure_active(snapshot, segment_id=args.segment_id)
            result = {"research_allowed": True, "segment_id": snapshot["budget"]["segment_id"],
                      "deadline_epoch": snapshot["budget"]["deadline_epoch"]}
        else:
            result = status(args.session)
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
        if isinstance(result, dict) and (result.get("delivered") is False or result.get("supervised") is False):
            return 2
        return 0
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError) as exc:
        print(json.dumps({"delivered": False, "error": _error(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())

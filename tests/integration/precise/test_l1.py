import json
import signal
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path, PurePosixPath, PureWindowsPath
from threading import Event
from unittest.mock import patch

from l1 import MAX_CONCURRENCY, frozen_input_digest, run_batch
from process_control import ChildProcessCancelled, cancellation_scope, run_cancellable
from reading import OUTCOME_FILE
from run_state import initialize_run, read_state, write_state
from stage_guard import claim_stage

from service.literature.persistence.files import write_reading_bundle

QUOTE = "We report improved results for this evaluation."
PAYLOAD = b"%PDF-1.7\n"
REVISION = "sha256:" + sha256(PAYLOAD).hexdigest()


def downloaded(paper_id, *, managed=True):
    return {
        "paper_id": paper_id,
        "title": f"Paper {paper_id}",
        "status": "downloaded",
        "storage": "managed" if managed else "run",
        "ref": f"paper:{paper_id}" if managed else None,
        "revision": REVISION if managed else None,
        "verified_exists": True,
        "file_path": None if managed else f"downloads/papers/{paper_id}.pdf",
    }


def reading_run(directory, entries):
    run = initialize_run(Path(directory), "Question")
    state = read_state(run)
    state.update(status="READING", search_round=1)
    write_state(run, state)
    manifest = run / "downloads/manifest.json"
    manifest.write_text(json.dumps({"papers": entries}), encoding="utf-8")
    bindings = [manifest]
    for entry in entries:
        if entry["file_path"]:
            path = run / entry["file_path"]
            path.write_bytes(PAYLOAD)
            bindings.append(path)
    lease = claim_stage(run, "reading", 1, bindings)
    return run, lease["token"]


def asset(revision):
    return {
        "source_snapshot": {
            "source_revision": revision,
            "fragments": {"1": {"fragment_id": "original", "text": QUOTE, "pages": [1]}},
        }
    }


def projection(saved, revision, groups, offset, limit, **options):
    return {
        "fields": [{"path": f"card.{groups[0]}", "value": groups[0], "evidence_ids": ["original"]}]
    }


class ReadingL1Tests(unittest.TestCase):
    def test_frozen_paths_use_contract_spelling_and_respect_native_legacy_keys(self):
        native = PureWindowsPath("downloads", "papers", "local.pdf")
        self.assertEqual(frozen_input_digest({native.as_posix(): "canonical"}, native), "canonical")
        self.assertEqual(frozen_input_digest({str(native): "legacy"}, native), "legacy")
        literal = PurePosixPath(str(native))
        self.assertIsNone(frozen_input_digest({native.as_posix(): "other"}, literal))

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.call = self.enterContext(patch("l1.evidence_asset"))
        self.call.side_effect = (
            lambda run, workspace, paper_id, revision, language, **options: asset(revision)
        )
        self.enterContext(patch("l1.project_knowledge", side_effect=projection))

    def test_structured_groups_and_original_sources_for_both_stores(self):
        run, token = reading_run(
            self.temp.name, [downloaded("managed"), downloaded("paid", managed=False)]
        )
        rows = run_batch(run, "en", QUOTE, token=token)["papers"]
        self.assertIsNone(rows[0]["file_path"])
        self.assertEqual(rows[0]["ref"], "paper:managed")
        self.assertEqual(rows[1]["revision"], REVISION)
        self.assertEqual(rows[1]["file_path"], "downloads/papers/paid.pdf")
        for row in rows:
            self.assertEqual(row["l1_status"], "ready")
            self.assertEqual(
                {field["group"] for field in row["l1_fields"]},
                {"results", "limitations", "overview", "method"},
            )
            self.assertTrue(all(field["evidence_ids"] for field in row["l1_fields"]))
        self.assertCountEqual(
            [call.args[2] for call in self.call.call_args_list], ["managed", "paid"]
        )

    def test_rolling_workers_refill_before_first_paper_completes(self):
        run, token = reading_run(
            self.temp.name, [downloaded(str(index)) for index in range(MAX_CONCURRENCY + 1)]
        )
        refill = Event()

        def process(run, workspace, paper_id, revision, language, **options):
            if paper_id == "0":
                self.assertTrue(refill.wait(3))
            if paper_id == str(MAX_CONCURRENCY):
                refill.set()
            return asset(revision)

        self.call.side_effect = process
        self.assertEqual(
            len(run_batch(run, "en", QUOTE, token=token)["papers"]), MAX_CONCURRENCY + 1
        )

    def test_batch_worker_can_run_a_real_child_command(self):
        run, token = reading_run(self.temp.name, [downloaded("managed")])

        def process(run, workspace, paper_id, revision, language, **options):
            result = run_cancellable(
                [sys.executable, "-c", "print('ready')"],
                cwd=run,
                capture_output=True,
                timeout=10,
                **options,
            )
            self.assertEqual(result.stdout.strip(), "ready")
            return asset(revision)

        self.call.side_effect = process
        self.assertEqual(
            run_batch(run, "en", QUOTE, token=token)["papers"][0]["l1_status"], "ready"
        )

    def test_new_run_provisions_the_scoped_l1_bundle_directory(self):
        run, _token = reading_run(self.temp.name, [downloaded("managed")])
        bundle = "work-reading/l1/paper.json"
        write_reading_bundle(run, bundle, b"{}")
        self.assertEqual((run / bundle).read_bytes(), b"{}")

    def test_failed_l1_is_not_reported_as_completed(self):
        run, token = reading_run(self.temp.name, [downloaded("managed")])
        self.call.side_effect = ValueError("generation_failed")
        with self.assertRaisesRegex(ValueError, "generation_failed"):
            run_batch(run, "en", QUOTE, token=token)
        self.assertFalse((run / OUTCOME_FILE).exists())

    def test_parallel_cancellation_reaps_child_and_restores_handler(self):
        child_started = Event()
        original = signal.getsignal(signal.SIGTERM)
        with cancellation_scope() as check, ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(
                run_cancellable,
                [sys.executable, "-c", "import time; time.sleep(30)"],
                capture_output=True,
                timeout=30,
                heartbeat=lambda _elapsed: child_started.set(),
                heartbeat_interval=0.01,
                check_cancelled=check,
            )
            self.assertTrue(child_started.wait(5))
            signal.raise_signal(signal.SIGTERM)
            with self.assertRaises(ChildProcessCancelled) as caught:
                future.result(timeout=15)
            self.assertEqual(caught.exception.signum, signal.SIGTERM)
        self.assertIs(signal.getsignal(signal.SIGTERM), original)

    def test_rejects_changed_frozen_source_and_excess_concurrency(self):
        run, token = reading_run(self.temp.name, [downloaded("paid", managed=False)])
        with self.assertRaisesRegex(ValueError, "concurrency"):
            run_batch(run, "en", QUOTE, token=token, concurrency=MAX_CONCURRENCY + 1)
        (run / "downloads/papers/paid.pdf").write_bytes(PAYLOAD + b"changed")
        with self.assertRaises(ValueError):
            run_batch(run, "en", QUOTE, token=token)
        self.call.assert_not_called()


if __name__ == "__main__":
    unittest.main()

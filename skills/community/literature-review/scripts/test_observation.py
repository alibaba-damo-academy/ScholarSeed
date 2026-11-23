"""The narrow public observation handoff never creates or copies credentials."""
import copy
import asyncio
import json
import subprocess
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import test_native_pipeline as native
from generation_errors import GenerationError
from task_contract import atomic_json, configure
from scripted_generation import invoke
from chapter_pipeline import generate
from workspace_binding import bind
import planning
import slr
try:
    import observation
except ImportError:
    observation = None

CONTEXT = {'turn_id': 'turn', 'generation': 2, 'lease_revision': 3, 'scope': 'scope'}
REFERENCE = 'review-figures-a'


def response():
    return {'ok': True, 'context': dict(CONTEXT),
            'subtask': {'key': 'literature-review.figures', 'execution_ref': REFERENCE,
                        'attempt_id': 'attempt', 'recorded_status': 'running'},
            'observation': {'confirmed': True, 'active': True, 'terminal': False,
                            'generation': 'native-generation', 'revision': 4, 'watermark': 8,
                            'safe_reason': ''}}


class ObservationTest(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(observation, 'a dedicated public observation client is required')
        fixture = native.NativeTest()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.ws = fixture.ws
        atomic_json(self.ws/'.slr-binding.json', {'observation_context': CONTEXT})

    def test_client_uses_only_existing_public_cli_and_exact_context_reference(self):
        result = subprocess.CompletedProcess([], 0, json.dumps(response()), '')
        with patch('observation.subprocess.run', return_value=result) as run:
            value = observation.observe(self.ws, REFERENCE, timeout=1)
        argv = run.call_args.args[0]
        self.assertEqual(argv[1:7], ['-X', 'utf8', '-m', 'service.cli.bridge', 'task', 'observe'])
        self.assertEqual(json.loads(argv[-1]), {'context': CONTEXT, 'key': 'literature-review.figures', 'execution_ref': REFERENCE})
        self.assertNotIn('env', run.call_args.kwargs)
        self.assertEqual(value['subtask']['attempt_id'], 'attempt')

    def test_terminal_unknown_stale_and_malformed_observations_fail_closed(self):
        variants = []
        for field, value in (('active', 1), ('confirmed', 'true'), ('terminal', 0),
                             ('revision', True), ('watermark', -1), ('generation', '')):
            data = response(); data['observation'][field] = value; variants.append(data)
        data = response(); data['context']['generation'] += 1; variants.append(data)
        data = response(); data['subtask']['execution_ref'] = 'replacement'; variants.append(data)
        data = response(); data['subtask']['attempt_id'] = ''; variants.append(data)
        data = response(); data['observation'].update(active=False, confirmed=False); variants.append(data)
        data = response(); data['observation'].update(active=False, terminal=True); variants.append(data)
        for data in variants:
            with self.subTest(data=data):
                result = subprocess.CompletedProcess([], 0, json.dumps(data), '')
                with patch('observation.subprocess.run', return_value=result), self.assertRaises(GenerationError):
                    observation.observe(self.ws, REFERENCE, timeout=1)

    def test_terminal_and_unknown_diagnostics_keep_only_verified_public_observation(self):
        for terminal in (False, True):
            data = response()
            data['observation'].update(confirmed=terminal, active=False, terminal=terminal,
                                       safe_reason='actor_not_active', credential='not-public')
            result = subprocess.CompletedProcess([], 0, json.dumps(data), '')
            with self.subTest(terminal=terminal), patch('observation.subprocess.run', return_value=result):
                with self.assertRaises(GenerationError) as error:
                    observation.observe(self.ws, REFERENCE, timeout=1)
                report = error.exception.report()
                expected = {key:value for key,value in data['observation'].items() if key != 'credential'}
                self.assertEqual(report.get('observation'), expected)
                self.assertEqual(report.get('execution_ref'), REFERENCE)
                self.assertEqual(report.get('attempt_id'), 'attempt')
                self.assertNotIn('not-public', json.dumps(report))

    def test_missing_capability_and_standalone_host_are_explicit_failures(self):
        for result in (subprocess.CompletedProcess([], 1, '{"ok":false,"error":"task_observation_context_unavailable"}', ''),
                       subprocess.CompletedProcess([], 0, 'not json', '')):
            with patch('observation.subprocess.run', return_value=result), self.assertRaises(GenerationError):
                observation.observe(self.ws, REFERENCE, timeout=1)
        atomic_json(self.ws/'.slr-binding.json', {})
        with patch('observation.subprocess.run') as run, self.assertRaises(GenerationError):
            observation.observe(self.ws, REFERENCE, timeout=1)
        run.assert_not_called()

    def test_capture_saves_public_context_only_and_binding_remains_reusable(self):
        activation = {'ok': True, 'observation_context': CONTEXT, 'credential': 'must-not-copy'}
        observation.capture(self.ws, activation)
        self.assertEqual(json.loads((self.ws/'.slr-binding.json').read_text()), {'observation_context': CONTEXT})
        for value in (True, -1, '2'):
            bad = copy.deepcopy(activation); bad['observation_context']['generation'] = value
            with self.assertRaises(GenerationError):
                observation.capture(self.ws, bad)
        (self.ws/'.slr-binding.json').unlink()
        launcher = bind(self.ws, native.ROOT)
        observation.capture(self.ws, activation)
        self.assertEqual(bind(self.ws, native.ROOT), launcher)

    def test_running_call_cannot_follow_a_new_activation_context(self):
        frozen = dict(CONTEXT)
        observation.capture(self.ws, {'observation_context': {**CONTEXT, 'lease_revision': 4}})
        with patch('observation.subprocess.run') as run:
            try:
                with self.assertRaises(GenerationError):
                    observation.observe(self.ws, REFERENCE, timeout=1, expected_context=frozen)
            except TypeError as exc:
                self.fail('The caller must freeze its activation context: '+str(exc))
        run.assert_not_called()

    def test_execution_refresh_does_not_change_scientific_packets_or_repeat_completed_calls(self):
        model = native.Model()
        with patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
            asyncio.run(generate(self.ws, native.CFG, native.CFG, model, execution_ref='first'))
        generation = self.ws/'05_generation'
        packet = (generation/'refine.packet.json').read_bytes()
        chapters = {path.name: path.read_bytes() for path in (generation/'chapters').iterdir()}
        calls = len(model.calls)
        (generation/'full_draft_v2.tex').unlink()
        observation.capture(self.ws, {'observation_context': {**CONTEXT, 'turn_id': 'continued', 'generation': 7}})
        asyncio.run(generate(self.ws, native.CFG, native.CFG, model, execution_ref='second'))
        self.assertEqual(len(model.calls), calls)
        self.assertEqual((generation/'refine.packet.json').read_bytes(), packet)
        self.assertEqual({path.name: path.read_bytes() for path in (generation/'chapters').iterdir()}, chapters)
        self.assertNotIn(b'execution_ref', packet)
        self.assertNotIn(b'observation_context', packet)

    def test_text_attempt_receipt_bounds_the_actual_call_with_epoch_timestamps(self):
        class Client:
            async def chat_stream(self, messages, **kwargs):
                kwargs['_capture'].update(finish_reason='stop')
                return 'Complete prose'
        before = time.time()
        _, receipt = asyncio.run(invoke(self.ws, 'chapter_test', [{'role':'user','content':'Write'}],
                                        native.CFG, client=Client(), json_output=False))
        after = time.time()
        attempt = json.loads((self.ws/'_logs/llm'/receipt['request_id']/'attempt-1.json').read_text())
        self.assertGreaterEqual(attempt.get('started_at', -1), before)
        self.assertLessEqual(attempt.get('completed_at', float('inf')), after)
        self.assertGreaterEqual(attempt['completed_at'], attempt['started_at'])

    def test_fresh_plan_receipt_refresh_preserves_approved_plan_and_frozen_scientific_work(self):
        configure(self.ws, {'execution': {'mode': 'standard'}, 'sources': {'policy': 'discover', 'refs': []}})
        plan = planning.packet(self.ws)
        atomic_json(self.ws/planning.PLAN_DECISION,
                    {'state': planning.APPROVED, 'approved_snapshot': planning.snapshot(self.ws)})
        with patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
            asyncio.run(generate(self.ws, native.CFG, native.CFG, native.Model()))
        files = [self.ws/relative for relative in ('04_outline/outline.json', '02_retrieval/selected_paper.json',
                 '05_generation/_internal/chapter_packets.json', '05_generation/full_draft_v2.tex', planning.PLAN_DECISION)]
        frozen = {path: path.read_bytes() for path in files}
        activation = {'ok': True, 'observation_context': {**CONTEXT, 'turn_id': 'continued', 'generation': 8}}
        args = SimpleNamespace(action='plan-packet', workspace=str(self.ws), receipt='new-turn-receipt',
                               request=None, plan_action=None, patch=None, full=True)
        with patch('slr.receipts.read', return_value=activation), patch('slr.emit') as emit:
            self.assertEqual(slr.cmd_writing(args), 0)
        refreshed = emit.call_args.args[0]
        self.assertEqual(refreshed['packet_id'], plan['packet_id'])
        self.assertEqual(refreshed['confirmation']['state'], planning.APPROVED)
        self.assertEqual({path: path.read_bytes() for path in files}, frozen)
        self.assertEqual(observation.load_context(self.ws), activation['observation_context'])


if __name__ == '__main__':
    unittest.main()

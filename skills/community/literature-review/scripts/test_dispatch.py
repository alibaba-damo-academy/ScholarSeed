"""Offline scheduling contracts; these do not establish real model acceptance."""
import asyncio
import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import test_native_pipeline as native
from chapter_pipeline import generate
from generation_errors import GenerationError
from manuscript import prepare, run_script
from operator_cli import figure_plan
from task_contract import atomic_json
import slr
import rendering
import test_observation as observed
from platform_io import child_state, CHILD_RUNNING, child_active, process_options, stop_owned_process


class DispatchTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        fixture = native.NativeTest()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.ws = fixture.ws
        self.outline = fixture.outline
        atomic_json(self.ws/'.slr-binding.json', {'observation_context': observed.CONTEXT})
        probe = patch('chapter_pipeline.render_active', return_value=True, create=True)
        self.active_worker = probe.start()
        self.addCleanup(probe.stop)

    def prepare_figures(self, dependent=False, mixed=False):
        figure = {'figure_id': 'F1', 'purpose': 'Explain mechanisms',
                  'content_plan': 'Show a conditional relation', 'caption_draft': 'Mechanism diagram.',
                  'visual_guidance': 'Simple schematic', 'paper_ids': ['p1']}
        self.outline['outline_tree'][1]['figures'] = [figure]
        if dependent:
            self.outline['outline_tree'][2]['figures'] = [{**figure, 'figure_id': 'F2'}]
            if not mixed:
                self.outline['outline_tree'][1].pop('figures')
        atomic_json(self.ws / '04_outline/outline.json', self.outline)
        prepare(self.ws)
        self.report = self.ws / '05_generation/_status/figures_plan_generate.json'
        self.preparation = json.loads((self.ws / '05_generation/_internal/manuscript_contract.json').read_text())['preparation_id']
        if not dependent:
            self.submit(['F1'])

    def submit(self, ids):
        figure_plan(self.ws, {'preparation_id': self.preparation, 'items': [
            {'figure_id': fid, '_render_mode': 'forest_taxonomy', '_caption': 'Completed caption.',
             '_latex_body': r'\begin{forest}[Mechanism[Condition]]\end{forest}'} for fid in ids]})

    def signal(self, status='RUNNING', stage='rendering', preparation=None):
        atomic_json(self.report, {'status': status, 'stage': stage,
                                 'preparation_id': preparation or self.preparation, 'child_pid': 123,
                                 'execution_ref': getattr(self, 'execution_ref', None),
                                 'render_nonce': getattr(self, 'render_nonce', 'a'*32)})

    async def test_active_actor_command_failure_waits_for_retry_dispatch_and_overlaps(self):
        self.prepare_figures()
        self.execution_ref = observed.REFERENCE
        self.signal('FAILED', 'figures_plan_generate')
        failure_report = self.report.read_text()
        owner_seen = asyncio.Event()
        chapter_started = asyncio.Event()
        rendering_done = asyncio.Event()
        loop = asyncio.get_running_loop()
        owner = self

        def observer(*args, **kwargs):
            loop.call_soon_threadsafe(owner_seen.set)
            return observed.response()

        class RetryModel(native.Model):
            async def chat_stream(self, messages, **kwargs):
                packet = json.loads(messages[1]['content'])
                if 'sources' in packet:
                    owner.assertTrue(rendering_done.is_set())
                else:
                    owner.assertEqual(json.loads(owner.report.read_text())['stage'], 'rendering')
                    owner.assertFalse(rendering_done.is_set())
                    chapter_started.set()
                return await super().chat_stream(messages, **kwargs)

        model = RetryModel()

        async def retry():
            await owner_seen.wait()
            self.assertEqual(model.calls, [])
            self.signal()
            await chapter_started.wait()
            await self.until(lambda: len(model.calls) == 3)
            rendering_done.set()
            self.finish_figures()

        with patch('chapter_pipeline.observe_owner', side_effect=observer, create=True), patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
            try:
                result, _ = await asyncio.wait_for(asyncio.gather(
                    generate(self.ws, native.CFG, native.CFG, model, execution_ref=self.execution_ref), retry()), 3)
            except (TypeError, GenerationError) as exc:
                self.fail('A freshly confirmed same active actor must survive a command failure: '+str(exc))
        self.assertEqual(result['figure_command_failures'][0], json.loads(failure_report))

    async def test_changed_owner_or_observer_error_preserves_original_failure_and_stops(self):
        self.prepare_figures()
        self.execution_ref = observed.REFERENCE
        self.signal('FAILED', 'figures_plan_generate')
        original = json.loads(self.report.read_text())
        for exc in (GenerationError('FIGURE_OWNER_TERMINAL', 'terminal'),
                    GenerationError('FIGURE_OWNER_UNKNOWN', 'unknown'),
                    GenerationError('FIGURE_OBSERVATION_INVALID', 'stale')):
            with patch('chapter_pipeline.observe_owner', side_effect=exc, create=True):
                try:
                    with self.assertRaises(GenerationError) as result:
                        await generate(self.ws, native.CFG, native.CFG, native.Model(), execution_ref=self.execution_ref)
                except TypeError as error:
                    self.fail('Generation must bind the assigned execution reference: '+str(error))
            self.assertEqual(result.exception.code, exc.code)
            status = json.loads((self.ws/'_status/writing.json').read_text())
            self.assertEqual(status['figure_command_failures'], [original])

    async def test_explicit_new_reference_keeps_old_diagnostic_and_waits_for_its_own_dispatch(self):
        self.prepare_figures()
        self.execution_ref = 'old-execution'
        self.signal('FAILED', 'figures_plan_generate')
        original = json.loads(self.report.read_text())
        new_owner_seen = asyncio.Event()
        loop = asyncio.get_running_loop()
        model = native.Model()

        def observer(workspace, execution_ref, **kwargs):
            self.assertEqual(execution_ref, observed.REFERENCE)
            loop.call_soon_threadsafe(new_owner_seen.set)
            return observed.response()

        async def retry():
            await new_owner_seen.wait()
            self.assertEqual(model.calls, [])
            self.execution_ref = observed.REFERENCE
            self.signal()
            await self.until(lambda: bool(model.calls))
            self.finish_figures()

        with patch('chapter_pipeline.observe_owner', side_effect=observer), patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
            result, _ = await asyncio.wait_for(asyncio.gather(
                generate(self.ws, native.CFG, native.CFG, model, execution_ref=observed.REFERENCE), retry()), 3)
        self.assertEqual(result['figure_command_failures'], [original])

    async def test_same_reference_cannot_follow_a_replacement_attempt(self):
        self.prepare_figures()
        self.execution_ref = observed.REFERENCE
        self.signal('FAILED', 'figures_plan_generate')
        replacement = observed.response()
        replacement['subtask']['attempt_id'] = 'replacement-attempt'
        with patch('chapter_pipeline.observe_owner', side_effect=[observed.response(), replacement]):
            with self.assertRaises(GenerationError) as result:
                await generate(self.ws, native.CFG, native.CFG, native.Model(), execution_ref=self.execution_ref)
        self.assertEqual(result.exception.code, 'FIGURE_EXECUTION_CHANGED')

    async def test_activation_context_is_frozen_before_producer_generation(self):
        self.prepare_chain()
        owner = self

        class ReactivatedModel(native.Model):
            async def chat_stream(self, messages, **kwargs):
                atomic_json(owner.ws/'.slr-binding.json', {'observation_context': {**observed.CONTEXT, 'lease_revision': 9}})
                return await super().chat_stream(messages, **kwargs)

        adopted = observed.response()
        adopted['context'] = {**observed.CONTEXT, 'lease_revision': 9}
        response = subprocess.CompletedProcess([], 0, json.dumps(adopted), '')
        with patch('observation.subprocess.run', return_value=response) as run:
            with self.assertRaises(GenerationError) as result:
                await generate(self.ws, native.CFG, native.CFG, ReactivatedModel(), execution_ref=observed.REFERENCE)
        self.assertEqual(result.exception.code, 'FIGURE_OBSERVATION_CONTEXT_CHANGED')
        run.assert_not_called()

    async def test_completed_receipt_wins_a_terminal_observation_race(self):
        self.prepare_figures()
        self.execution_ref = observed.REFERENCE
        self.signal(stage='validating')

        def completed_during_observation(*args, **kwargs):
            self.finish_figures()
            raise GenerationError('FIGURE_OWNER_TERMINAL', 'actor completed')

        with patch('chapter_pipeline.observe_owner', side_effect=completed_during_observation), patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
            try:
                result = await generate(self.ws, native.CFG, native.CFG, native.Model(), execution_ref=self.execution_ref)
            except GenerationError as exc:
                self.fail('Valid same-execution completion must win the observation race: '+str(exc))
        self.assertEqual(result['status'], 'SUCCESS')

    async def test_dispatch_is_revalidated_after_observation_before_chapters_start(self):
        self.prepare_figures()
        self.execution_ref = observed.REFERENCE
        self.signal()
        observed_once = asyncio.Event()
        chapter_started = asyncio.Event()
        owner = self
        loop = asyncio.get_running_loop()

        def observer(*args, **kwargs):
            if not observed_once.is_set():
                self.active_worker.return_value = False
                self.signal('FAILED', 'figures_plan_generate')
                loop.call_soon_threadsafe(observed_once.set)
            return observed.response()

        class RevalidatedModel(native.Model):
            async def chat_stream(self, messages, **kwargs):
                packet = json.loads(messages[1]['content'])
                if 'chapter_ids' in packet:
                    report = json.loads(owner.report.read_text())
                    owner.assertEqual(report['status'], 'RUNNING')
                    owner.assertEqual(report['render_nonce'], 'b'*32)
                    chapter_started.set()
                return await super().chat_stream(messages, **kwargs)

        async def retry():
            await observed_once.wait()
            await asyncio.sleep(.02)
            self.render_nonce = 'b'*32
            self.signal()
            self.active_worker.return_value = True
            await chapter_started.wait()
            await self.until(lambda: len(model.calls) == 3)
            self.finish_figures()

        model = RevalidatedModel()
        with patch('chapter_pipeline.observe_owner', side_effect=observer), patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
            try:
                await asyncio.wait_for(asyncio.gather(generate(self.ws, native.CFG, native.CFG, model, execution_ref=self.execution_ref), retry()), 3)
            except GenerationError as exc:
                self.fail('Dispatch must be revalidated after the Host RPC: '+str(exc))

    def finish_figures(self, legacy=False):
        run_script(self.ws, 'scripts/generation/figures/_fast/write_latex.py')
        if legacy:
            atomic_json(self.report, {'status': 'SUCCESS'})
        else:
            self.signal('SUCCESS', 'figures_plan_generate')

    def prepare_chain(self, mixed=False, terminal_producer=False):
        sample = self.outline['outline_tree'][1]
        chapters = [self.outline['outline_tree'][0]]
        for sid in ('1', '2', '3'):
            node = copy.deepcopy(sample)
            node.update(section_id=sid, title='Mechanisms '+sid)
            node['analysis_tasks'][0]['task_id'] = 'A'+sid
            node['depends_on'] = [str(int(sid)-1)] if sid != '1' else []
            chapters.append(node)
        for sid, role, dependency in (('4', 'synthesis', '3'), ('5', 'conclusion', '4')):
            node = copy.deepcopy(self.outline['outline_tree'][2])
            node.update(section_id=sid, title=role, role=role, depends_on=[dependency])
            chapters.append(node)
        self.outline['outline_tree'] = chapters
        self.prepare_figures(dependent=True, mixed=mixed)
        # prepare_figures places F2 on node index 2. Retain its contract while
        # moving ownership to the intended dependency-chain consumer.
        figure = chapters[2].pop('figures')[0]
        chapters[5 if terminal_producer else 3]['figures'] = [figure]
        # Regenerate only this isolated fixture's preparation after changing its outline.
        shutil.rmtree(self.ws/'05_generation')
        atomic_json(self.ws/'04_outline/outline.json', self.outline)
        prepare(self.ws)
        self.preparation = json.loads((self.ws/'05_generation/_internal/manuscript_contract.json').read_text())['preparation_id']
        return {'1', '2', '3', '4'} if terminal_producer else {'1', '2'}

    async def until(self, predicate):
        async def poll():
            while not predicate():
                await asyncio.sleep(.001)
        await asyncio.wait_for(poll(), 2)

    async def test_producer_closure_then_dispatch_overlaps_remaining_chapters(self):
        for mixed in (False, True):
            with self.subTest(mixed=mixed):
                self.setUp()
                producers = self.prepare_chain(mixed=mixed)
                dispatched = asyncio.Event()
                remaining_started = asyncio.Event()
                complete = asyncio.Event()
                owner = self

                class WaveModel(native.Model):
                    async def chat_stream(self, messages, **kwargs):
                        packet = json.loads(messages[1]['content'])
                        if 'sources' in packet:
                            owner.assertTrue(complete.is_set())
                        elif packet['chapter_ids'][0] not in producers:
                            owner.assertTrue(dispatched.is_set(), 'remaining chapter started before dispatch')
                            owner.assertFalse(complete.is_set())
                            remaining_started.set()
                        return await super().chat_stream(messages, **kwargs)

                model = WaveModel()

                async def worker():
                    await self.until(lambda: all((self.ws/f'05_generation/chapters/{sid}.tex').exists() for sid in producers))
                    self.assertEqual({p['chapter_ids'][0] for p in model.calls}, producers)
                    self.submit(['F1', 'F2'] if mixed else ['F2'])
                    dispatched.set()
                    self.signal()
                    await remaining_started.wait()
                    await asyncio.sleep(.02)
                    complete.set()
                    self.finish_figures()

                with patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
                    await asyncio.wait_for(asyncio.gather(generate(self.ws, native.CFG, native.CFG, model), worker()), 3)
                self.assertEqual(len(model.calls), 7)

    async def test_no_remaining_chapters_skips_dispatch_and_joins_figures(self):
        producers = self.prepare_chain()
        chapters = self.ws/'05_generation/chapters'
        chapters.mkdir()
        completed = set('012345')-producers
        for sid in completed:
            (chapters/f'{sid}.tex').write_text('Already completed chapter.')
        atomic_json(self.ws/'_status/writing.json', {'jobs': {sid: {'state': 'complete'} for sid in completed}})
        model = native.Model()

        async def worker():
            await self.until(lambda: all((chapters/f'{sid}.tex').exists() for sid in producers))
            await self.until(lambda: json.loads((self.ws/'_status/writing.json').read_text())['state'] == 'waiting_figures')
            self.submit(['F2'])
            self.finish_figures()

        with patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
            await asyncio.wait_for(asyncio.gather(generate(self.ws, native.CFG, native.CFG, model), worker()), 3)
        self.assertEqual({p['chapter_ids'][0] for p in model.calls if 'chapter_ids' in p}, producers)

    async def test_producer_failure_keeps_successful_siblings_without_starting_remainder(self):
        producers = self.prepare_chain()
        model = native.Model()
        model.fail = '1'
        with self.assertRaises(GenerationError):
            await generate(self.ws, native.CFG, native.CFG, model)
        self.assertEqual({p['chapter_ids'][0] for p in model.calls}, producers)
        self.assertTrue((self.ws/'05_generation/chapters/2.tex').is_file())

    async def test_cancelled_producer_wave_resumes_without_repeating_completed_chapters(self):
        producers = self.prepare_chain()
        model = native.Model()
        task = asyncio.create_task(generate(self.ws, native.CFG, native.CFG, model))
        await self.until(lambda: all((self.ws/f'05_generation/chapters/{sid}.tex').exists() for sid in producers))
        await asyncio.sleep(.02)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(json.loads((self.ws/'_status/writing.json').read_text())['state'], 'waiting_figure_dispatch')
        self.assertEqual({p['chapter_ids'][0] for p in model.calls}, producers)
        self.submit(['F2'])
        self.signal()

        async def worker():
            await self.until(lambda: len(model.calls) > len(producers))
            self.finish_figures()

        with patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
            await asyncio.wait_for(asyncio.gather(generate(self.ws, native.CFG, native.CFG, model), worker()), 3)
        chapter_ids = [p['chapter_ids'][0] for p in model.calls if 'chapter_ids' in p]
        self.assertEqual(len(chapter_ids), len(set(chapter_ids)))
        self.assertEqual(set(chapter_ids), set('012345'))

    async def test_producer_dispatch_timeout_preserves_producers_and_does_not_start_remainder(self):
        producers = self.prepare_chain()
        model = native.Model()
        with self.assertRaises(GenerationError) as failure:
            await generate(self.ws, native.CFG, {**native.CFG, 'figure_wait_timeout_sec': .02}, model)
        self.assertEqual(failure.exception.code, 'FIGURES_DISPATCH_TIMEOUT')
        self.assertEqual({p['chapter_ids'][0] for p in model.calls}, producers)

    async def test_failed_render_after_producer_handoff_preserves_chapters_without_refinement(self):
        producers = self.prepare_chain()
        model = native.Model()

        async def worker():
            await self.until(lambda: all((self.ws/f'05_generation/chapters/{sid}.tex').exists() for sid in producers))
            self.submit(['F2'])
            self.signal()
            await self.until(lambda: len(model.calls) == 6)
            self.signal('FAILED', 'figures_plan_generate')

        with self.assertRaises(GenerationError) as failure:
            await asyncio.wait_for(asyncio.gather(generate(self.ws, native.CFG, native.CFG, model), worker()), 3)
        self.assertEqual(failure.exception.code, 'FIGURES_FAILED')
        self.assertEqual(len(model.calls), 6)
        self.assertTrue(all((self.ws/f'05_generation/chapters/{sid}.tex').is_file() for sid in '012345'))
        self.assertFalse((self.ws/'05_generation/full_draft_v1.tex').exists())

    async def test_terminal_producer_preserves_full_body_before_synthesis_without_refinement(self):
        producers = self.prepare_chain(terminal_producer=True)
        dispatched = asyncio.Event()
        owner = self

        class FinalModel(native.Model):
            async def chat_stream(self, messages, **kwargs):
                packet = json.loads(messages[1]['content'])
                sid = packet['chapter_ids'][0]
                if sid not in producers:
                    owner.assertTrue(dispatched.is_set())
                if packet['section_role'] in ('abstract', 'synthesis', 'conclusion'):
                    owner.assertEqual({part['section_id'] for part in packet['completed_dependency_sections']}, {'1', '2', '3'})
                    owner.assertTrue(all(part['content'] for part in packet['completed_dependency_sections']))
                return await super().chat_stream(messages, **kwargs)

        model = FinalModel()

        async def worker():
            await self.until(lambda: (self.ws/'05_generation/chapters/4.tex').exists())
            self.submit(['F2'])
            dispatched.set()
            self.signal()
            await self.until(lambda: any(p['chapter_ids'][0] not in producers for p in model.calls))
            self.finish_figures()

        with patch('chapter_pipeline.policy', return_value={'refine': False}):
            await asyncio.wait_for(asyncio.gather(generate(self.ws, native.CFG, native.CFG, model), worker()), 3)
        self.assertEqual(len(model.calls), 6)

    async def test_chapters_wait_for_dispatch_overlap_render_and_refine_joins(self):
        self.prepare_figures()
        chapter_started = asyncio.Event()
        dispatched = asyncio.Event()
        complete = asyncio.Event()
        owner = self

        class ObservedModel(native.Model):
            async def chat_stream(self, messages, **kwargs):
                packet = json.loads(messages[1]['content'])
                if 'sources' in packet:
                    owner.assertTrue(complete.is_set(), 'refinement must join finished figures')
                else:
                    owner.assertTrue(dispatched.is_set(), 'chapter started before rendering dispatch')
                    owner.assertFalse(complete.is_set(), 'chapter must overlap rendering')
                    chapter_started.set()
                return await super().chat_stream(messages, **kwargs)

        model = ObservedModel()

        async def worker():
            while not (self.ws / '_status/writing.json').exists():
                await asyncio.sleep(.001)
            self.assertEqual(json.loads((self.ws / '_status/writing.json').read_text())['state'],
                             'waiting_figure_dispatch')
            self.assertEqual(model.calls, [])
            self.signal(stage='validating')
            await asyncio.sleep(.02)
            self.assertEqual(model.calls, [], 'validation is not rendering dispatch')
            dispatched.set()
            self.signal()
            await chapter_started.wait()
            await asyncio.sleep(.03)
            self.assertFalse((self.ws / '05_generation/full_draft_v1.tex').exists())
            complete.set()
            self.finish_figures()

        with patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
            await asyncio.wait_for(asyncio.gather(generate(self.ws, native.CFG, native.CFG, model), worker()), 3)
        self.assertIn('Completed caption.', model.calls[-1]['sources']['main'])

    async def test_stale_or_unbound_dispatch_times_out_without_chapter_calls(self):
        self.prepare_figures()
        for report in ({'status': 'RUNNING', 'stage': 'rendering'},
                       {'status': 'RUNNING', 'stage': 'rendering', 'preparation_id': 'old'},
                       {'status': 'SUCCESS', 'preparation_id': 'old'},
                       {'status': 'SUCCESS'}):
            with self.subTest(report=report):
                atomic_json(self.report, report)
                model = native.Model()
                with self.assertRaises(GenerationError) as failure:
                    await generate(self.ws, native.CFG, {**native.CFG, 'figure_wait_timeout_sec': .02}, model)
                self.assertEqual(failure.exception.code, 'FIGURES_DISPATCH_TIMEOUT')
                self.assertEqual(model.calls, [])
                self.assertEqual(json.loads((self.ws / '_status/writing.json').read_text())['state'],
                                 'waiting_figure_dispatch')

    async def test_same_preparation_dead_or_unknown_worker_cannot_dispatch(self):
        self.prepare_figures()
        self.signal()
        for active in (False, None):
            with self.subTest(active=active):
                self.active_worker.return_value = active
                model = native.Model()
                with self.assertRaises(GenerationError) as failure:
                    await generate(self.ws, native.CFG, {**native.CFG, 'figure_wait_timeout_sec': .02}, model)
                self.assertEqual(failure.exception.code, 'FIGURES_DISPATCH_TIMEOUT')
                self.assertEqual(model.calls, [])

    async def test_current_dispatch_failure_is_explicit_without_chapter_calls(self):
        self.prepare_figures()
        self.signal('FAILED', 'figures_plan_generate')
        model = native.Model()
        with self.assertRaises(GenerationError) as failure:
            await generate(self.ws, native.CFG, native.CFG, model)
        self.assertEqual(failure.exception.code, 'FIGURES_FAILED')
        self.assertEqual(model.calls, [])

    async def test_cancellation_preserves_dispatch_wait_and_prepared_inputs(self):
        self.prepare_figures()
        source = self.ws / '05_generation/_internal/figures_worklist.json'
        before = source.read_bytes()
        model = native.Model()
        task = asyncio.create_task(generate(self.ws, native.CFG, native.CFG, model))
        await asyncio.sleep(.02)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        state = json.loads((self.ws / '_status/writing.json').read_text())
        self.assertEqual(state['state'], 'waiting_figure_dispatch')
        self.assertEqual(state['error']['code'], 'CANCELLED')
        self.assertEqual(model.calls, [])
        self.assertEqual(source.read_bytes(), before)

    async def test_legacy_completed_figures_and_chapters_resume_without_rerun(self):
        self.prepare_figures()
        self.finish_figures(legacy=True)
        chapter = self.ws / '05_generation/chapters/1.tex'
        chapter.parent.mkdir(parents=True, exist_ok=True)
        chapter.write_text(r'Mechanisms vary. \citep{Keyp1}.')
        atomic_json(self.ws / '_status/writing.json', {'jobs': {'1': {'state': 'complete'}}})
        model = native.Model()
        with patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
            await generate(self.ws, native.CFG, native.CFG, model)
        self.assertEqual(len(model.calls), 3)
        self.assertNotIn(['1'], [packet.get('chapter_ids') for packet in model.calls])

    async def test_dependent_and_mixed_figures_do_not_block_producer_chapters(self):
        for mixed in (False, True):
            with self.subTest(mixed=mixed):
                self.setUp()
                self.prepare_figures(dependent=True, mixed=mixed)
                model = native.Model()

                async def worker():
                    while not (self.ws / '05_generation/chapters/1.tex').exists():
                        await asyncio.sleep(.001)
                    self.submit(['F1', 'F2'] if mixed else ['F2'])
                    self.signal()
                    self.finish_figures()

                with patch('chapter_pipeline.precompile', return_value={'status': 'SUCCESS'}):
                    await asyncio.wait_for(asyncio.gather(generate(self.ws, native.CFG, native.CFG, model), worker()), 3)
                self.assertEqual(len(model.calls), 4)

    def test_cli_announces_dispatch_only_after_validation_and_renderer_launch(self):
        self.prepare_figures()
        args = SimpleNamespace(action='plan-generate', workspace=str(self.ws), concurrency=1)
        states = []

        def validate(*args, **kwargs):
            report = json.loads(self.report.read_text())
            self.assertEqual(report.get('preparation_id'), self.preparation)
            self.assertEqual(report['stage'], 'validating')
            return 0

        def render(command, *args, **kwargs):
            if command[1].endswith('generate_images.py'):
                states.append(json.loads(self.report.read_text())['stage'])
                child_state(CHILD_RUNNING, 123)
                report = json.loads(self.report.read_text())
                self.assertEqual(report['preparation_id'], self.preparation)
                self.assertEqual(report['stage'], 'validating', 'parent launch alone cannot acknowledge the renderer')
                with rendering.execution(self.ws, self.preparation, None, report['render_nonce']):
                    self.assertEqual(json.loads(self.report.read_text())['stage'], 'rendering')
            return 0, ''

        with patch('slr.subprocess.call', side_effect=validate), patch('slr.run_stream', side_effect=render):
            self.assertEqual(slr.cmd_figures(args), 0)
        self.assertEqual(states, ['validating'])
        self.assertEqual(json.loads(self.report.read_text())['preparation_id'], self.preparation)

    @unittest.skipIf(os.name == 'nt', 'POSIX SIGTERM; Windows process ownership has separate contracts')
    def test_cli_sigterm_stops_its_owned_renderer_and_records_cancellation(self):
        self.prepare_figures()
        child_script = self.ws / 'renderer.py'
        child_script.write_text('''import argparse,time,os
from pathlib import Path
from rendering import execution
p=argparse.ArgumentParser()
p.add_argument('--concurrency');p.add_argument('--preparation-id');p.add_argument('--execution-ref');p.add_argument('--render-nonce')
a=p.parse_args()
with execution(Path(os.environ['SLR_WORKSPACE']),a.preparation_id,a.execution_ref,a.render_nonce):
    time.sleep(2)
''')
        driver = self.ws / 'driver.py'
        driver.write_text('''import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import slr
from platform_io import run_stream
workspace = Path(sys.argv[1])
def render(command, cwd, log, env, timeout):
    return run_stream([sys.executable, str(workspace / 'renderer.py'), *command[2:]], cwd, log, env, timeout)
with patch('slr.subprocess.call', return_value=0), patch('slr.run_stream', side_effect=render):
    slr.cmd_figures(SimpleNamespace(action='plan-generate', workspace=str(workspace), concurrency=1))
''')
        env = {**os.environ, 'PYTHONPATH': os.pathsep.join((str(native.ROOT/'lib'), str(native.ROOT/'scripts')))}
        process = subprocess.Popen([sys.executable, str(driver), str(self.ws)], env=env,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **process_options())
        renderer_pid = None
        try:
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                report = json.loads(self.report.read_text()) if self.report.exists() else {}
                if report.get('child_pid'):
                    renderer_pid = report['child_pid']
                    break
                time.sleep(.01)
            self.assertIsNotNone(renderer_pid, 'owned renderer never launched')
            self.assertTrue(child_active(renderer_pid))
            process.terminate()
            process.wait(timeout=5)
            self.assertEqual(json.loads(self.report.read_text())['status'], 'CANCELLED')
            self.assertFalse(child_active(renderer_pid))
        finally:
            stop_owned_process(process, None)

    def test_cli_records_launch_failure_or_cancellation_for_current_preparation(self):
        self.prepare_figures()
        args = SimpleNamespace(action='plan-generate', workspace=str(self.ws), concurrency=1)
        for failure, status in ((OSError('launch failed'), 'FAILED'), (KeyboardInterrupt(), 'CANCELLED')):
            with self.subTest(status=status):
                with patch('slr.subprocess.call', return_value=0), patch('slr.run_stream', side_effect=failure):
                    with self.assertRaises(type(failure)):
                        slr.cmd_figures(args)
                report = json.loads(self.report.read_text())
                self.assertEqual(report['status'], status)
                self.assertEqual(report['preparation_id'], self.preparation)


if __name__ == '__main__':
    unittest.main()

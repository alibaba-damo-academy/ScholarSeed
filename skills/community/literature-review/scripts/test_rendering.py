"""A real renderer-held lease, independent of foreign-process signal permission."""
import json
import os
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

import test_native_pipeline as native
from task_contract import atomic_json
from generation_errors import GenerationError
from platform_io import process_options, stop_owned_process
try:
    import rendering
except ImportError:
    rendering = None

PREPARATION = 'prepared'
REFERENCE = 'figures-a'
NONCE = 'a'*32


class RenderingTest(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(rendering, 'the actual renderer must own its dispatch lease')
        fixture = native.NativeTest()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.ws = fixture.ws
        self.report = {'status': 'RUNNING', 'stage': 'validating', 'preparation_id': PREPARATION,
                       'execution_ref': REFERENCE, 'render_nonce': NONCE}
        atomic_json(self.ws/'05_generation/_status/figures_plan_generate.json', self.report)

    def test_real_renderer_help_imports_in_clean_independent_process_and_other_cwd(self):
        script = native.ROOT/'scripts/generation/figures/_fast/generate_images.py'
        env = {key:value for key,value in os.environ.items()
               if key not in ('PYTHONPATH','PYTHONHOME','SLR_WORKSPACE','SLR_HOME')}
        unrelated = self.ws/'unrelated'
        unrelated.mkdir()
        for cwd in (self.ws, unrelated):
            with self.subTest(cwd=cwd):
                result = subprocess.run([sys.executable, '-I', str(script), '--help'], cwd=cwd,
                                        env=env, capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn('--render-nonce', result.stdout)

    def test_new_library_modules_import_without_the_scripts_compatibility_shims(self):
        env = {key:value for key,value in os.environ.items() if key not in ('PYTHONPATH','PYTHONHOME')}
        program = 'import sys;sys.path.insert(0,sys.argv[1]);import rendering,observation'
        result = subprocess.run([sys.executable, '-I', '-c', program, str(native.ROOT/'lib')],
                                cwd=self.ws, env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_actual_child_holds_lease_until_its_execution_ends(self):
        program = ('import sys,time;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from rendering import execution;'
                   '\nwith execution(Path(sys.argv[2]),sys.argv[3],sys.argv[4],sys.argv[5]):'
                   '\n print("held",flush=True);sys.stdin.readline()\n')
        env = {key:value for key,value in os.environ.items() if key not in ('PYTHONPATH','PYTHONHOME')}
        process = subprocess.Popen([sys.executable, '-I', '-u', '-c', program, str(native.ROOT/'lib'), str(self.ws), PREPARATION, REFERENCE, NONCE],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   text=True, env=env, cwd=self.ws, **process_options())
        try:
            self.assertEqual(process.stdout.readline().strip(), 'held')
            report = json.loads((self.ws/'05_generation/_status/figures_plan_generate.json').read_text())
            self.assertEqual(report['stage'], 'rendering')
            self.assertTrue(rendering.active(self.ws, report))
            process.stdin.write('\n'); process.stdin.flush(); process.wait(timeout=5)
            self.assertFalse(rendering.active(self.ws, report), 'an existing released lock is not liveness')
        finally:
            stop_owned_process(process, None)
            for stream in (process.stdin, process.stdout, process.stderr):
                stream.close()

    def test_nonce_binding_and_unknown_permissions_never_acknowledge_rendering(self):
        with rendering.execution(self.ws, PREPARATION, REFERENCE, NONCE):
            report = {**self.report, 'stage': 'rendering'}
            self.assertTrue(rendering.active(self.ws, report))
            self.assertFalse(rendering.active(self.ws, {**report, 'render_nonce': 'b'*32}))
            for bad in ('../escape', '', None):
                with self.assertRaises(GenerationError):
                    rendering.active(self.ws, {**report, 'render_nonce': bad})
            with patch('rendering.FileLock', side_effect=PermissionError('probe denied')), self.assertRaises(GenerationError):
                rendering.active(self.ws, report)

    @unittest.skipIf(os.name == 'nt', 'chmod denial semantics require the macOS/POSIX host')
    def test_real_readonly_lock_is_not_misreported_as_held(self):
        with rendering.execution(self.ws, PREPARATION, REFERENCE, NONCE):
            report = {**self.report, 'stage': 'rendering'}
            lock, _ = rendering.paths(self.ws, NONCE)
            lock.chmod(0o400)
            try:
                with self.assertRaises(PermissionError):
                    with lock.open('r+'):
                        pass
                with self.assertRaises(GenerationError) as error:
                    rendering.active(self.ws, report)
                self.assertEqual(error.exception.code, 'FIGURE_LEASE_UNAVAILABLE')
            finally:
                lock.chmod(0o600)

    def test_library_with_ambiguous_permission_timeouts_is_rejected(self):
        with rendering.execution(self.ws, PREPARATION, REFERENCE, NONCE):
            with patch('rendering.version', return_value='3.16.1', create=True), self.assertRaises(GenerationError):
                rendering.active(self.ws, {**self.report, 'stage': 'rendering'})


if __name__ == '__main__':
    unittest.main()

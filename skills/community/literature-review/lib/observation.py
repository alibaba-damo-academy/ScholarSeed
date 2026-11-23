"""Consume the Host's dedicated read-only subtask capability through its public CLI."""
import json
from pathlib import Path
import subprocess
import sys

from generation_diagnostics import GenerationError
from task_contract import atomic_json

KEY = 'literature-review.figures'
BINDING = '.slr-binding.json'
CONTEXT = 'observation_context'
OBSERVE_TIMEOUT_SECONDS = 30
OBSERVATION_FIELDS = ('confirmed', 'active', 'terminal', 'generation', 'revision', 'watermark', 'safe_reason')


def context(value):
    if (not isinstance(value, dict) or set(value) != {'turn_id', 'generation', 'lease_revision', 'scope'}
            or any(not isinstance(value.get(key), str) or not value[key] for key in ('turn_id', 'scope'))
            or any(type(value.get(key)) is not int or value[key] < 1 for key in ('generation', 'lease_revision'))):
        raise GenerationError('FIGURE_OBSERVATION_CONTEXT', 'A current public task observation context is required; activate the task through its Host.')
    return dict(value)


def capture(workspace, activation):
    if CONTEXT not in activation:
        return
    current = context(activation[CONTEXT])
    path = Path(workspace)/BINDING
    binding = json.loads(path.read_text(encoding='utf-8'))
    atomic_json(path, {**binding, CONTEXT: current})


def load_context(workspace):
    path = Path(workspace)/BINDING
    binding = json.loads(path.read_text(encoding='utf-8')) if path.is_file() else {}
    return context(binding.get(CONTEXT))


def observe(workspace, execution_ref, timeout=OBSERVE_TIMEOUT_SECONDS, expected_context=None):
    current = load_context(workspace)
    expected = context(expected_context) if expected_context is not None else current
    if current != expected:
        raise GenerationError('FIGURE_OBSERVATION_CONTEXT_CHANGED', 'Task activation changed during generation; preserve completed work and explicitly resume under the new activation.')
    request = {'context': expected, 'key': KEY, 'execution_ref': execution_ref}
    command = [sys.executable, '-X', 'utf8', '-m', 'service.cli.bridge', 'task', 'observe',
               '--json', json.dumps(request, ensure_ascii=False)]
    try:
        result = subprocess.run(command, capture_output=True, text=True, encoding='utf-8',
                                timeout=timeout, cwd=str(workspace))
        response = json.loads(result.stdout)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise GenerationError('FIGURE_OBSERVATION_UNAVAILABLE', 'The Host task observer is unavailable; preserve the original figure diagnostic.') from exc
    if result.returncode or not isinstance(response, dict) or response.get('ok') is not True:
        error = response.get('error') if isinstance(response, dict) else None
        raise GenerationError('FIGURE_OBSERVATION_UNAVAILABLE',
                              'The Host rejected task observation; restore its dedicated capability without copying credentials.',
                              observer_error=error if isinstance(error, str) else 'invalid_observation_response',
                              observer_returncode=result.returncode)
    subtask = response.get('subtask')
    stamp = response.get('observation')
    if load_context(workspace) != expected:
        raise GenerationError('FIGURE_OBSERVATION_CONTEXT_CHANGED', 'Task activation changed during observation; preserve completed work and explicitly resume.')
    if (context(response.get('context')) != expected or not isinstance(subtask, dict)
            or subtask.get('key') != KEY or subtask.get('execution_ref') != execution_ref
            or not isinstance(subtask.get('attempt_id'), str) or not subtask['attempt_id']
            or not isinstance(subtask.get('recorded_status'), str)
            or not isinstance(stamp, dict)
            or any(type(stamp.get(key)) is not bool for key in ('confirmed', 'active', 'terminal'))
            or not isinstance(stamp.get('generation'), str) or not stamp['generation']
            or any(type(stamp.get(key)) is not int or stamp[key] < 0 for key in ('revision', 'watermark'))
            or not isinstance(stamp.get('safe_reason'), str)):
        raise GenerationError('FIGURE_OBSERVATION_INVALID', 'Host observation does not match the current context and assigned figure execution.')
    if stamp['terminal'] or not stamp['confirmed'] or not stamp['active']:
        raise GenerationError('FIGURE_OWNER_TERMINAL' if stamp['terminal'] else 'FIGURE_OWNER_UNKNOWN',
                              'The assigned figure actor is terminal or not freshly confirmed active; preserve completed work.',
                              observation={key: stamp[key] for key in OBSERVATION_FIELDS},
                              execution_ref=execution_ref, attempt_id=subtask['attempt_id'])
    return response

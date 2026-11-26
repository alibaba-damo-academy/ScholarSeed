"""A preparation-bound lease held by the actual rendering process through cleanup."""
from contextlib import contextmanager
from importlib.metadata import version, PackageNotFoundError
import json
import os
from pathlib import Path
import re

from filelock import FileLock, Timeout
from packaging.requirements import Requirement
from packaging.version import InvalidVersion
from generation_diagnostics import GenerationError
from platform_io import file_lock
from task_contract import atomic_json

FIGURE_RENDERING = 'rendering'
FIGURE_VALIDATING = 'validating'
FIGURE_STAGE = 'figures_plan_generate'
FIGURE_REPORT = '05_generation/_status/figures_plan_generate.json'
FIGURE_WAIT_TIMEOUT_KEY = 'figure_wait_timeout_sec'
FIGURE_WAIT_TIMEOUT_SECONDS = 1800
POLL_SECONDS = 0.5
WAITING_FIGURE_DISPATCH = 'waiting_figure_dispatch'

DIRECTORY = '05_generation/_internal/rendering'
NONCE_PATTERN = r'[0-9a-f]{32}'
IDENTITY_FIELDS = ('preparation_id', 'execution_ref', 'render_nonce')
FILELOCK_REQUIREMENT = Requirement('filelock>=3.32.5')


def require_library():
    # Earlier FileLock implementations can conflate an inaccessible file with
    # contention. The bundled audited version propagates non-contention errors.
    try:
        supported = FILELOCK_REQUIREMENT.specifier.contains(version('filelock'), prereleases=False)
    except (PackageNotFoundError, InvalidVersion):
        supported = False
    if not supported:
        raise GenerationError('FIGURE_LEASE_UNAVAILABLE', f'Rendering leases require {FILELOCK_REQUIREMENT}; restore the declared dependency before retrying.')


def paths(workspace, nonce):
    if not isinstance(nonce, str) or not re.fullmatch(NONCE_PATTERN, nonce):
        raise GenerationError('FIGURE_LEASE_INVALID', 'Rendering requires the current validated render nonce.')
    base = Path(workspace)/DIRECTORY/nonce
    return base.with_suffix('.lock'), base.with_suffix('.json')


@contextmanager
def execution(workspace, preparation_id, execution_ref, nonce):
    require_library()
    identity = dict(zip(IDENTITY_FIELDS, (preparation_id, execution_ref, nonce)))
    report_path = Path(workspace)/FIGURE_REPORT
    current = json.loads(report_path.read_text(encoding='utf-8'))
    if any(current.get(key) != value for key, value in identity.items()):
        raise GenerationError('FIGURE_LEASE_INVALID', 'Renderer identity differs from its validated dispatch; preserve the current task.')
    lock, metadata = paths(workspace, nonce)
    with file_lock(lock):
        atomic_json(metadata, identity)
        atomic_json(report_path, {**current, **identity, 'status': 'RUNNING',
                                  'stage': FIGURE_RENDERING, 'child_pid': os.getpid()})
        yield


def active(workspace, report):
    require_library()
    lock, metadata = paths(workspace, report.get('render_nonce'))
    try:
        if not lock.is_file() or not metadata.is_file():
            return False
        identity = json.loads(metadata.read_text(encoding='utf-8'))
        if any(identity.get(key) != report.get(key) for key in IDENTITY_FIELDS):
            raise GenerationError('FIGURE_LEASE_INVALID', 'Rendering lease belongs to a different preparation or execution.')
        probe = FileLock(lock, timeout=0)
        try:
            probe.acquire()
        except Timeout:
            return True
        else:
            probe.release()
            return False
    except (OSError, ValueError) as exc:
        raise GenerationError('FIGURE_LEASE_UNAVAILABLE', 'Cannot verify the actual renderer lease; no dispatch is acknowledged.') from exc

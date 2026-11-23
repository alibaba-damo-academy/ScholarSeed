"""Exchange current review inputs and completed cards with the product checkpoint."""
import hashlib
from pathlib import Path

from paper_materials import card_problem, quality_problem, material_state
from reading import import_assets, load, validation_context
from task_contract import atomic_json
from service.literature.domain.material import DOCUMENT_MAX_BYTES, MATERIAL_REQUEST, material_result, material_source, review_source_digest
from service.platform.storage import publish_exact_bytes


def stage_pdf(workspace, info, revision):
    destination = material_source(revision)
    with Path(info['source_file']).open('rb') as stream:
        payload = stream.read(DOCUMENT_MAX_BYTES + 1)
    if len(payload) > DOCUMENT_MAX_BYTES or hashlib.sha256(payload).hexdigest() != revision:
        raise ValueError('review_material_source_changed')
    publish_exact_bytes(workspace, Path(destination).parts, payload, mode=0o600)


def prepare_cards(workspace):
    workspace = Path(workspace)
    selected = load(workspace / '02_retrieval/selected_paper.json', {})
    import_assets(workspace)
    information = load(workspace / '02_retrieval/paper_info.json', {})
    output = workspace / '03_process/paper_cards.json'
    cards = load(output, {})
    context = validation_context(workspace)
    pending = {}
    failures = {}
    changed = False
    for pid, paper in selected.items():
        info = information.get(pid) or {}
        if not card_problem(pid, paper, info, cards.get(pid), workspace, context):
            continue
        parsed = info.get('parse_report') or {}
        reading_input = parsed.get('reading_input')
        revision = (parsed.get('source_sha256') or reading_input['snapshot']['source_revision'].removeprefix('sha256:')) if reading_input else ''
        reply = load(workspace / material_result(pid), {})
        same_source = reply.get('pdf_sha256') == revision and reply.get('source_digest') == review_source_digest(pid, paper)
        if same_source and reply.get('failure'):
            failures[pid] = {'reason': reply['failure'], 'errors': reply.get('errors', [])}
            continue
        card = reply.get('card')
        result_info = {**info, **reply['source_info']} if reply.get('source_info') else info
        if (same_source
                and isinstance(card, dict) and card.get('paperId') == pid and not quality_problem(card)
                and not card_problem(pid, paper, result_info, card, workspace, context)):
            if result_info is not info:
                information[pid] = result_info
            cards[pid] = {**card, 'material_state': material_state(paper, result_info)}
            changed = True
            continue
        if reading_input:
            try:
                stage_pdf(workspace, info, revision)
            except (KeyError, OSError, ValueError):
                # Keep the paper pending without substituting its abstract for a changed PDF.
                pending[pid] = None
                continue
        pending[pid] = revision
    if changed:
        atomic_json(workspace / '02_retrieval/paper_info.json', information)
        atomic_json(output, cards)
    atomic_json(workspace / MATERIAL_REQUEST, pending)
    return pending, failures

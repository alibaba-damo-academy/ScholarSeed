#!/usr/bin/env python3
"""Journal external tool returns and import all parsed paper records, recoverably."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import state
import source_binding
from transport import atomic_json, redact, safe_batch_id


def scrub(value):
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, list):
        return [scrub(v) for v in value]
    if isinstance(value, dict):
        return {str(k): scrub(v) for k, v in value.items()}
    return value


def import_envelope(session_dir, envelope, expected_segment_id=None):
    snapshot = state._read_state_file(session_dir)
    if snapshot is None:
        raise ValueError('session is not initialized')
    if not isinstance(envelope, dict):
        raise ValueError('external response envelope must be an object')
    batch_id = safe_batch_id(envelope.get('batch_id'))
    source = envelope.get('source')
    if source not in ('native_web', 'user_supplied', 'fulltext'):
        raise ValueError('unsupported external source')
    if 'raw_response' not in envelope:
        raise ValueError('complete raw_response is required, including unparsed text')
    if not isinstance(envelope.get('papers', []), list):
        raise ValueError('papers must contain every parsed paper record')
    parse_status = envelope.get('parse_status', 'partial')
    if parse_status not in ('complete', 'partial', 'unparsed'):
        raise ValueError('parse_status must be complete, partial or unparsed')
    saved = scrub(envelope)
    raw_path = Path(session_dir).resolve() / 'raw-external' / (batch_id + '.json')
    if raw_path.exists():
        previous = json.loads(raw_path.read_text(encoding='utf-8'))
        if previous != saved:
            raise ValueError('batch_id already has a different raw response; use a new ID')
    else:
        atomic_json(raw_path, saved)
    # Retain the raw return even when its research segment has closed.
    segment_id = expected_segment_id if expected_segment_id is not None else envelope.get('segment_id', 1)
    state.ensure_active(state._read_state_file(session_dir), segment_id=segment_id)
    papers = saved.get('papers', [])
    if source == 'native_web':
        papers = []
        for index, proposed in enumerate(saved.get('papers', [])):
            if not isinstance(proposed, dict):
                papers.append(proposed)
                continue
            papers.append(state.native_record(proposed, saved['raw_response'], str(raw_path), batch_id, index))
    return state.commit_batch(
        session_dir, batch_id, papers,
        provenance={'source': source, 'request': saved.get('request', {})},
        raw_path=str(raw_path), request_key=saved.get('request_key'),
        outcome={'status': 'success' if parse_status == 'complete' else 'partial',
                 'parse_status': parse_status, 'parse_notes': saved.get('parse_notes', ''),
                 'parsed_records': len(saved.get('papers', []))},
        cursor=saved.get('next_cursor'), expected_segment_id=segment_id)


def recover(session_dir):
    snapshot = state.read_state(session_dir)
    state.ensure_active(snapshot)
    segment_id = snapshot['budget']['segment_id']
    results = []
    for path in sorted((Path(session_dir) / 'raw-external').glob('*.json')):
        try:
            results.append({'raw_path': str(path), **import_envelope(
                session_dir, json.loads(path.read_text(encoding='utf-8')), expected_segment_id=segment_id)})
        except (ValueError, OSError, TypeError) as exc:
            results.append({'raw_path': str(path), 'error': redact(str(exc))})
    return {'operations': results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--session', required=True)
    parser.add_argument('--segment-id', type=int, help='Captured research segment for this input; required after resume')
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--input', help='Envelope JSON file, or - for stdin')
    group.add_argument('--recover', action='store_true')
    args = parser.parse_args()
    try:
        if args.recover:
            result = recover(args.session)
        else:
            if args.input == '-':
                envelope = json.load(sys.stdin)
            else:
                envelope = json.loads(Path(args.input).read_text(encoding='utf-8'))
            result = import_envelope(args.session, envelope, expected_segment_id=args.segment_id)
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    except (ValueError, OSError, TypeError) as exc:
        print(json.dumps({'error': redact(str(exc))}, ensure_ascii=False), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

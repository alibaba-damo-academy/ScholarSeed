#!/usr/bin/env python3
"""Journal external tool returns and import all parsed paper records, recoverably."""
import argparse
import json
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import state
from transport import atomic_json, redact, redact_json, safe_batch_id

RAW_IMPORT_LOCK_TIMEOUT = 1.0


def _import_segment(envelope, expected_segment_id, recovering):
    default = 1 if recovering or expected_segment_id is None else expected_segment_id
    captured = envelope.get('segment_id', default)
    if type(captured) is not int or captured < 1:
        raise ValueError('external response segment_id must be a positive integer')
    if expected_segment_id is None:
        return captured, captured
    if type(expected_segment_id) is not int or expected_segment_id < 1:
        raise ValueError('expected segment_id must be a positive integer')
    if captured != expected_segment_id and not (recovering and captured < expected_segment_id):
        raise ValueError('external response segment_id does not match the requested segment')
    return captured, expected_segment_id


def import_envelope(session_dir, envelope, expected_segment_id=None, *, recovering=False):
    snapshot = state._read_state_file(session_dir)
    if snapshot is None:
        raise ValueError('session is not initialized')
    if not isinstance(envelope, dict):
        raise ValueError('external response envelope must be an object')
    captured_segment, segment_id = _import_segment(envelope, expected_segment_id, recovering)
    if captured_segment > snapshot['budget']['segment_id']:
        raise ValueError('external response belongs to a future segment')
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
    captured = {**envelope, 'segment_id': captured_segment}
    try:
        saved = redact_json(captured)
    except RecursionError:
        raise ValueError("external response JSON is nested too deeply") from None
    saved['segment_id'] = captured_segment
    directory = state.external_raw_directory(session_dir)
    raw_path = Path(directory) / (batch_id + '.json')
    if not state.owns_external_raw_path(directory, str(raw_path)):
        raise ValueError('external raw envelope must stay in the current run')
    with state.file_lock(str(raw_path) + '.lock', deadline=time.time() + RAW_IMPORT_LOCK_TIMEOUT):
        try:
            previous = json.loads(raw_path.read_text(encoding='utf-8'))
        except FileNotFoundError:
            if recovering:
                raise
            atomic_json(raw_path, saved)
        else:
            if not isinstance(previous, dict):
                raise ValueError('batch_id already has a different raw response or captured segment; use a new ID')
            previous.setdefault('segment_id', 1)
            normalized_previous = saved if previous == saved else redact_json(previous)
            if previous != captured and previous != saved and (recovering or normalized_previous != saved):
                raise ValueError('batch_id already has a different raw response or captured segment; use a new ID')
            if normalized_previous != previous:
                current = state._read_state_file(session_dir)
                if current is None or batch_id not in current.get('batches', {}):
                    raise ValueError('uncommitted archived response needs redaction; submit the sanitized input with a new batch ID')
            saved = previous
    # Retain the raw return even when its research segment has closed.
    state.ensure_active(state._read_state_file(session_dir), segment_id=segment_id)
    papers = saved.get('papers', [])
    if source == 'native_web':
        papers = state.native_records(saved, str(raw_path))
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
    directory = Path(state.external_raw_directory(session_dir))
    if directory.resolve() != directory:
        raise ValueError('external raw directory must stay in the current run')
    for path in sorted(directory.glob('*.json')):
        try:
            if not state.owns_external_raw_path(str(directory), path):
                raise ValueError('external raw envelope must stay in the current run')
            envelope = json.loads(path.read_text(encoding='utf-8'))
            if not isinstance(envelope, dict) or envelope.get('batch_id') != path.stem:
                raise ValueError('archived response batch_id does not match its filename')
            results.append({'raw_path': str(path), **import_envelope(
                session_dir, envelope, expected_segment_id=segment_id,
                recovering=True)})
        except (ValueError, OSError, TypeError, RecursionError) as exc:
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
    except (ValueError, OSError, TypeError, RecursionError) as exc:
        print(json.dumps({'error': redact(str(exc))}, ensure_ascii=False), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

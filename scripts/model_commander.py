"""Export model-commander self-iteration and benchmark replays and action timelines for site/model-commander/.

Usage: python scripts/model_commander.py

The page data comes only from each run's own batch.json / evolution-log.jsonl /
experiment-ledger.json / benchmark-results.json and each match's match.json /
timeline.json / commander-layer.jsonl / astra-trace.jsonl; nothing is re-simulated.
Original .rep files are copied as-is.
"""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PAGE = ROOT / 'site' / 'model-commander'
FPS = 1000 / 42  # Fastest game speed, 42 ms per frame

RSI_V2_MATCHES = Path(r'D:\xjzb\starcraft-commander-rsi-v2\matches')

RUNS = [
    {'id': 'a', 'kind': 'rounds2', 'command_mode': 'key', 'picks_per_round': 1,
     'paths': [
         Path(r'D:\xjzb\starcraft-commander-stage1-20261123\matches\rsi\20261124-145321-768219'),
         Path(r'D:\xjzb\starcraft-commander-stage1-20261123\matches\rsi\20261124-193345-717393'),
     ]},
    {'id': 'b', 'kind': 'ledger', 'command_mode': 'key', 'picks_per_round': 1,
     'path': RSI_V2_MATCHES / 'rsi' / '20261124-224218-659920'},
    {'id': 'c', 'kind': 'ledger', 'command_mode': 'tool_bus', 'picks_per_round': 2,
     'path': RSI_V2_MATCHES / 'rsi' / '20261130-125554-697263'},
    {'id': 'd', 'kind': 'ledger', 'command_mode': 'tool_bus', 'picks_per_round': 2,
     'path': RSI_V2_MATCHES / 'rsi' / '20261201-205054-759102'},
    {'id': 'e', 'kind': 'benchmarks', 'command_mode': 'tool_bus',
     'groups': [
         {'group': 'llm-on', 'path': RSI_V2_MATCHES / 'benchmarks' / '20261201-ablation-v4-llm-on'},
         {'group': 'llm-off', 'path': RSI_V2_MATCHES / 'benchmarks' / '20261201-ablation-v4-llm-off'},
         {'group': 'mcrave', 'path': RSI_V2_MATCHES / 'benchmarks' / '20261201-blind-v1-vs-v4-mcrave'},
     ]},
]


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def jsonl(path):
    return [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines() if line.strip()]


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def slug(text):
    return ''.join(c if c.isalnum() else '-' for c in text.lower()).strip('-')


def outcome(m):
    if m.get('state') == 'finished' and m.get('natural_outcome') in ('win', 'loss'):
        return m['natural_outcome'], 'natural'
    adj = m.get('adjudicated_outcome') or ''
    if adj == 'inconclusive' or m.get('state') == 'manual_stop':
        return 'draw', m.get('cutoff_reason') or m.get('state') or 'max_frames'
    if adj == 'cutoff_loss':
        return 'loss', m.get('cutoff_reason') or 'cutoff'
    return ('win' if m.get('winner') else 'loss'), 'natural'


def rank(p):
    score = p.get('l0_score')
    return (p['result'] == 'win', score if isinstance(score, (int, float)) else -1, p['end'] == 'natural', p.get('frame') or 0)


def pick_matches(played, count):
    if count <= 1:
        return [max(played, key=rank)]
    pool = [p for p in played if p.get('_state') != 'manual_stop'] or played

    def rank1(p):
        sc = p.get('l0_score')
        return (p['result'] == 'win', p['end'] == 'natural', sc if isinstance(sc, (int, float)) else -1, p.get('frame') or 0)

    first = max(pool, key=rank1)
    rem = [p for p in pool if p['match_number'] != first['match_number']]
    if not rem:
        return [first]

    def rank2(p):
        sc = p.get('l0_score')
        diff_opp = p['opponent'] != first['opponent']
        diff_res = p['result'] != first['result']
        long_enough = (p.get('frame') or 0) >= 12000
        return (diff_opp, diff_res, long_enough, sc if isinstance(sc, (int, float)) else -1, p.get('frame') or 0)

    second = max(rem, key=rank2)
    return [first, second]


def match_record(run_path, number, m, score_override=None):
    folder = run_path / f'match-{number}'
    replay = folder / m['replay']
    if not replay.is_file():
        raise FileNotFoundError(replay)
    result, end = outcome(m)
    me = next(p for p in m['players'] if p['id'] == m['self_player_id'])
    foe = next(p for p in m['players'] if p['id'] != m['self_player_id'])
    l0 = m.get('l0_score') if m.get('l0_score') is not None else score_override
    return {
        'match_number': number, 'opponent': m['opponent'], 'map': m['map'], 'version': m.get('policy_version'),
        'result': result, 'end': end, 'frame': m['frame'], 'seconds': round(m['frame'] / FPS),
        'l0_score': l0,
        'self_name': me['name'], 'opponent_name': foe['name'], 'race': me['race'], 'opponent_race': foe['race'],
        '_replay': replay, '_folder': folder, '_state': m.get('state'),
    }


def compact_args(args):
    if not isinstance(args, dict):
        return {}
    return {k: v for k, v in args.items() if v is not None and v != -1}


def extract_activity(folder, end_frame):
    """Extract chronological model/rule actions and compact battle_state / marshal_state transitions."""
    events = []
    tl_path = folder / 'timeline.json'
    if tl_path.is_file():
        pending_tools = []
        for row in load(tl_path):
            status = row.get('status') or ''
            source = row.get('source') or 'llm'
            dec = row.get('decision') or {}
            receipt = row.get('receipt') or {}
            act_type = row.get('action_type') or dec.get('action_type')

            if status == 'cutoff' or source == 'engine':
                events.append({
                    'frame': int(row.get('frame') or end_frame),
                    'kind': 'cutoff',
                    'source': 'engine',
                    'reason': row.get('reason') or 'cutoff',
                })
                continue

            if status in ('invalid_or_failed_model_turn', 'expired'):
                events.append({
                    'frame': int(row.get('frame') or 0),
                    'kind': 'failed',
                    'source': source,
                    'status': status,
                    'trigger': row.get('trigger') or '',
                    'reason': (row.get('error') or status).strip(),
                })
                continue

            if status == 'tool_started':
                tool_name = str(dec.get('target') or row.get('target') or (source.split(':', 1)[1] if ':' in source else ''))
                pending_tools.append({
                    'tool': tool_name,
                    'issued_frame': int(row.get('frame') or 0),
                    'trigger': row.get('trigger') or '',
                    'args': compact_args(dec.get('args') or row.get('args') or {}),
                    'reason': (dec.get('reason') or row.get('reason') or '').strip(),
                })
                continue

            if status == 'order_ack':
                tool_name = str(row.get('order') or row.get('target') or (source.split(':', 1)[1] if ':' in source else ''))
                ack = row.get('order_ack') or {}
                frame = int(ack.get('frame') if ack.get('frame') is not None else (row.get('dispatch_frame') or row.get('frame') or 0))
                args = compact_args(row.get('args') or {})
                if source.startswith('tool:'):
                    issued = row.get('issued_frame')
                    matched = None
                    for idx, cand in enumerate(pending_tools):
                        if cand['tool'] == tool_name and (issued is None or cand['issued_frame'] == issued):
                            matched = pending_tools.pop(idx)
                            break
                    if matched is None:
                        for idx, cand in enumerate(pending_tools):
                            if cand['tool'] == tool_name:
                                matched = pending_tools.pop(idx)
                                break
                    events.append({
                        'frame': frame,
                        'kind': 'tool',
                        'source': 'llm',
                        'tool': tool_name,
                        'args': args or (matched['args'] if matched else {}),
                        'status': status,
                        'trigger': matched['trigger'] if matched else '',
                        'reason': (matched['reason'] if matched and matched['reason'] else (row.get('reason') or '')).strip(),
                    })
                else:
                    events.append({
                        'frame': frame,
                        'kind': 'tool',
                        'source': source,
                        'tool': tool_name,
                        'args': args,
                        'status': status,
                        'trigger': row.get('trigger') or '',
                        'reason': (row.get('reason') or '').strip(),
                    })
                continue

            if act_type == 'key':
                key = str(receipt.get('key') or row.get('key') or row.get('target') or dec.get('target') or '')
                frame = int(receipt.get('frame') if receipt.get('frame') is not None else (row.get('dispatch_frame') or row.get('frame') or 0))
                ev = {
                    'frame': frame,
                    'kind': 'key',
                    'source': source,
                    'key': key,
                    'action': receipt.get('action') or '',
                    'mode': receipt.get('mode') or '',
                    'status': receipt.get('status') or status,
                    'trigger': row.get('trigger') or '',
                    'reason': (row.get('reason') or dec.get('reason') or '').strip(),
                }
                if receipt.get('unit_count') is not None:
                    ev['units'] = int(receipt['unit_count'])
                elif isinstance(receipt.get('units'), list):
                    ev['units'] = len(receipt['units'])
                events.append(ev)
            else:
                events.append({
                    'frame': int(row.get('frame') or 0),
                    'kind': 'keep',
                    'source': source,
                    'status': status,
                    'trigger': row.get('trigger') or '',
                    'reason': (row.get('reason') or dec.get('reason') or '').strip(),
                })

        for leftover in pending_tools:
            events.append({
                'frame': leftover['issued_frame'],
                'kind': 'tool',
                'source': 'llm',
                'tool': leftover['tool'],
                'args': leftover['args'],
                'status': 'tool_started',
                'trigger': leftover['trigger'],
                'reason': leftover['reason'],
            })

    events.sort(key=lambda e: (e['frame'], 0 if e['kind'] in ('key', 'tool') else 1))

    # Extract compact active task timeline from commander-layer.jsonl (key mode)
    tasks = []
    layer_path = folder / 'bwapi-data' / 'write' / 'commander-layer.jsonl'
    if layer_path.is_file():
        last_sig = None
        last_frame = -9999
        with layer_path.open(encoding='utf-8') as stream:
            for line in stream:
                if '"battle_state"' in line:
                    r = json.loads(line)
                    if r.get('event') != 'battle_state':
                        continue
                    f = int(r['frame'])
                    units = len(r.get('units') or [])
                    arrived = r.get('arrived')
                    sig = (r.get('task_id'), r.get('action'), r.get('phase'), units)
                    if sig != last_sig or f - last_frame >= 240:
                        tasks.append([f, r.get('task_id'), r.get('action') or '', r.get('phase') or '', units, arrived])
                        last_sig = sig
                        last_frame = f
                elif '"command"' in line and '"-"' in line:
                    r = json.loads(line)
                    if r.get('event') == 'command' and str(r.get('key')) == '-':
                        f = int(r['frame'])
                        tasks.append([f, 0, 'baseline', '', 0, None])
                        last_sig = (0, 'baseline', '', 0)
                        last_frame = f

    # Extract compact marshal_state timeline from astra-trace.jsonl (tool_bus mode)
    marshal = []
    trace_path = folder / 'bwapi-data' / 'write' / 'astra-trace.jsonl'
    if trace_path.is_file():
        last_msig = None
        with trace_path.open(encoding='utf-8', errors='replace') as stream:
            for line in stream:
                if '"marshal_state"' not in line:
                    continue
                try:
                    r = json.loads(line)
                except Exception:
                    continue
                if r.get('event') != 'marshal_state':
                    continue
                f = int(r.get('frame') or 0)
                state_tuple = (
                    int(r.get('posture', 0)),
                    int(r.get('posture_until', -1)),
                    int(r.get('expand', 0)),
                    int(r.get('expand_target', 2)),
                    int(r.get('rush', 0)),
                    int(r.get('cloak_tech', 0)),
                    int(r.get('obs', 0)),
                    int(r.get('cannon', 0)),
                    int(r.get('reaver_tech', 0)),
                    int(r.get('legs', 0)),
                    int(r.get('weapons', 0)),
                    int(r.get('dragoons', -1)),
                    int(r.get('reavers', -1)),
                )
                if state_tuple != last_msig:
                    marshal.append([f, *state_tuple])
                    last_msig = state_tuple

    out = {'end_frame': end_frame, 'events': events, 'tasks': tasks}
    if marshal:
        out['marshal'] = marshal
    return out


def rounds_a(run):
    out = []
    round_num = 0
    for run_path in run['paths']:
        batch = load(run_path / 'batch.json')
        evo = {e['round']: e for e in jsonl(run_path / 'evolution-log.jsonl')}
        for _, e in sorted(evo.items()):
            round_num += 1
            played = [match_record(run_path, n, batch['matches'][n - 1]) for n in e['match_numbers']]
            tested = played[0]['version']
            if e.get('decision') == 'modify':
                decision, reason = 'revised', e['version']
            else:
                decision, reason = 'kept', e['version']
            out.append({'round': round_num, 'tested': tested, 'parent': e['parent'] if tested != e['parent'] else None,
                        'decision': decision, 'reason': reason, 'next_version': e['version'],
                        'changed_files': e.get('changed_files') or [], 'played': played})
    return out


def rounds_b(run):
    batch = load(run['path'] / 'batch.json')
    ledger = load(run['path'] / 'experiment-ledger.json')
    out = []
    for rd in ledger['rounds']:
        tested = rd['evaluated']
        version = ledger['versions'][tested]
        played = [match_record(run['path'], n, batch['matches'][n - 1]) for n in rd['match_numbers']]
        decision = rd.get('adjudication_decision')
        if not decision:
            decision = 'stopped' if rd.get('review_validation') == 'manual_stop' else 'baseline'
        tested_played = [p for p in played if p['version'] == tested] or played
        out.append({'round': rd['round'], 'tested': tested, 'parent': version.get('parent'),
                    'decision': decision,
                    'reason': rd.get('adjudication_reason'), 'next_version': rd.get('champion_after_round'),
                    'changed_files': version.get('changed_files') or [],
                    'cpp_changed_lines': version.get('cpp_changed_lines'),
                    'played': tested_played, 'all_played': played})
    return out


def benchmark_items(run):
    items = []
    opponents = []
    total_matches = 0
    for g in run['groups']:
        bdir = g['path']
        gslug = g['group']
        res = load(bdir / 'benchmark-results.json')
        meta = res.get('metadata', {})
        for opp in meta.get('opponents', []):
            if opp not in opponents:
                opponents.append(opp)
        score_by_num = {m['match_number']: m.get('score') for m in res.get('matches', [])}
        group_played = []
        for bm in res.get('matches', []):
            n = bm['match_number']
            mjson = load(bdir / f'match-{n}' / 'match.json')
            rec = match_record(bdir, n, mjson, score_override=score_by_num.get(n))
            group_played.append(rec)
        total_matches += len(group_played)
        group_summary = summary(group_played)
        for p in group_played:
            items.append({
                'group': gslug,
                'llm_disabled': bool(meta.get('disable_live_llm')),
                'tested': p['version'],
                'pick': p,
                'round_matches': group_summary,
            })
    return items, opponents, total_matches


def summary(played):
    return [{k: p[k] for k in ('match_number', 'opponent', 'version', 'result', 'end', 'l0_score', 'seconds')} for p in played]


def export_entry(reps, data_dir, keep_reps, keep_data, match_id, pick, base_fields):
    target = reps / f'{match_id}.rep'
    target.write_bytes(pick['_replay'].read_bytes())
    keep_reps.add(target.name)

    activity = extract_activity(pick['_folder'], pick['frame'])
    detail_path = data_dir / f'{match_id}.json'
    detail_path.write_text(json.dumps(activity, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    keep_data.add(detail_path.name)
    act_count = sum(1 for e in activity['events'] if e['kind'] in ('key', 'tool'))

    entry = dict(base_fields)
    entry.update({k: v for k, v in pick.items() if not k.startswith('_')})
    entry.update({'id': match_id, 'file': f'reps/{match_id}.rep', 'bytes': target.stat().st_size,
                  'sha256': sha256(target), 'actions': act_count})
    print(f"{match_id}: {act_count} actions, {len(activity['events'])} events, {len(activity['tasks'])} tasks, {len(activity.get('marshal', []))} marshal, {detail_path.stat().st_size // 1024} KB")
    return entry


def main():
    reps = PAGE / 'reps'
    data_dir = PAGE / 'data'
    reps.mkdir(parents=True, exist_ok=True)
    data_dir.mkdir(parents=True, exist_ok=True)
    runs, keep_reps, keep_data = [], set(), {'index.json'}
    for run in RUNS:
        if run['kind'] == 'benchmarks':
            bm_entries, opponents, total_matches = benchmark_items(run)
            items = []
            for bm in bm_entries:
                pick = bm['pick']
                match_id = f"{run['id']}-{bm['group']}-m{pick['match_number']}-{slug(bm['tested'])}-{slug(pick['opponent'])}-{pick['result']}"
                base_fields = {
                    'group': bm['group'],
                    'llm_disabled': bm['llm_disabled'],
                    'tested': bm['tested'],
                    'round_matches': bm['round_matches'],
                }
                items.append(export_entry(reps, data_dir, keep_reps, keep_data, match_id, pick, base_fields))
            runs.append({
                'id': run['id'],
                'kind': 'benchmarks',
                'command_mode': run['command_mode'],
                'groups': len(run['groups']),
                'total_matches': total_matches,
                'map': 'Destination',
                'opponents': opponents,
                'live_model': 'claude-opus-5-5',
                'review_model': None,
                'items': items,
            })
            continue

        meta_path = run['paths'][-1] if 'paths' in run else run['path']
        batch = load(meta_path / 'batch.json')
        rounds = rounds_a(run) if run['kind'] == 'rounds2' else rounds_b(run)
        picks_per_round = run.get('picks_per_round', 1)
        items = []
        for rd in rounds:
            chosen = pick_matches(rd['played'], picks_per_round)
            round_summary = summary(rd.get('all_played') or rd['played'])
            for pick in chosen:
                if picks_per_round > 1:
                    match_id = f"{run['id']}-r{rd['round']:02d}-m{pick['match_number']}-{slug(rd['tested'])}-{slug(pick['opponent'])}-{pick['result']}"
                else:
                    match_id = f"{run['id']}-r{rd['round']:02d}-{slug(rd['tested'])}-{slug(pick['opponent'])}-{pick['result']}"
                base_fields = {k: v for k, v in rd.items() if k not in ('played', 'all_played')}
                base_fields['round_matches'] = round_summary
                items.append(export_entry(reps, data_dir, keep_reps, keep_data, match_id, pick, base_fields))
        p = batch['parameters']
        total_matches = sum(len(rd.get('all_played') or rd['played']) for rd in rounds)
        run_obj = {
            'id': run['id'],
            'kind': run['kind'],
            'command_mode': run['command_mode'],
            'rounds': len(rounds),
            'total_matches': total_matches,
            'parallel': p['parallel'],
            'map': p['map'],
            'opponents': p.get('core_opponents') or p['opponent'].split(','),
            'live_model': p['live_model'],
            'review_model': p['review_model'],
            'items': items,
        }
        if run['id'] in ('a', 'b'):
            run_obj['matches_per_round'] = 4 if run['kind'] == 'ledger' else p['matches_per_round']
        runs.append(run_obj)

    for stale in reps.glob('*.rep'):
        if stale.name not in keep_reps:
            stale.unlink()
    for stale in data_dir.glob('*.json'):
        if stale.name not in keep_data:
            stale.unlink()
    (data_dir / 'index.json').write_text(json.dumps({'runs': runs}, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f"Done: {len(runs)} runs, {sum(len(r['items']) for r in runs)} total replays exported.")


if __name__ == '__main__':
    main()

"""Create a public, path-free catalog from the three-arm paired experiment."""
import csv
import json
from collections import Counter
from pathlib import Path
import sys

def require(ok, note):
    if not ok:
        raise ValueError(note)

def make(folder):
    with (folder / '逐局结果.csv').open(encoding='utf-8-sig') as handle:
        rows = list(csv.DictReader(handle))
    blocks = {}
    seen = set()
    for row in rows:
        key, arm = row['配对组'], row['代码']
        require(arm in ('A', 'J', 'V') and (key, arm) not in seen, 'Repeated condition')
        seen.add((key, arm))
        pairing = dict(id=key, round={'第一轮': 1, '第二轮': 2}[row['轮次']],
                       opponent=row['对手'].split('-')[0], map=row['地图'],
                       seed=int(row['种子']), replica=int(row['副本']), spawn=int(row['出生位']),
                       host=row['主客场']=='主', retry=row['组内有技术重试']=='是')
        b = blocks.setdefault(key, dict(pairing, games={}))
        require(all(b[k]==v for k,v in pairing.items()), 'Condition mismatch')
        b['games'][arm] = dict(win=row['胜负']=='win', end=int(row['帧数']), net=int(row['净交换']),
                               battles=int(row['交战数']), changes=int(row['实际改令']),
                               retry=row['本局有技术重试']=='是')
        require(row['胜负'] in ('win','loss'), 'Revisit scoring for draws')
    require(len(blocks)==120==len({b['seed'] for b in blocks.values()}), 'Expected 120 seeds')
    require(len(seen)==360, 'Incomplete catalog')
    require(Counter(b['opponent'] for b in blocks.values()).most_common()[-1][1]==12, 'Roster')
    for a,w,n in [('A',71,-12275), ('J',72,-13850), ('V',77,29775)]:
        matches = [v['games'][a] for v in blocks.values()]
        require(sum(r['win'] for r in matches)==w and sum(r['net'] for r in matches)==n, a)
    return list(blocks.values())

if __name__ == '__main__':
    target = Path(__file__).resolve().parents[2]/'site/field-micro/data/index.json'
    target.parent.mkdir(exist_ok=True,parents=True)
    info=make(Path(sys.argv[1]))
    target.write_text(json.dumps(info,separators=(',',':'))+'\n',encoding='utf-8')
    print(len(info),'blocks in',target.name)

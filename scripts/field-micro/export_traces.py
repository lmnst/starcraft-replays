"""Convert the 360 frozen trials into anonymous, one-game tactical traces.

Run with python -B export_traces.py [tb-031 tc-018 ...] [--jobs 4].
The default input is the adjacent local research checkout. No external I/O.

All times use the published BWAPI clock (timeline/contacts raw + 1).
All coordinates are absolute map pixels. All unit references use replay UIDs,
which can be recycled, so use the inclusive lifetime when resolving a UID.
Top-level side is the original slot. Unit and casualty sides are 0=us, 1=them.
units: [UID,side,BWAPI type,first,last,maxHP,maxSP,[frame,x,y,hp,sp,...]]
shots: [frame,attacker,target,x0,y0,x1,y1] (includes melee)
hits: [frame,attacker or -1,target,x,y,effective damage]
deaths: [frame,UID,x,y,cost,fight,side,type] (all categories)
orders: [frame,UID,command,target or -1,x or -1,y or -1,network 0/1/-1]
changes: [frame,UID,rule target,new target,shot or -1,hit or -1,damage]
fights: published engagement records, minus internal names. Only 'army'
engagements and qualifying combat-unit losses contribute to the headline.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import re
import struct
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LAB = ROOT.parent / "StarCraftAI"
BASE = LAB / "sessions" / "micro-n2937-20261230-v5"
INDEX = BASE / "ten30b" / "output" / "逐局结果.csv"
OUT = ROOT / "site" / "field-micro" / "data" / "games"
FIGHT_KEYS = ("fight start end category links x0 y0 x1 y1 units own48 enemy48 ratio "
              "own_reinforcement enemy_reinforcement own_loss enemy_loss net "
              "normalized network cpp unknown end_window").split()
TILES = {"HeartbreakRidge": [128, 96], "Benzene": [128, 112], "Destination": [96, 128]}
COMMAND_SOURCE = {"network": 1, "cpp": 0, "unknown": -1}


def unit_limits():
    src = (LAB / "dependencies/bwapi/source/BWAPILIB/UnitType.cpp").read_text(encoding="utf8")
    def values(name):
        body = src.split("defaultMax" + name + "[", 1)[1].split("{", 1)[1].split("}", 1)[0]
        return [int(n) for n in body.split(",") if n.strip()]
    return values("HP"), values("SP")


HP, SP = unit_limits()


def checked(data, msg):
    if not data:
        raise ValueError(msg)


def source_files(folder):
    checks = json.loads((folder / "replay-status.json").read_bytes())["artifacts"]
    def fetch(name):
        raw = (folder / name).read_bytes()
        checked(hashlib.sha256(raw).hexdigest() == checks[name], f"seal mismatch: {name}")
        return gzip.decompress(raw) if name.endswith(".gz") else raw
    return fetch


def changes_for(fetch):
    # Only bridge local BWAPI IDs when we have an exact replay observation
    # matching unit type and relative coordinates, as in the original audit.
    audit = {int(a["row"]): a for a in csv.DictReader(
        io.StringIO(fetch("target_audit.csv").decode("utf-8-sig"))) if a["changed"] == "1"}
    evidence = {}
    for line in io.BytesIO(fetch("evidence.jsonl.gz")):
        e = json.loads(line)
        if e["row"] in audit and e["raw"] == e["live"] - 1:
            evidence[e["row"]] = e
    views = fetch("views.raw")
    result = []
    for line in io.BytesIO(fetch("decisions.jsonl")):
        if b'"changed":1' not in line:
            continue
        d = json.loads(line)
        i = d["row"]
        a, e = audit[i], evidence[i]
        actor = int(a["replay_actor"])
        checked(a["actor_exact"] == a["all_matches"] == "True" and actor == e["actor"]
                and d["frame"] == e["live"] == int(a["frame"]), "unverified decision")
        ids = {}
        for j, live_id in enumerate(d["slots"], 1):
            v = struct.unpack_from("<12i", views, 816 * i + j * 48)
            matches = [u[0] for u in e["enemy"] if u[1] == v[1] and tuple(u[3:5]) == v[3:5]]
            checked(len(matches) == 1 and live_id == v[0], "ambiguous replay target")
            ids[live_id] = matches[0]
        checked(ids[d["chosen"]] == int(a["actual"]), "target mismatch")
        def event_frame(k):
            return int(a[k]) + 1 if a[k] and int(a[k]) >= 0 else -1
        result.append([d["frame"], actor, ids[d["rule"]], ids[d["chosen"]],
                       event_frame("shot"), event_frame("hit"), float(a["damage"])])
    return sorted(result)


class Tracks:
    def __init__(self, side, end):
        self.side, self.end = side, end
        self.active, self.units = {}, []

    def finish(self, uid, last):
        unit = self.active.pop(uid, None)
        if unit is None:
            return
        t, points = unit[2], unit[-1]
        # Positions for workers are event-only. Do not animate them mining
        # or interpolate unobserved movement through long gaps.
        if t in (7, 41, 64):
            last = min(last, points[-5] + 22)
        elif t < 106:
            last = min(last, points[-5] + 5)
        unit[4] = last
        if unit[3] <= last:
            self.units.append(unit)

    def sample(self, frame, v, kind):
        if not v:
            return
        uid, owner, t, x, y, hp, sp, complete, building, worker = v[:10]
        u = self.active.get(uid)
        # A projectile already in flight or the final sample of a tick may
        # reference a destroyed unit again. Keep the event, not a second life.
        if owner not in (0, 1) or (hp <= 0 and kind != 3):
            return
        if kind == 4 and (worker or (not building and not complete)):
            return
        # Omit an in-production military unit's initial state in the factory.
        # Keep combat participants and buildings, including both starting bases.
        if u and (u[1] != (owner ^ self.side) or u[2] != t or
                  (worker and frame - u[-1][-5] > 48)):
            self.finish(uid, frame - 1)
            u = None
        if u is None:
            u = [uid, owner ^ self.side, t, frame, self.end, HP[t], SP[t], []]
            self.active[uid] = u
        p = u[-1]
        xyhs = [x, y, max(0, (hp + 255) // 256), max(0, (sp + 255) // 256)]
        if p and p[-5] == frame:
            p[-4:] = xyhs
        elif len(p) >= 10 and p[-4:] == p[-9:-5] == xyhs:
            p[-5] = frame
        else:
            p.extend([frame, *xyhs])

    def result(self):
        for uid in list(self.active):
            self.finish(uid, self.end)
        result = sorted(self.units, key=lambda x: (x[3], x[0]))
        last = {}
        for uid, _, _, start, end, _, _, points in result:
            checked(last.get(uid, 0) < start == points[0] <= points[-5] <= end <= self.end,
                    f"invalid lifetime for {uid} at {start}")
            last[uid] = end
        return result


def convert(row):
    group, version = row["配对组"], row["代码"]
    key = f"{group}-{version}"
    checked(re.fullmatch(r"t[bc]-\d{3}-[AJV]", key) and
            re.fullmatch(f"pilot-{key}-[0-9]+", row["局号"]), "bad key")
    folder = BASE.parent / f"mx30-{group}" / "games" / row["局号"]
    fetch = source_files(folder)
    def records(name):
        return map(json.loads, io.BytesIO(fetch(name + ".jsonl.gz")))
    proof = json.loads(fetch("replay_proof.json"))
    side, end = proof["side"], int(row["帧数"])
    timeline = io.BytesIO(fetch("timeline.events.gz"))
    header = json.loads(next(timeline))
    checked(side in (0, 1) and header["tiles"] == TILES[row["地图"]] and
            header["end_frame"] == proof["end"] == end - 1, "header mismatch")
    fights = [{k: a[k] for k in FIGHT_KEYS} for a in records("engagements")]
    army = [a for a in fights if a["category"] == "army"]
    checked(len(army) == int(row["交战数"]) and sum(a["net"] for a in army) == int(row["净交换"]),
            "ledger mismatch")
    casualties = {c["line"]: c for c in records("casualties")}
    orders_raw = list(records("orders"))
    changes = changes_for(fetch) if int(row["实际改令"]) else []
    changed = {(c[0], c[1]): c[3] for c in changes}
    checked(len(changed) == len(changes) == int(row["实际改令"]), "decision count")
    contacts = io.BytesIO(fetch("contacts.csv.gz"))
    next(contacts)
    shots, hits, deaths, orders, packets = [], [], [], [], {}
    tracks = Tracks(side, end)
    for n, line in enumerate(timeline, 2):
        if line.startswith(b"{"):
            if b'"tuid":' in line and b'"order":8,' in line:
                action = json.loads(line)
                if action["p"] == side and action["tuid"] and len(action["sel"]) == 1:
                    # Own attack packets are observed at raw F+2. Match by
                    # replay unit index instead of publishing live target IDs.
                    packets[action["f"] - 2, action["sel"][0]["idx"]] = action["tuid"]
            continue
        raw, kind, _, a, b = line.split()
        k, f = int(kind), int(raw) + 1
        if k in (2, 6):
            continue
        if k in (4, 5):
            tracks.sample(f, json.loads(a), k)
            continue
        src, dst = json.loads(a), json.loads(b)
        if k == 3:
            c = casualties.pop(n, None)
            if c:
                checked([f, dst[0], *dst[3:5]] == [c["frame"], c["instance"], c["x"], c["y"]],
                        f"casualty mismatch {n}")
                deaths.append([f, dst[0], *dst[3:5], c["cost"], c["fight"] or 0,
                               int(c["side"] == "enemy"), dst[2]])
            tracks.sample(f, dst, k)
            tracks.finish(dst[0], f)
            continue
        tracks.sample(f, src, k)
        tracks.sample(f, dst, k)
        if k == 0 and src and dst:
            shots.append([f, src[0], dst[0], *src[3:5], *dst[3:5]])
        elif k == 1:
            contact = [int(x) for x in next(contacts).split(b",")]
            checked(contact[:3] == [f - 1, src[0] if src else -1, dst[0]],
                    f"contact mismatch {n}")
            hits.append([f, contact[1], dst[0], *dst[3:5], contact[9] / 256])
    checked(not casualties and not next(contacts, None) and len(hits) == proof["contacts"],
            "missing contacts or casualties")
    for a in orders_raw:
        f, actor, typ = a["frame"], a["uid"], a["type"]
        network = COMMAND_SOURCE[a["source"]]
        target = packets.get((f, (actor & 2047) - 1), -1) if typ == 1 else -1
        if network == 1:
            target = changed.pop((f, actor))
        x, y = (a["x"], a["y"]) if typ != 1 else (-1, -1)
        orders.append([f, actor, typ, target, x, y, network])
    checked(not changed, "unmatched model order")
    shot_set = {tuple(s[:3]) for s in shots}
    hit_set = {tuple(s[:3]) for s in hits}
    units = tracks.result()
    for f, u, old, new, s, h, _ in changes:
        chosen = {a[0]: a[1] for a in units if a[3] <= f <= a[4]}
        checked(chosen.get(u) == 0 and chosen.get(old) == chosen.get(new) == 1,
                f"unresolved intervention actors at {f}")
        checked(old != new and (s < 0 or (s, u, new) in shot_set) and
                (h < 0 or (h, u, new) in hit_set), "missing intervention outcome")
    data = dict(id=key, map=row["地图"], tiles=header["tiles"], side=side, end=end, step=6,
                units=units, shots=shots, hits=hits, deaths=deaths,
                orders=sorted(orders), fights=fights, changes=changes)
    for name in ("shots", "hits", "deaths", "orders", "changes"):
        seq = data[name]
        checked(all(a[0] <= b[0] for a,b in zip(seq, seq[1:])), name + " order")
    payload = json.dumps(data, separators=(",", ":"), allow_nan=False).encode("ascii")
    checked(b"\\" not in payload and b"/" not in payload, "non-public text")
    compressed = gzip.compress(payload, compresslevel=8, mtime=0)
    checked(gzip.decompress(compressed) == payload, "compression error")
    (OUT / (key + ".json.gz")).write_bytes(compressed)
    return Counter(size=len(compressed), games=1, army=len(army),
                   targets_missing=sum(1 for x in orders if x[2] == 1 and x[3] < 0),
                   **{k: len(data[k]) for k in ("units","shots","hits","deaths","changes","orders")})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("groups", nargs="*", help="Group(s) or individual game keys")
    parser.add_argument("--jobs", default=4, type=int)
    args = parser.parse_args()
    with INDEX.open(encoding="utf-8-sig", newline="") as table:
        index = {r["配对组"] + "-" + r["代码"]: r for r in csv.DictReader(table)}
    checked(len(index) == 360, "incomplete input")
    queue = {k: r for k, r in index.items() if not args.groups or
             k in args.groups or r["配对组"] in args.groups}
    checked(queue, "no matching games")
    OUT.mkdir(parents=True, exist_ok=True)
    totals, failures = Counter(), []
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        tasks = {pool.submit(convert, r): k for k, r in queue.items()}
        for job in as_completed(tasks):
            key = tasks[job]
            try:
                result = job.result()
                totals.update(result)
                if len(queue) < 24 or totals["games"] % 20 == 0:
                    print(key, dict(result if len(queue) < 24 else totals), flush=True)
            except Exception as exc:
                failures.append(key)
                print("ERROR", key, repr(exc), flush=True)
    print("TOTAL", dict(totals), flush=True)
    if failures:
        raise SystemExit("FAILED " + " ".join(failures))


if __name__ == "__main__":
    main()

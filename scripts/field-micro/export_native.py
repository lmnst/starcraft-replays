"""Publish paired A/V reruns with their real .rep files. Standard library only.

python -B scripts/field-micro/export_native.py --audit-previous
python -B scripts/field-micro/export_native.py [--input /path/to/mx30-pairs31-selected]
python -B scripts/field-micro/export_native.py --check

The selected index must contain one matched A/V pair per opponent. The old
360-game catalog is never changed. --audit-previous tests the original three
pairs without needing a selection folder or the old (pruned) replay bytes.
All exported times are native replay frames (logged BWAPI F maps to F-1).
All coordinates are absolute map pixels. Side 0 in deaths denotes our model.
The top-level side is its actual replay slot. new is the final V5 selection.
old is the C++ target proposal, null when the two selections agree. changes
contains only actual overrides. extra contains all other V5 decisions. A
hold continues the existing attack without issuing a fresh command.
frame..until covers the decision through the last inclusive frame of its
command. A later hold may overlap it. packet is the later replay action. Points
are real samples and may bracket until to permit interpolation without prediction.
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
from collections import Counter, defaultdict
from pathlib import Path


REPO = Path(__file__).resolve().parents[2]
SESSIONS = REPO.parent / "StarCraftAI/sessions"
BASE = SESSIONS / "micro-n2937-20261230-v5"
OUT = REPO / "site/field-micro/native-data"
PREVIOUS = {"tb-031": "Locutus", "tc-058": "Skynet", "tc-018": "BananaBrain"}
OPPONENTS = ("Locutus", "Steamhammer", "BananaBrain")
KEY = re.compile(r"(?:t[bc]|[fh]s)-[0-9]{3}-[AV]")
CONDITION = ("block", "opponent", "map", "seed", "host", "spawn", "replica")
TILES = {"Benzene": [128, 112], "Destination": [96, 128], "HeartbreakRidge": [128, 96]}
MAGIC = bytes.fromhex("a77e7e2b010000000400000072655253")


def check(ok, what):
    if not ok:
        raise ValueError(what)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def doc(file):
    return json.loads(file.read_bytes())


def public(value):
    encoded = json.dumps(value, separators=(",", ":"), allow_nan=False).encode("ascii")
    check(b"/" not in encoded and b"\\" not in encoded, "unexpected paths")
    return encoded + b"\n"


class Source:
    """Only consume the files sealed after replay verification and scoring."""

    def __init__(self, directory):
        self.directory = directory
        self.seal = doc(directory / "replay-status.json")
        self.proof = json.loads(self.get("replay_proof.json"))
        check(self.proof["rep"] == self.seal["sha256"] and self.seal["timeline_and_account_saved"],
              "replay receipt")

    def get(self, name):
        raw = (self.directory / name).read_bytes()
        check(sha(raw) == self.seal["artifacts"][name], "sealed input changed " + name)
        if name.endswith(".gz"):
            raw = gzip.decompress(raw)
            if name[:-3] in self.proof["sha"]:
                check(sha(raw) == self.proof["sha"][name[:-3]], "timeline changed " + name)
        return raw

    def json(self, name):
        return json.loads(self.get(name + ".json"))

    def records(self, name):
        return map(json.loads, io.BytesIO(self.get(name + ".jsonl.gz")))


def selected_keys(root):
    """Validate the whole selection before reading any large replay logs."""
    files = list((root / "index").glob("*.json"))
    check(len(files) == 2 * len(OPPONENTS), f"expected six game indexes in {root / 'index'}")
    pairs = {name: {} for name in OPPONENTS}
    for file in files:
        r = doc(file)
        check(KEY.fullmatch(file.stem) and file.stem == r["key"] == r["block"] + "-" + r["arm"]
              and r["opponent"] in pairs, "unexpected game index " + file.name)
        pair = pairs[r["opponent"]]
        check(r["arm"] not in pair, "duplicate opponent and arm " + file.name)
        pair[r["arm"]] = r
    keys = []
    for name, pair in pairs.items():
        check(pair.keys() == {"A", "V"} and all(pair["A"][k] == pair["V"][k] for k in
              (*CONDITION, "planned", "schedule", "side")), "unmatched A/V pair " + name)
        keys.extend(pair[a]["key"] for a in "AV")
    return keys


def condition(plan, block):
    matches = [q for q in plan["conditions"] if q["block"] == block]
    check(len(matches) == 1, "missing or duplicate condition " + block)
    return matches[0]


def extended_condition(block, plan, origin):
    """Verify the rerun plan and its source independently of the selected index."""
    field = block.startswith("fs-")
    folder = "mx30-pairs31-plan" if field else "mx30-pairs31-history"
    raw = (SESSIONS / folder / "schedule.json").read_bytes()
    extension = json.loads(raw)
    check(extension["origin"] == origin and extension["phase"] == "showcase_rerun"
          and extension["scored"] is False, "showcase plan origin")
    q = condition(extension, block)
    t = condition(plan, q["template"])
    check(q["opponent"] in ("Skynet", "BananaBrain") and
          all(t[k] == q[k] for k in ("opponent", "map", "package")) and
          q["spawn"] in (0, 1) and len(q["starts"]) == 2 and all(
              t["starts"][i ^ t["spawn"]] == q["starts"][i ^ q["spawn"]] for i in (0, 1)),
          "showcase template " + block)
    if field:
        fixtures = (BASE / "field5/schedule.csv").read_bytes()
        check(extension["fixtures"] == sha(fixtures), "field schedule digest")
        rows = csv.DictReader(io.StringIO(fixtures.decode("utf-8-sig")))
        row, = [r for r in rows if "fs-" + r["index"].zfill(3) == block]
        first = next(c for c in plan["conditions"] if
                     (c["opponent"], c["map"]) == (row["opponent"], row["map"]))
        check(q == dict(block=block, source=row["block"], template=first["block"], package=first["package"],
                        opponent=row["opponent"], map=row["map"], host=row["host"] == "True",
                        seed=int(row["seed"]), starts=json.loads(row["starts"]), spawn=int(row["spawn"]),
                        replica=int(row["replica"]), opponent_sha=row["opponent_sha"], map_sha=row["map_sha"]),
              "field schedule condition " + block)
    else:
        relative = Path(q["source"])
        check(not relative.anchor and ".." not in relative.parts and relative.name == "match.json",
              "historical match path")
        source = (SESSIONS / relative).resolve(strict=True)
        check(source.is_relative_to(SESSIONS) and source.name == "match.json", "historical match path")
        data = source.read_bytes()
        check(sha(data) == q["source_sha"], "historical match digest")
        old = json.loads(data)
        check(all(old[k] == q[k] for k in ("host", "seed", "opponent", "map"))
              and old["planned"] == q["starts"] and old["meta"]["sha256"] == q["opponent_sha"]
              and old["meta"]["map_sha"] == q["map_sha"], "historical match " + block)
    return q, t, sha(raw)


def assignment(root, key, previous):
    check(KEY.fullmatch(key), "unknown game key")
    b, a = key[:-2], key[-1]
    batch = BASE / ("ten30b" if b.startswith("tb-") else "ten30")
    raw = (batch / "schedule.json").read_bytes()
    frozen = sha(raw)
    check(frozen == (batch / "schedule.sha256").read_text().strip(), "certified schedule digest")
    plan = json.loads(raw)
    if b.startswith(("fs-", "hs-")):
        q, template, frozen = extended_condition(b, plan, frozen)
    else:
        q = template = condition(plan, b)
    check(q["opponent"] in (*OPPONENTS, *PREVIOUS.values()) and a in template["arms"] and
          1 <= q["replica"] <= len(plan["models"][a]), "opponent or model assignment")
    if previous:
        check(PREVIOUS.get(b) == q["opponent"], "original opponent")
        r = doc(batch / "index" / (key + ".json"))
        path = BASE.parent / ("mx30-" + b) / "games" / r["game"]
        rep = None
    else:
        r = doc(root / "index" / (key + ".json"))
        check(r["key"] == key and r["game"] == r["game_id"] and r["scored"] is False
              and r["schedule"] == frozen and re.fullmatch(f"pilot-{key}-show-[0-9]+", r["game"]),
              "showcase index " + key)
        path = Path(r["dir"]).resolve(strict=True)
        check(path.parent.parent.parent == root.parent and path.name == r["game"] and
              path.parent.name == "games" and re.fullmatch(
                  "mx30-(?:show8(?:-r[0-9]{2})?|pairs31-r[0-9]{3})-" + key, path.parent.parent.name)
              and r["planned"] == q["starts"], "log folder")
        replay = root / "replays" / (key + ".rep")
        check(Path(r["rep"]).resolve() in (replay.resolve(), path.parent.parent.with_name(
              path.parent.parent.name[:-(len(key) + 1)]) / "replays" / (key + ".rep")), "replay source")
        rep = replay.read_bytes()
        check(rep.startswith(MAGIC) and sha(rep) == r["sha256"], "native replay bytes")
    check(r["arm"] == a and all(r[k] == q[k] for k in CONDITION), "paired condition")
    src = Source(path)
    match, result, ends = (src.json(k) for k in ("match", "result", "ends"))
    asset = plan["models"][a][q["replica"] - 1]
    check((match["variant"], match["weights"], match["model_sha256"]) ==
          (asset["variant"], asset["model"], asset["dll"]), "controller")
    check(all(match[k] == r[k] for k in ("opponent", "map", "seed", "host", "arm"))
          and match["planned"] == q["starts"], "game assignment")
    if not previous:
        dll = BASE / "build" / ("player_n5.dll" if a == "A" else "player_air5.dll")
        weights = BASE / "rl/paired" / f"I-{122900 + q['replica']}" / "final.bin"
        check(sha(dll.read_bytes()) == asset["dll"] and sha(weights.read_bytes()) == asset["model"]
              and match["mode"] == asset["mode"] == 2 and match["previous"] == 1
              and r["variant"] == asset["variant"] == (1 if a == "A" else 15), "frozen controller")
        check(src.json("study") == dict(parent=BASE.name, block=b, arm=a, phase="showcase_rerun",
              schedule=frozen, model=asset["dll"], scored=False) and src.json("allocation")["accepted"],
              "sealed showcase assignment")
        ref_block = template["block"]
        ref = doc(batch / "index" / f"{ref_block}-{a}.json")
        original = Source(SESSIONS / ("mx30-" + ref_block) / "games" / ref["game"]).json("match")
        check(original["meta"]["signature"] == q["package"] and original["model_sha256"] == asset["dll"]
              and match == dict(original, created=match["created"], seed=q["seed"], host=q["host"],
                                planned=q["starts"], weights=asset["model"]), "template match")
        if ref_block != b:
            check(match["meta"]["sha256"] == q["opponent_sha"] and match["meta"]["map_sha"] == q["map_sha"],
                  "showcase map and opponent")
        check(r["side"] == src.proof["side"] and all(p["map_hash"] == match["meta"]["map_sha1"]
              for p in result["starts"]), "replay slot and map")
        check(r["reason"] == result["game"]["reason"] == "natural_end" and result["natural_end"] is True
              and r["outcome"] in ("win", "loss"), "showcase requires a natural end")
    check(result["passed"] and not result["issues"] and result["game"]["outcome"] == r["outcome"]
          and result["game"]["frame"] == ends["frames"][0] == r["frames"] == src.proof["end"] + 1
          and ends["equal_scores"] and ends["points"][0] == ends["points"][1], "result")
    check([[p["start_x"], p["start_y"]] for p in result["starts"]] == q["starts"], "actual starts")
    side = src.proof["side"]
    check(side == result["starts"][0]["player_id"] and side in (0, 1), "actual slot")
    if result["game"]["reason"] == "natural_end":
        check(ends["states"] == ([3, 2] if r["outcome"] == "win" else [2, 3])
              and abs(ends["delta"]) <= 33, "natural result")
    else:
        diff = sum(ends["points"][0][str(side)]) - sum(ends["points"][0][str(1 - side)])
        check(result["game"]["reason"] == "frame_limit_kills_plus_razings" and r["frames"] >= 86400
              and r["outcome"] == ("win" if diff > 0 else "loss" if diff < 0 else "draw"), "cap result")
    if rep is not None:
        check(src.seal["retained"] and sha(rep) == src.proof["rep"]
              and len(rep) == src.seal["bytes"], "source replay not identical")
    return r, src, rep


def verify_commands(src, orders, ids):
    """Cross-check the entire accepted stream for every highlighted actor."""
    requests, results = {}, {}
    for line in io.BytesIO(src.get("model-engine-trace.jsonl")):
        if b'"command_' not in line:
            continue
        cmd = json.loads(line)
        if cmd["event"] == "command_request":
            table = requests
        elif cmd["event"] == "command_result":
            table = results
        else:
            continue
        check(cmd["id"] not in table, "duplicate command trace")
        table[cmd["id"]] = cmd
    check(requests.keys() == results.keys(), "incomplete command trace")
    accepted = []
    for seq, cmd in requests.items():
        result = results[seq]
        check(result["frame"] == cmd["frame"], "command clock")
        if result["accepted"]:
            for actor in cmd["units"]:
                if actor in ids:
                    accepted.append((cmd["frame"], seq, actor, cmd["command_type"], cmd["target_unit"]))
    recorded = [(o["frame"], o["seq"], o["id"], o["type"], o["target"])
                for o in orders if o["id"] in ids]
    check(sorted(accepted) == sorted(recorded), "accepted command stream differs from orders")


def command_windows(orders, end, requested=()):
    """A new accepted command supersedes the previous one, even on the same target."""
    next_frame, ids, uids, windows = {}, {}, {}, {}
    # Order by the original engine sequence within a live BWAPI frame.
    for o in sorted(orders, key=lambda r: (r["frame"], r["seq"]), reverse=True):
        ident, uid, live = o["id"], o["uid"], o["frame"]
        check(ids.setdefault(ident, uid) == uid and uids.setdefault(uid, ident) == ident,
              "ambiguous actor identity")
        key = (live, ident)
        if o["source"] == "network" or key in requested:
            # The successor's replay frame is live-1. Exclude that frame, and
            # refuse to display a full frame for an already superseded order.
            stop = min(next_frame.get(uid, end), end)
            check(key not in windows and stop > live - 1, "ambiguous or empty command window")
            windows[key] = (o, stop - 1)
        next_frame[uid] = live - 1
    return windows


def read_inferences(src, game, previous):
    raw = src.get("views.raw")
    rows = src.get("decisions.jsonl")
    check(json.loads(io.BytesIO(rows).readline()) == dict(event="start", mode=2, loaded=1,
          variant=1 if game["arm"] == "A" else 15, budget=3000, prev=1), "controller startup")
    if game["arm"] != "V":
        check(b'"changed":1' not in rows, "unexpected intervention")
        return [], []
    decisions = [json.loads(s) for s in io.BytesIO(rows) if b'"inferred":1' in s]
    check(len(decisions) == game["opportunities"] and
          sum(d["changed"] for d in decisions) == game["changed"], "inference count")
    if not decisions:
        return [], []
    audit = {int(row["row"]): row for row in csv.DictReader(
        io.StringIO(src.get("target_audit.csv").decode("utf-8-sig"))) if row["inferred"] == "1"}
    observations = {e["row"]: e for e in src.records("evidence")
                    if e["row"] in audit and e["raw"] == e["live"] - 1}
    stream = list(src.records("orders"))
    # The pruned historical set lacks engine traces and is only used for a dry run.
    if not previous:
        verify_commands(src, stream, {d["actor"] for d in decisions})
    # A hold points to the existing, already accepted order. The decision
    # does not extend its lifetime or supersede it with a synthetic attack.
    requested = {(d["last"] if d["action"] == "keep" else d["frame"], d["actor"]) for d in decisions}
    orders = command_windows(stream, src.proof["end"], requested)
    check(set(orders) == requested and len(observations) == len(audit) == len(decisions),
          "inference evidence")
    changes, extra = [], []
    for d in decisions:
        i, f = d["row"], d["frame"]
        a, obs = audit.pop(i), observations.pop(i)
        hold = d["action"] == "keep"
        agree = d["rule"] == d["chosen"]
        check(d["type"] == 66 and d["suggested"] == d["chosen"] == int(a["chosen"])
              and d["why"] == a["why"] == ("agree" if agree else "replace")
              and d["action"] == a["action"] and d["action"] in ("keep", "accepted")
              and d["sent"] == d["accepted"] == int(a["sent"]) == (not hold)
              and d["changed"] == int(a["changed"]) == (not agree and not hold)
              and d["actor"] == int(a["actor"]) and f == int(a["frame"]) == obs["live"]
              and a["actor_exact"] == a["all_matches"] == "True", "decision evidence")
        u = struct.unpack_from("<12i", raw, 816 * i)
        actor = dict(id=u[0], uid=obs["actor"], type=u[1], x=d["x"], y=d["y"], hp=u[2], shield=u[3])
        check(actor["uid"] == int(a["replay_actor"]) and actor["id"] == d["actor"], "actor")
        def target(id_):
            pos = d["slots"].index(id_) + 1
            t = struct.unpack_from("<12i", raw, 816 * i + 48 * pos)
            matches = [e for e in obs["enemy"] if e[1] == t[1] and tuple(e[3:5]) == t[3:5]]
            check(t[0] == id_ and len(matches) == 1, "target identity")
            return dict(id=t[0], uid=matches[0][0], type=t[1], x=d["x"] + t[3], y=d["y"] + t[4],
                        hp=t[5], shield=t[6])
        old, new = None if agree else target(d["rule"]), target(d["chosen"])
        issued = d["last"] if hold else f
        order, until = orders[issued, d["actor"]]
        check(order["target"] == new["id"] and order["type"] == 1 and order["uid"] == actor["uid"]
              and new["uid"] == int(a["actual"]) and (agree or old["uid"] != new["uid"])
              and until >= f - 1, "accepted attack")
        if hold:
            check(issued + 3 <= f and d["holding"] and d["current"] == d["chosen"]
                  and obs["order"] == 10 and obs["self"][7] == new["uid"], "existing attack target")
        else:
            check(order["source"] == ("cpp" if agree else "network"), "issued order source")
        if not d["changed"]:
            extra.append(dict(frame=f - 1, until=until, actor=actor, old=old, new=new, hold=hold,
                              _issued=issued - 1))
            continue
        shot, hit = (int(a[k]) if int(a[k]) >= 0 else None for k in ("shot", "hit"))
        changes.append(dict(frame=f - 1, until=until, actor=actor, old=old, new=new, packet=None, shot=shot,
                            hit=hit, damage=float(a["damage"]), excess=float(a["excess"])))
    def by_frame(c):
        return c["frame"], c["actor"]["uid"]
    check(len({by_frame(c) for c in changes + extra}) == len(decisions), "repeated decision")
    return sorted(changes, key=by_frame), sorted(extra, key=by_frame)


def track(src, decisions, casualties, tiles):
    """Keep only the factual unit observations near a targeting decision."""
    frames, packets, hits, shots = defaultdict(set), defaultdict(list), set(), set()
    opponent_left = None
    neutralized = set()
    samples, roles = defaultdict(dict), {}
    deaths = defaultdict(list)
    for d in casualties.values():
        deaths[d["uid"]].append(d["frame"])
    for c in decisions:
        first = c["frame"]
        names = ("actor", "old", "new") if c["old"] else ("actor", "new")
        for key in names:
            u = c[key]
            role = (src.proof["side"] if key == "actor" else 1 - src.proof["side"], u["type"])
            check(roles.setdefault(u["uid"], role) == role, "conflicting replay roles")
            u["death"] = min((t for t in deaths[u["uid"]] if t >= first), default=None)
            if key != "old" and u["death"] is not None:
                c["until"] = min(c["until"], u["death"] - 1)
        check(first <= c["until"] < src.proof["end"], "no observable command window")
        # Preserve the existing 48-frame clips and, for longer commands, keep
        # the first observation at/after until (timeline snapshots every 6 frames).
        for key in names:
            u = c[key]
            last = first + 48 if key == "old" else max(first + 48, c["until"] + 5)
            for f in range(first, last + 1):
                frames[f].add(u["uid"])
    with io.BytesIO(src.get("timeline.events.gz")) as timeline:
        h = json.loads(next(timeline))
        check(h["tiles"] == tiles and h["end_frame"] == src.proof["end"], "replay map and duration")
        for n, line in enumerate(timeline, 2):
            if line[0] == 123:
                if b'"order":8,' not in line and b'"a":87,' not in line:
                    continue
                cmd = json.loads(line)
                # A clean leave (0x57, reason 0) can precede a disconnect
                # notification in the same packet. Don't infer a bot's motive.
                if cmd.get("a") == 87 and cmd["p"] == 1 - src.proof["side"] and cmd["reason"] == 0:
                    if opponent_left is None:
                        opponent_left = cmd["f"]
                elif cmd["p"] == src.proof["side"] and cmd["a"] == 21 and cmd["queue"] == 0:
                    for unit in cmd["sel"]:
                        packets[cmd["f"], unit["idx"]].append((cmd["tuid"], len(cmd["sel"])))
                continue
            parts = line.split()
            f, kind = int(parts[0]), int(parts[1])
            if kind == 6 or (n not in casualties and f not in frames and kind != 0):
                continue
            u, v = (json.loads(parts[3]), None) if kind in (4, 5) else map(json.loads, parts[3:])
            if n in casualties:
                d = casualties[n]
                check(kind == 3 and v and (f, v[0], v[3], v[4]) ==
                      (d["frame"], d["uid"], d["x"], d["y"]), "death position")
                d["type"] = v[2]
            if kind == 0 and u and v:
                shots.add((f, u[0], v[0]))
            if f in frames:
                for z in (u, v):
                    if z and z[0] in frames[f]:
                        # OpenBW can transfer the departing player's units to
                        # neutral slot 11. A later impact still counts as an
                        # event, but cannot provide an enemy trajectory point.
                        if (opponent_left is not None and f > opponent_left and z[1] == 11 and
                                roles[z[0]] == (1 - src.proof["side"], z[2])):
                            neutralized.add(z[0])
                            continue
                        check(z[0] not in neutralized and roles[z[0]] == (z[1], z[2]),
                              "wrong unit side or type")
                        xy = (z[3], z[4])
                        check(samples[z[0]].setdefault(f, xy) == xy, "conflicting positions")
    for row in csv.DictReader(io.StringIO(src.get("contacts.csv.gz").decode("utf-8-sig"))):
        hits.add((int(row["raw"]), int(row["source"]), int(row["target"]),
                  int(row["effective"]) / 256, int(row["excess"]) / 256))
    for c in decisions:
        f, actor, dest = c["frame"], c["actor"]["uid"], c["new"]["uid"]
        if dest in neutralized:
            # Stop at a verified enemy position, never extrapolate towards
            # the first neutral point or bridge a pre-existing sampling gap.
            last_enemy = max(samples[dest], default=-1)
            if c["until"] > last_enemy:
                check(f <= last_enemy <= opponent_left < last_enemy + 6, "gap before opponent leave")
                c["until"] = last_enemy
        # For hold decisions, verify the packet of the *earlier* command.
        packet_frame = c.pop("_issued", f) + 3
        packet = packets[packet_frame, (actor & 2047) - 1]
        if "hold" in c:
            check(packet == [(dest, 1)], "unverified original attack packet")
        elif packet:
            check(packet == [(dest, 1)], "different packet target")
            c["packet"] = f + 3
        if c.get("shot") is not None:
            check((c["shot"], actor, dest) in shots and c["shot"] >= f + 3, "shot")
        if c.get("hit") is not None:
            check(c["shot"] <= c["hit"] <= c["shot"] + 32 and
                  (c["hit"], actor, dest, c["damage"], c["excess"]) in hits, "hit")
        for name in ("actor", "old", "new"):
            u = c[name]
            if u is None:
                continue
            track_points = samples[u["uid"]]
            xy = (u["x"], u["y"])
            check(track_points.get(f, xy) == xy, "initial position disagrees with timeline")
            pts = u["points"] = [f, *xy]
            last = u["death"] if u["death"] is not None else src.proof["end"]
            needed = f if name == "old" else c["until"]
            for at in range(f + 1, min(last, max(f + 48, needed + 5)) + 1):
                if at > f + 48 and pts[-3] >= needed:
                    break
                if at in track_points:
                    check(pts[-3] >= needed or at - pts[-3] <= 6, "gap in highlight trajectory")
                    pts.extend([at, *track_points[at]])
            check(pts[-3] >= needed, "missing end of highlight trajectory")
    return opponent_left


def ledger(src):
    fights = {}
    for e in src.records("engagements"):
        f = {k: e[k] for k in ("fight", "category", "x0", "y0", "x1", "y1", "own_loss",
                               "enemy_loss", "net", "units", "network", "own48", "enemy48")}
        f.update(start=e["start"] - 1, end=e["end"] - 1)
        fights[e["fight"]] = f
    casualties, totals = {}, Counter()
    for d in src.records("casualties"):
        number = d["fight"] or 0
        side = int(d["side"] == "enemy")
        combat = d["category"] == "army"
        if combat and number:
            totals[number, side] += d["cost"]
        scored = bool(combat and number and fights[number]["category"] == "army")
        casualties[d["line"]] = dict(frame=d["frame"] - 1, uid=d["instance"], x=d["x"], y=d["y"],
                                     cost=d["cost"], fight=number, side=side, scored=scored,
                                     category=d["category"])
    for k, f in fights.items():
        check((totals[k, 0], totals[k, 1], totals[k, 1] - totals[k, 0]) ==
              (f["own_loss"], f["enemy_loss"], f["net"]), "engagement ledger")
    return fights, casualties


def close(a, b):
    return (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 <= 384 ** 2


def framing(src, fights, deaths, changes):
    # Pick a real point within each fight, not a midpoint between simultaneous fronts.
    # Prefer concentrated losses near the chosen frame, irrespective of the winner.
    examples, events = defaultdict(list), []
    for d in deaths:
        if d["category"] == "army" and d["fight"]:
            examples[d["fight"]].append((d["frame"], d["x"], d["y"], d["cost"]))
    for e in src.records("events"):
        if e["event"] in ("launch_or_melee", "weapon_contact") and e["hostile"]:
            events.append((e["frame"] - 1, e["x"], e["y"], 1))
    for k, q in fights.items():
        pts = examples[k]
        if pts:
            def density(z):
                return sum(v[3] for v in pts if abs(v[0] - z[0]) <= 120 and close(z, v))
            f, x, y, _ = max(pts, key=density)
        else:
            f, x, y = q["start"], q["x0"], q["y0"]
        q.update(frame=f, x=x, y=y)
    army = [f for f in fights.values() if f["category"] == "army"]
    best = max(army or list(fights.values()), key=lambda f: (
        f["enemy_loss"] + f["own_loss"], f["end"] - f["start"], -f["start"]))
    focus = {k: best[k] for k in ("fight", "frame", "x", "y", "start", "end", "category")}
    # At each 24-frame window, choose the busiest local cell. Smooth only
    # within a front so that the camera never averages distant battles.
    bins = defaultdict(list)
    for e in events + [(c["frame"], c["actor"]["x"], c["actor"]["y"], 4) for c in changes]:
        for i in range(max(0, e[0] // 24 - 1), e[0] // 24 + 2):
            bins[i].append(e)
    path = []
    for i, pts in sorted(bins.items()):
        if 24 * i > src.proof["end"]:
            break
        cells = Counter()
        for _, x, y, weight in pts:
            cells[x // 256, y // 256] += weight
        a, b = max(cells, key=cells.get)
        nearby = [p for p in pts if close(p, (0, a * 256 + 128, b * 256 + 128))]
        total = sum(p[3] for p in nearby)
        xy = [sum(p[k] * p[3] for p in nearby) / total for k in (1, 2)]
        if path and 24 * i - path[-1][0] == 24 and close((0, *xy), path[-1]):
            xy = [(cur + prev) / 2 for cur, prev in zip(xy, path[-1][1:])]
        path.append([24 * i, *map(round, xy)])
    return focus, path


def last_building(src, left):
    """Prove destruction before the first exit, while ownership is still intact."""
    enemy = 1 - src.proof["side"]
    departure = next((json.loads(line) for line in io.BytesIO(src.get("timeline.events.gz"))
                      if line.startswith(b'{"t":"preleave"')), None)
    check(departure and departure["player"] == enemy, "missing opponent end state")
    limit = departure["f"]
    check(left is None or limit == left, "conflicting leave frames")
    # Skipping this check would also count units transferred to neutral on exit.
    alive = departure["alive"].get(str(enemy), {})
    check(not alive.get("other", 0), "opponent still had structures or workers")
    losses = [d for d in src.records("casualties") if d["side"] == "enemy"
              and d["category"] in ("building", "static") and d["frame"] - 1 < limit]
    check(losses and losses[-1]["hostile"], "no hostile final destruction")
    frame = losses[-1]["frame"] - 1
    samples = list(csv.DictReader(io.StringIO(src.get("opponent-engine-telemetry.csv").decode("utf-8-sig"))))
    before = next(row for row in reversed(samples) if int(row["frame"]) <= frame)
    check(int(before["buildings"]) == 1 and frame - int(before["frame"]) < 24
          and all(int(row["buildings"]) == 0 for row in samples if frame < int(row["frame"]) <= limit),
          "last building not confirmed by telemetry")
    return frame


def convert(root, key, previous):
    r, src, rep = assignment(root, key, previous)
    account = src.json("account")
    check(all(account[k] == r[k] for k in ("game", "arm", "frames")) and
          account["ticks"] == r["opportunities"] and (previous or account["army"] == r["army"]),
          "account and index")
    check(account["network"] == r["changed"] and not account["control"]["faults"] and
          (r["arm"] == "V" or not r["changed"]), "intervention log")
    changes, extra = read_inferences(src, r, previous)
    fights, casualties = ledger(src)
    tiles = TILES[r["map"]]
    opponent_left = track(src, changes + extra, casualties, tiles)
    if not previous:
        check(all(c["packet"] is not None for c in changes), "missing replay command packet")
    deaths = sorted(casualties.values(), key=lambda d: d["frame"])
    check(len(deaths) == account["deaths"] and all("type" in d for d in deaths), "death records")
    focus, camera = framing(src, fights, deaths, changes)
    army = [e for e in fights.values() if e["category"] == "army"]
    own = sum(e["own_loss"] for e in army)
    enemy = sum(e["enemy_loss"] for e in army)
    check(enemy - own == account["primary"] == r["primary"] and len(army) == account["army"],
          "scored army engagements")
    common = dict(id=key, end=src.proof["end"], side=src.proof["side"], tiles=tiles, focus=focus)
    game = dict(**common, fights=list(fights.values()), deaths=deaths, changes=changes, camera=camera)
    if r["arm"] == "V":
        game["extra"] = extra
    data = public(game)
    entry = dict(**common, **{k: r[k] for k in ("block", "arm", "opponent", "map", "seed",
                                                 "replica", "host", "spawn", "outcome")},
                 win=r["outcome"] == "win", own_loss=own, enemy_loss=enemy, net=enemy - own,
                 battles=len(army), changes=len(changes), opportunities=r["opportunities"],
                 rep=key + ".rep", data=key + ".json", sha256=src.proof["rep"],
                 bytes=src.seal["bytes"], data_sha256=sha(data))
    if r["arm"] == "V":
        entry["agree"] = sum(c["old"] is None for c in extra)
    if not previous and entry["opponent"] == OPPONENTS[1] and entry["win"]:
        entry["last_building"] = last_building(src, opponent_left)
    if opponent_left is not None:
        check(entry["win"] and 0 <= opponent_left <= entry["end"], "unexpected opponent leave")
        entry["opponent_left"] = opponent_left
    print(key, r["outcome"], entry["end"], entry["net"], "fight", focus["fight"], "at", focus["frame"],
          "changes", len(changes), "packets", sum(bool(c["packet"]) for c in changes),
          "hits", sum(bool(c["hit"]) for c in changes))
    return entry, data, rep


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--input", type=Path, default=SESSIONS / "mx30-pairs31-selected")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--audit-previous", action="store_true")
    mode.add_argument("--check", action="store_true")
    args = ap.parse_args()
    root = args.input.resolve()
    keys = [b + "-" + a for b in PREVIOUS for a in "AV"] if args.audit_previous else selected_keys(root)
    records = [convert(root, key, args.audit_previous) for key in keys]
    if args.audit_previous:
        return
    games = [entry for entry, _, _ in records]
    check(len({z["sha256"] for z in games}) == len(games) == 2 * len(OPPONENTS), "repeated replay")
    payload = {g["rep"]: rep for g, _, rep in records}
    payload.update({g["data"]: data for g, data, _ in records})
    payload["index.json"] = public(dict(games=games))
    if not args.check:
        OUT.mkdir(exist_ok=True, parents=True)
    for name, raw in payload.items():
        if not args.check and (not (OUT / name).exists() or (OUT / name).read_bytes() != raw):
            (OUT / name).write_bytes(raw)
        check((OUT / name).read_bytes() == raw, "published data differs " + name)
    print(len(games), "native games", sum(map(len, payload.values())), "bytes")


if __name__ == "__main__":
    main()

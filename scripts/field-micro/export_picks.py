"""Export observed V choices and a one-decision recalculation on the same V state.

Run with Python 3.10+ and --session pointing to the frozen experiment directory.
All output coordinates are map pixels. All frame numbers use the BWAPI clock.
The old selector has no simulated aftermath. Death, impact and order records are
drawn exclusively from the observed game, even when describing the old target.
"""
import argparse
import csv
import gzip
import hashlib
import json
import re
import struct
from collections import Counter, defaultdict
from pathlib import Path


REPO = Path(__file__).resolve().parents[2]
OUT = REPO / "site/field-micro/data/picks.json"
DEFAULT = REPO.parent / "StarCraftAI/sessions/micro-n2937-20261230-v5"
FEATURED = {
    ("tb-031", 21952, 310), ("tc-018", 14320, 294),
    ("tc-029", 9400, 246), ("tc-029", 9408, 244), ("tb-059", 14872, 307),
}


def require(ok, label):
    if not ok:
        raise ValueError(label)


def read(p):
    return json.loads(p.read_text(encoding="utf-8-sig"))


def digest(p):
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(262144), b""):
            h.update(chunk)
    return h.hexdigest()


def rows(path):
    with gzip.open(path, "rt", encoding="utf-8") as f:
        yield from map(json.loads, f)


def rank(r, candidates, air):
    """Port of handoff.hpp Transfer::resolve for code 5. Both treatments
    use the same ranking, same-frame reservation and cooldown conditions.
    Softmax is monotone. Check its logged order against each live selection.
    """
    ids = r["slots"]
    rule = ids.index(r["rule"])
    cur = ids.index(r["current"]) if r["current"] in ids else -1
    remain = [
        u[5] + u[6] - (air[i] + r["reserved"][i]) * (18 if u[1] == 66 else 8)
        for i, u in enumerate(candidates)
    ]
    valid = [i for i, hp in enumerate(remain) if hp > 0]
    if r["holding"] and cur >= 0 and r["cd"] < 8 and remain[cur] > 0:
        return cur, remain, "hold"
    if not valid:
        return rule, remain, "fallback"
    top = max(r["prob"][i] for i in valid)
    winners = [i for i in valid if r["prob"][i] == top]
    require(len(winners) == 1, "ambiguous logged ranking")
    pick = winners[0]
    if r["continue"]:
        require(r["holding"] and cur == rule and r["cd"] >= 8, "reload")
        if pick == rule:
            return rule, remain, "hold"
        if remain[rule] > 0 and remain[rule] - remain[pick] < 20:
            return rule, remain, "threshold"
        return pick, remain, "reload"
    return pick, remain, "rank"


def decisions(folder, arm, stats):
    raw = (folder / "views.raw").read_bytes()
    with (folder / "decisions.jsonl").open(encoding="utf-8") as f:
        first = json.loads(next(f))
        require(first["loaded"] and first["variant"] == (15 if arm == "V" else 5), "mode")
        pts = [json.loads(line) for line in f if '"eligible":1' in line]
    require(len(raw) == len(pts) * 816 == read(folder / "account.json")["ticks"] * 816, "views")
    stats[arm.lower() + "Points"] += len(pts)
    filtered = False
    diffs = []
    for i, r in enumerate(pts):
        x = list(struct.iter_unpack("<12i", raw[i*816:(i+1)*816]))
        actors = x[0]
        targets = x[1:1 + actors[8]]
        require(i == r["row"] and actors[0] == r["actor"] and actors[1] == 66
                and actors[4] == r["cd"] and [u[0] for u in targets] == r["slots"], "observation")
        require(r["why"] != "late" and r["eligible"] and r["inferred"], "invalid inference")
        pick, remain, gate = rank(r, targets, r["air"])
        require(pick == r["slot"] and r["chosen"] == r["slots"][pick], "live selection")
        if arm == "J":
            continue
        before = [0] * len(targets)
        after = before.copy()
        for k, px, py, tx, ty, timer in r["phase_shots"]:
            before[k] += 1
            after[k] += int(timer > 0 and (px, py) != (tx, ty))
        require(after == r["air"], "projectile count")
        if before == after:
            continue
        stats["filteredPoints"] += 1
        filtered = True
        old, old_remain, old_gate = rank(r, targets, before)
        if old != pick:
            diffs.append((r, actors, targets, before, old, old_remain, old_gate, remain, gate))
    stats["filteredGames"] += int(filtered)
    return diffs


def packet_index(folder, turns):
    """One submitted command should have one matching single-unit OpenBW packet."""
    out = defaultdict(list)
    side = read(folder / "model-engine-start.json")["player_id"]
    with gzip.open(folder / "timeline.events.gz", "rb") as f:
        for line in f:
            if not line.startswith(b'{"t":"act"') or b'"order":8,' not in line:
                continue
            a = json.loads(line)
            if a["f"] not in turns or a["p"] != side or a["a"] != 21 or a["queue"]:
                continue
            for u in a.get("sel", []):
                if u["type"] == 66:
                    out[a["f"], u["idx"]].append((a["tuid"], len(a["sel"])))
    return out


def trace(folder, diffs):
    wanted = {r["row"] for r, *_ in diffs}
    obs = {e["row"]: e for e in rows(folder / "evidence.jsonl.gz")
           if e["row"] in wanted and e["raw"] + 1 == e["live"]}
    with (folder / "target_audit.csv").open(encoding="utf-8-sig", newline="") as f:
        audit = {int(a["row"]): a for a in csv.DictReader(f)}
    orders = {(o["frame"], o["id"]): o for o in rows(folder / "orders.jsonl.gz")}
    packets = packet_index(folder, {r["frame"] + 2 for r, *_ in diffs})
    fights = {e["fight"]: e for e in rows(folder / "engagements.jsonl.gz")}
    dead = {}
    launches = set()
    for e in rows(folder / "events.jsonl.gz"):
        if e["event"] == "combat_death":
            dead[e["target"]] = e
        if e["event"] == "launch_or_melee":
            launches.add((e["frame"], e["attacker"], e["target"]))
    hits = {}
    with gzip.open(folder / "contacts.csv.gz", "rt", encoding="utf-8-sig") as f:
        for h in csv.DictReader(f):
            k = int(h["raw"]) + 1, int(h["source"]), int(h["target"])
            hits.setdefault(k, []).append((int(h["effective"]) / 256, int(h["excess"]) / 256))
    return obs, audit, orders, packets, fights, dead, launches, hits


def export_game(folder, block, diffs):
    if not diffs:
        return
    obs, audit, orders, packets, fights, dead, launches, hits = trace(folder, diffs)
    key = block + "-V"
    for r, actor, targets, before, old_slot, old_remain, old_gate, remain, gate in diffs:
        i, f = r["row"], r["frame"]
        e, a = obs[i], audit[i]
        uid = e["actor"]
        require(e["live"] == int(a["frame"]) == f and uid == int(a["replay_actor"])
                and not e["ambiguous"] and e["d2"] == 0 and a["actor_exact"] == "True"
                and a["enemy_features"] == "True" and a["all_matches"] == "True", "actor or unit match")
        shooter = dict(id=actor[0], uid=uid, type=actor[1], x=r["x"], y=r["y"],
                       hp=actor[2], shield=actor[3])
        units = []
        for k, t in enumerate(targets):
            matched = [z[0] for z in e["enemy"] if z[1:8] == list(t[1:8])]
            require(len(matched) == 1 and t[1] in (65, 66), "ambiguous target")
            units.append(dict(id=t[0], uid=matched[0], type=t[1], x=r["x"] + t[3],
                              y=r["y"] + t[4], hp=t[5], shield=t[6], slot=k,
                              oldAir=before[k], newAir=r["air"][k], reserved=r["reserved"][k],
                              nominal=18 if t[1] == 66 else 8, oldRemain=old_remain[k],
                              newRemain=remain[k], prob=r["prob"][k]))
        old, new = units[old_slot], units[r["slot"]]
        dest = new["uid"]
        require(dest == int(a["actual"]) and new["id"] == int(a["chosen"])
                and old["uid"] != dest, "selected targets")
        bullets = [dict(slot=k, id=units[k]["id"], uid=units[k]["uid"], x=x, y=y,
                        tx=tx, ty=ty, timer=t, active=t > 0 and (x, y) != (tx, ty))
                   for k, x, y, tx, ty, t in r["phase_shots"]]
        order = orders.get((f, actor[0]))
        packet = packets[f + 2, (uid & 2047) - 1]
        sent = bool(r["sent"])
        require(sent == bool(r["accepted"]) == (r["action"] == "accepted"), "submitted")
        if sent:
            require(order and order["uid"] == uid and order["target"] == new["id"]
                    and order["type"] == 1 and packet == [(dest, 1)]
                    and (order["source"] == "network") == bool(r["changed"]), "order")
        else:
            require(not order and not packet and r["action"] == "keep", "held target")
        shot, hit = (int(a[k]) + 1 if int(a[k]) >= 0 else None for k in ("shot", "hit"))
        damage, excess = float(a["damage"]), float(a["excess"])
        if shot is not None:
            require((shot, uid, dest) in launches and shot >= f, "shot")
        if hit is not None:
            require(shot is not None and 0 <= hit - shot <= 32
                    and (damage, excess) in hits.get((hit, uid, dest), []), "impact")
        # These are factual deaths in V, including deaths of unselected units.
        end, old_end = dead.get(dest, {}), dead.get(old["uid"], {})
        require(end.get("frame", f) >= f and old_end.get("frame", f) >= f, "death before selection")
        fight = fights.get(end.get("fight"), {})
        feature = (block, f, actor[0]) in FEATURED
        require(not feature or a["encoded"] == "True", "featured reconstruction")
        yield dict(id=f"{key}-{f}-{actor[0]}", key=key, block=block, game=folder.name,
                   frame=f, row=i, featured=feature, actor=shooter, old=old, new=new,
                   rule=r["rule"], cd=r["cd"], current=r["current"], reload=bool(r["continue"]),
                   oldGate=old_gate, newGate=gate, action=r["action"], changed=bool(r["changed"]),
                   sent=sent, packet=f + 3 if sent else None, shot=shot, hit=hit,
                   death=end.get("frame"), killer=end.get("attacker") or None,
                   oldDeath=old_end.get("frame"), oldKiller=old_end.get("attacker") or None,
                   damage=damage, excess=excess, fight=fight.get("fight"),
                   category=fight.get("category"), net=fight.get("net"),
                   bullets=bullets, candidates=units, encoded=a["encoded"] == "True")


def build(session):
    stats = Counter()
    picks = []
    source = session / "ten30b/output/逐局结果.csv"
    require(digest(source) == read(source.parent / "manifest.json")["sha256"][source.name],
            "merged trial digest")
    with source.open(encoding="utf-8-sig", newline="") as stream:
        games = list(csv.DictReader(stream))
    require(len(games) == 360 and len({z["局号"] for z in games}) == 360, "trial size")
    pairs = defaultdict(dict)
    for z in games:
        arm, b, name = z["代码"], z["配对组"], z["局号"]
        if arm not in ("J", "V"):
            continue
        require(re.fullmatch(r"t[bc]-[0-9]{3}", b) and
                re.fullmatch(f"pilot-{b}-{arm}-[0-9]{{3}}", name), "game key")
        folder = session.parent / ("mx30-" + b) / "games" / name
        batch = "ten30" if b.startswith("tc") else "ten30b"
        idx = read(session / batch / "index" / (b + "-" + arm + ".json"))
        rs = folder / "replay-status.json"
        require(idx["game"] == name and digest(rs) == idx["evidence"]["replay-status.json"],
                "trial receipt")
        seal = read(rs)["artifacts"]
        checked = ["views.raw", "decisions.jsonl", "match.json", "account.json"]
        if arm == "V" and idx["opportunities"]:
            checked.extend(["evidence.jsonl.gz", "target_audit.csv", "orders.jsonl.gz",
                            "timeline.events.gz", "contacts.csv.gz", "events.jsonl.gz",
                            "engagements.jsonl.gz"])
        require(all(digest(folder / k) == seal[k] for k in checked), "sealed source " + name)
        m = read(folder / "match.json")
        require(m["arm"] == arm and m["variant"] == (15 if arm == "V" else 5)
                and m["seed"] == int(z["种子"]), "arm identity")
        pairs[b][arm] = [m[k] for k in ("seed", "host", "opponent", "map", "planned", "weights")]
        diffs = decisions(folder, arm, stats)
        picks.extend(export_game(folder, b, diffs))
    require(len(pairs) == 120 and all(t["V"] == t["J"] for t in pairs.values()), "matched trials")
    require(len({p["id"] for p in picks}) == len(picks), "duplicate pick")
    require({(p["block"], p["frame"], p["actor"]["id"]) for p in picks if p["featured"]}
            == FEATURED, "featured moments")
    stats.update(differences=len(picks), differenceGames=len({p["key"] for p in picks}),
                 kept=sum(not p["sent"] for p in picks), hits=sum(p["hit"] is not None for p in picks))
    for k in ("sent", "changed", "encoded", "featured"):
        stats[k] = sum(p[k] for p in picks)
    require((stats["jPoints"], stats["vPoints"], len(picks), stats["differenceGames"],
             stats["sent"], stats["changed"], stats["featured"]) ==
            (3916, 3726, 291, 58, 192, 82, 5), "unexpected selection totals")
    return dict(stats=dict(stats), picks=picks)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--session", type=Path, default=DEFAULT)
    parser.add_argument("--check", action="store_true", help="rebuild in memory and compare")
    args = parser.parse_args()
    doc = build(args.session.resolve())
    buf = json.dumps(doc, allow_nan=False, separators=(",", ":")).encode("ascii") + b"\n"
    if args.check:
        require(OUT.read_bytes() == buf, "picks.json differs")
    else:
        OUT.parent.mkdir(exist_ok=True, parents=True)
        OUT.write_bytes(buf)
    print(doc["stats"], len(buf), "bytes")


if __name__ == "__main__":
    main()

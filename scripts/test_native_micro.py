"""Check the public native A/V replay set independently of the lab scripts."""

import hashlib
import json
import os
from collections import Counter
from pathlib import Path
import runpy
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[1]
ROOM = ROOT / "site/field-micro"
BASE = ROOM / "native-data"
VALIDATOR = ROOT / "build" / ("validate-replay.exe" if os.name == "nt" else "validate-replay")
# Independently pin both arms of each unscored illustration.
# Opponent, map, seed, host, spawn, replica, replay slot.
BLOCKS = {
    "tb-031": ("Locutus", "Benzene", 630025871, True, 0, 3, 1),
    "tc-022": ("Steamhammer", "Benzene", 1010934642, False, 0, 2, 1),
    "hs-003": ("BananaBrain", "Destination", 2070253105, True, 0, 1, 0),
}
ORDER = [block + "-" + arm for block in BLOCKS for arm in "AV"]
COST = {61: 325, 65: 100, 66: 225, 67: 350, 68: 700, 83: 400}


def published(path):
    data = path.read_bytes()
    if b"\\" in data or b"/" in data:
        raise AssertionError("Private paths or escapes in " + path.name)
    return json.loads(data)


class NativeMicroTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.games = published(BASE / "index.json")["games"]
        cls.archive = {b["id"]: b for b in published(ROOM / "data/index.json")}

    def test_paired_rerun_conditions(self):
        self.assertEqual([g["id"] for g in self.games], ORDER)
        self.assertEqual(len({g["sha256"] for g in self.games}), len(ORDER))
        self.assertEqual(set(BASE.glob("*.rep")), {BASE / (k + ".rep") for k in ORDER})
        self.assertEqual(set(BASE.glob("*.json")), {BASE / (k + ".json") for k in ORDER + ["index"]})
        for g in self.games:
            key = g["id"]
            self.assertEqual((g["block"], g["arm"]), (key[:-2], key[-1]))
            fields = ("opponent", "map", "seed", "host", "spawn", "replica", "side")
            self.assertEqual(tuple(g[k] for k in fields), BLOCKS[g["block"]], key)
            if g["block"] in self.archive:
                original = self.archive[g["block"]]
                for field in fields[:-1]:
                    self.assertEqual(g[field], original[field], (key, field))
            # Hand-picked outcomes are for illustration only. The original
            # experiment is checked separately, including every loss.
            self.assertEqual(g["outcome"], "win" if g["arm"] == "V" else "loss")
            self.assertIs(g["win"], g["outcome"] == "win")
            if g["arm"] == "V":
                self.assertGreater(g["agree"], 0, key)
                self.assertGreater(g["changes"], 0, key)
            self.assertEqual(g["rep"], key + ".rep")
            self.assertEqual(g["data"], key + ".json")

    def test_public_gallery_only_contains_native_matches(self):
        gallery = ROOT / "dist/field-micro"
        if not gallery.is_dir():
            self.skipTest("Build the website to verify its published files")
        self.assertEqual({p.name for p in gallery.iterdir()}, {
            "index.html", "compare.css", "compare.js", "native.js", "native-data", "archive.html"
        })
        self.assertEqual({p.stem for p in (gallery / "native-data").glob("*.rep")}, set(ORDER))
        self.assertIn("location.replace(", (gallery / "archive.html").read_text(encoding="utf8"))
        for name in ("index.html", "compare.js"):
            source = (gallery / name).read_text(encoding="utf8")
            for old in ["archive.html", "./data/index.json", "field.js", "battle.js", "field.css"]:
                self.assertNotIn(old, source)

    def test_original_experiment_is_separate(self):
        self.assertEqual(len(self.archive), 120)
        for arm, wins, fights, per_fight, per_game in [
            ("A", 71, 501, -24.5, -102.3), ("V", 77, 527, 56.5, 248.1)
        ]:
            games = [b["games"][arm] for b in self.archive.values()]
            self.assertEqual(sum(g["win"] for g in games), wins)
            self.assertEqual(sum(g["battles"] for g in games), fights)
            net = sum(g["net"] for g in games)
            self.assertEqual(round(net / fights, 1), per_fight)
            self.assertEqual(round(net / len(games), 1), per_game)

    def test_opponent_leave_frames(self):
        departures = {g["id"]: g["opponent_left"] for g in self.games if "opponent_left" in g}
        self.assertEqual(departures, {"tb-031-V": 16598, "tc-022-V": 19380, "hs-003-V": 37442})
        for g in self.games:
            if g["id"] in departures:
                self.assertTrue(g["win"])
                self.assertTrue(0 <= g["end"] - g["opponent_left"] <= 33)

    def test_last_building_before_departure(self):
        destroyed = [g for g in self.games if "last_building" in g]
        self.assertEqual([g["opponent"] for g in destroyed], ["Steamhammer"])
        m = destroyed[0]
        self.assertTrue(m["win"])
        self.assertLess(m["last_building"], m.get("opponent_left", m["end"] + 1))
        losses = [x for x in published(BASE / m["data"])["deaths"]
                  if x["side"] == 1 and x["category"] in ("building", "static")]
        self.assertEqual(losses[-1]["frame"], m["last_building"])

    def test_native_bytes_and_header(self):
        for g in self.games:
            with self.subTest(game=g["id"]):
                self.assertIn(g["id"], ORDER)
                path = BASE / (g["id"] + ".rep")
                raw = path.read_bytes()
                self.assertEqual(len(raw), g["bytes"])
                self.assertEqual(hashlib.sha256(raw).hexdigest(), g["sha256"])
                self.assertEqual(raw[:16], bytes.fromhex("a77e7e2b010000000400000072655253"))
                self.assertGreater(len(raw), 1024)
                # Pages CI builds this repository's own validator before unittest discovery.
                # A standalone checkout still checks the magic, size and sealed digest.
                if VALIDATOR.is_file():
                    res = subprocess.run([str(VALIDATOR), str(path)], check=True, timeout=30,
                                         capture_output=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                    info = json.loads(res.stdout)
                    self.assertTrue(info["structure_valid"])
                    self.assertEqual(info["frames"], g["end"])
                    self.assertEqual({q["slot"]: q["name"] for q in info["players"]},
                                     {g["side"]: "ModelBot", 1 - g["side"]: g["opponent"]})

    def test_replay_timing_camera_and_death_ledger(self):
        for m in self.games:
            with self.subTest(game=m["id"]):
                self.assertIn(m["id"], ORDER)
                path = BASE / (m["id"] + ".json")
                self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), m["data_sha256"])
                g = published(path)
                for k in ("id", "end", "side", "tiles", "focus"):
                    self.assertEqual(g[k], m[k])
                self.assertEqual(g["tiles"], self.archive_tiles(m["map"]))
                self.assertTrue(g["camera"])
                prev = -1
                for f, x, y in g["camera"]:
                    self.assertTrue(prev < f <= g["end"])
                    self.within(g, x, y)
                    prev = f
                self.ledger(m, g)
                self.changes(m, g)

    def test_command_sequence_and_inclusive_end(self):
        mod = runpy.run_path(str(ROOT / "scripts/field-micro/export_native.py"))
        windows = mod["command_windows"]
        attack = dict(id=7, uid=2100, frame=100, seq=2, source="network", target=99)
        before = dict(attack, seq=1, source="cpp")
        repeat = dict(attack, seq=4, source="cpp", frame=116)
        concurrent = dict(attack, id=8, uid=2101, seq=3)
        # Even a repeat of the same target is a new command. An earlier
        # order in the same frame and a different actor must not cut it short.
        rows = windows([repeat, concurrent, attack, before], 200)
        self.assertEqual(rows[100, 7], (attack, 114))  # replay frames 99..114
        self.assertEqual(rows[100, 8], (concurrent, 199))
        self.assertEqual(windows([attack, repeat], 110)[100, 7], (attack, 109))
        self.assertEqual(windows([attack, repeat], 200, {(116, 7)})[116, 7], (repeat, 199))
        with self.assertRaisesRegex(ValueError, "empty command window"):
            windows([attack, dict(repeat, frame=100)], 200)
        with self.assertRaisesRegex(ValueError, "ambiguous actor identity"):
            windows([attack, dict(repeat, uid=2101)], 200)

    def test_observed_highlight_windows(self):
        # Independent reference from accepted engine commands, not inferred
        # from shots, which may land after the attacker has begun to move.
        expected = {
            "tb-031-V": {16: 17, 24: 4, 29: 1, 32: 4, 38: 1, 62: 1, 64: 2, 72: 1},
            "tc-022-V": {5: 1, 16: 9, 24: 1},
            "hs-003-V": {13: 2, 16: 39, 22: 1, 24: 4, 32: 2, 40: 1, 56: 1, 63: 1, 64: 1, 72: 1},
        }
        windows = {}
        for key, counts in expected.items():
            changes = published(BASE / (key + ".json"))["changes"]
            self.assertEqual(Counter(c["until"] - c["frame"] + 1 for c in changes), counts)
            windows.update({(key, c["frame"], c["actor"]["uid"]): c["until"] for c in changes})
        self.assertEqual(len(windows), 95)
        # Same start and new target, two actors, two different cutoffs.
        self.assertEqual(windows["tb-031-V", 10311, 3547], 10334)
        self.assertEqual(windows["tb-031-V", 10311, 3555], 10326)
        self.assertEqual(windows["hs-003-V", 22231, 11697], 22243)  # actor dies
        self.assertEqual(windows["tb-031-V", 12111, 3533], 12126)  # same-target reissue

    def test_all_v5_decisions(self):
        # Columns are changed attack, same attack, hold agreeing with the
        # C++ proposal, hold disagreeing with the C++ proposal.
        expected = {
            "tb-031-V": (31, 27, 20, 15),
            "tc-022-V": (11, 2, 5, 6),
            "hs-003-V": (53, 61, 80, 19),
        }
        overlaps = Counter()
        for meta in self.games:
            game = published(BASE / meta["data"])
            if meta["arm"] == "A":
                self.assertNotIn("extra", game)
                self.assertNotIn("agree", meta)
                continue
            changes, extra = game["changes"], game["extra"]
            self.assertTrue(all("hold" not in c and c["old"] for c in changes))
            for c in extra:
                self.assertEqual(set(c), {"frame", "until", "actor", "old", "new", "hold"})
                self.assertIs(type(c["hold"]), bool)
                if not c["hold"]:
                    self.assertIsNone(c["old"])
            counts = Counter((c["old"] is None, c["hold"]) for c in extra)
            self.assertEqual((len(changes), counts[True, False], counts[True, True], counts[False, True]),
                             expected[meta["id"]])
            self.assertEqual(meta["agree"], counts[True, False] + counts[True, True])
            self.assertEqual(meta["opportunities"], len(changes) + len(extra))
            # Holds may refresh the display. They must not change the
            # existing command's target, generate a shot or renew its expiry.
            last = {}
            for c in sorted(changes + extra, key=lambda c: c["frame"]):
                uid = c["actor"]["uid"]
                prev = last.get(uid)
                if prev and c["frame"] <= prev["until"]:
                    self.assertIs(c.get("hold"), True)
                    self.assertEqual(prev["new"]["uid"], c["new"]["uid"])
                    self.assertEqual(prev["until"], c["until"])
                    overlaps["changed" if "hold" not in prev else "other"] += 1
                last[uid] = c
        self.assertEqual(overlaps, {"other": 70, "changed": 7})

    @staticmethod
    def archive_tiles(name):
        return json.loads((ROOM / "data/maps" / (name.lower() + ".json")).read_bytes())["tiles"]

    def within(self, g, x, y):
        self.assertTrue(0 <= x < g["tiles"][0] * 32 and 0 <= y < g["tiles"][1] * 32, (x, y))

    def ledger(self, meta, g):
        fights = {e["fight"]: e for e in g["fights"]}
        self.assertEqual(len(fights), len(g["fights"]))
        self.assertTrue(fights)
        army = [e for e in fights.values() if e["category"] == "army"]
        self.assertEqual(len(army), meta["battles"])
        sums = Counter()
        full = Counter()
        prev = -1
        for d in g["deaths"]:
            self.assertTrue(prev <= d["frame"] <= g["end"])
            prev = d["frame"]
            side, k = d["side"], d["fight"]
            self.assertIn(side, (0, 1))
            self.within(g, d["x"], d["y"])
            scored = bool(k and fights[k]["category"] == "army" and d["category"] == "army")
            self.assertIs(d["scored"], scored)
            if k:
                self.assertTrue(fights[k]["start"] <= prev <= fights[k]["end"])
            if d["category"] == "army":
                self.assertEqual(d["cost"], COST[d["type"]])
                sums[k, side] += d["cost"]
                if scored:
                    full[side] += d["cost"]
        for k, e in fights.items():
            self.assertTrue(0 <= e["start"] <= e["frame"] <= e["end"] <= g["end"])
            self.within(g, e["x"], e["y"])
            self.assertEqual((e["own_loss"], e["enemy_loss"], e["net"]),
                             (sums[k, 0], sums[k, 1], sums[k, 1] - sums[k, 0]))
        self.assertEqual((meta["own_loss"], meta["enemy_loss"], meta["net"]),
                         (full[0], full[1], full[1] - full[0]))
        key = max(army or g["fights"], key=lambda e: (
            e["own_loss"] + e["enemy_loss"], e["end"] - e["start"], -e["start"]))
        self.assertEqual(key["fight"], g["focus"]["fight"])
        for name in ("start", "end", "frame", "x", "y", "category"):
            self.assertEqual(g["focus"][name], key[name])

    def changes(self, meta, g):
        self.assertEqual(len(g["changes"]), meta["changes"])
        self.assertLessEqual(meta["changes"], meta["opportunities"])
        if meta["arm"] == "A":
            self.assertFalse(g["changes"])
        deaths = {(d["uid"], d["frame"]): d for d in g["deaths"]}
        seen = set()
        roles, samples = {}, {}
        for c in g["changes"]:
            f = c["frame"]
            self.assertEqual(c["packet"], f + 3)
            if c["shot"] is not None:
                self.assertTrue(f + 3 <= c["shot"] <= g["end"])
            if c["hit"] is not None:
                self.assertTrue(c["shot"] <= c["hit"] <= min(g["end"], c["shot"] + 32))
                self.assertGreaterEqual(min(c["damage"], c["excess"]), 0)
            else:
                self.assertEqual((c["damage"], c["excess"]), (0, 0))
        for rows in (g["changes"], g.get("extra", [])):
            self.assertEqual(rows, sorted(rows, key=lambda c: (c["frame"], c["actor"]["uid"])))
        for c in g["changes"] + g.get("extra", []):
            f, until = c["frame"], c["until"]
            self.assertIs(type(until), int)
            self.assertTrue(0 <= f <= until < g["end"])
            event = (f, c["actor"]["uid"])
            self.assertNotIn(event, seen)
            seen.add(event)
            self.assertEqual(c["actor"]["type"], 66)
            if c["old"] is not None:
                self.assertNotEqual(c["old"]["uid"], c["new"]["uid"])
            for k in ("actor", "old", "new"):
                u = c[k]
                if k == "old" and u is None:
                    continue
                role = (int(k != "actor"), u["type"], u["id"])
                self.assertEqual(roles.setdefault(u["uid"], role), role)
                pts = u["points"]
                self.assertEqual(len(pts) % 3, 0)
                self.assertEqual(pts[:3], [f, u["x"], u["y"]])
                self.assertEqual(pts[::3], sorted(set(pts[::3])))
                needed = f if k == "old" else until
                self.assertLessEqual(needed, pts[-3])
                self.assertLessEqual(pts[-3], min(g["end"], max(f + 48, needed + 5)))
                for start, stop in zip(pts[::3], pts[3::3]):
                    if start < needed:
                        self.assertLessEqual(stop - start, 6)
                if u["death"] is not None:
                    self.assertIn((u["uid"], u["death"]), deaths)
                    d = deaths[u["uid"], u["death"]]
                    self.assertEqual(role[:2], (d["side"], d["type"]))
                    if k != "old":
                        self.assertLess(until, u["death"])
                    self.assertLessEqual(pts[-3], u["death"])
                for frame, x, y in zip(pts[::3], pts[1::3], pts[2::3]):
                    self.assertEqual(samples.setdefault((u["uid"], frame), (x, y)), (x, y))
                    self.within(g, x, y)


if __name__ == "__main__":
    unittest.main()

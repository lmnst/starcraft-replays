"""Integrity checks for the frozen, public field-micro dataset. No lab checkout required."""

import gzip
import json
import re
import unittest
from collections import Counter, defaultdict
from pathlib import Path


SITE = Path(__file__).resolve().parents[1] / "site" / "field-micro"
DATA = SITE / "data"
MAPS = {"Benzene": [128, 112], "Destination": [96, 128], "HeartbreakRidge": [128, 96]}
BOTS = ("PurpleWave McRave BananaBrain Steamhammer Stardust Locutus tscmoo "
        "HladHammer PylonPuller Skynet").split()
# All combat unit types appearing in the scored engagements of this PvP release.
# Probes, transports, observers, buildings and static-defense fights are excluded.
COST = {61: 325, 65: 100, 66: 225, 67: 350, 68: 700, 83: 400}
# Totals from the two audited rounds, in A, J, V order. Win count, net, changed orders.
TOTALS = {
    1: [(35, -7225, 0), (38, 3350, 917), (39, 12525, 444)],
    2: [(36, -5050, 0), (34, -17200, 590), (38, 17250, 750)],
}
# Game, frame -> live actor, old and new targets, shot, hit, new target's death, killer UID.
FEATURED = {
    ("tb-031-V", 21952): (310, 411, 403, 21972, 21983, 21983, 5586),
    ("tc-018-V", 14320): (294, 316, 287, 14331, 14342, 14342, 7677),
    ("tc-029-V", 9400): (246, 182, 213, 9420, None, 9430, 3506),
    ("tc-029-V", 9408): (244, 182, 213, 9419, 9430, 9430, 3506),
    ("tb-059-V", 14872): (307, 216, 228, None, None, 14876, 7633),
}
PRIVATE = re.compile(
    r"(?i)(?:file:/|(?<![a-z])[a-z]:[\\/]|\\\\[^\\/\s]+\\|"
    r"/(?:users|home|private|mnt|tmp|var|opt|root|srv|volumes|pfs)/|StarCraft_llmteam)"
)


def bad_number(value):
    raise ValueError(f"Invalid JSON number {value}")


def dataset(raw):
    # Index, picks and gameplay payloads use only IDs and numeric data.
    # Forbid path separators including JSON escapes in those three schemas.
    if b"/" in raw or b"\\" in raw:
        raise ValueError("Unexpected path or escape in public match data")
    return json.loads(raw, parse_constant=bad_number)


class FieldMicroTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.index = dataset((DATA / "index.json").read_bytes())
        cls.blocks = {b["id"]: b for b in cls.index}
        doc = dataset((DATA / "picks.json").read_bytes())
        cls.picks, cls.stats = doc["picks"], doc["stats"]
        cls.by_game = defaultdict(list)
        for p in cls.picks:
            cls.by_game[p["key"]].append(p)

    def test_public_files_and_maps(self):
        for path in SITE.rglob("*"):
            if path.suffix in {".html", ".js", ".mjs", ".css", ".json", ".svg", ".txt"}:
                if PRIVATE.search(path.read_text(encoding="utf-8")):
                    self.fail(f"Possible private path in {path.name}")
        for name, dims in MAPS.items():
            m = json.loads((DATA / "maps" / (name.lower() + ".json")).read_bytes())
            self.assertEqual((m["map"].replace(" ", ""), m["tiles"]), (name, dims))
            self.assertEqual(len(m["terrain"]), dims[0] * dims[1])

    def test_paired_catalog(self):
        self.assertEqual(len(self.index), 120)
        self.assertEqual(len({b["seed"] for b in self.index}), 120)
        self.assertEqual(set(self.blocks), {f"t{c}-{i:03}" for c in "cb" for i in range(1, 61)})
        for b in self.index:
            self.assertEqual(b["round"], 1 if b["id"].startswith("tc") else 2)
            self.assertEqual(set(b["games"]), set("AJV"))
            self.assertEqual(b["retry"], any(g["retry"] for g in b["games"].values()))
            for g in b["games"].values():
                self.assertIs(type(g["win"]), bool)
            other = self.blocks["tb" + b["id"][2:]]
            for k in ("opponent", "map", "host", "spawn", "replica"):
                self.assertEqual(b[k], other[k], (b["id"], k))
        for rnd, reference in TOTALS.items():
            rows = [b for b in self.index if b["round"] == rnd]
            for field in ("host", "spawn"):
                self.assertCountEqual([(b["opponent"], b["map"], b[field]) for b in rows],
                                      [(o, m, s) for o in BOTS for m in MAPS for s in (0, 1)])
            for bot in BOTS:
                self.assertCountEqual([b["replica"] for b in rows if b["opponent"] == bot],
                                      [1, 1, 2, 2, 3, 3])
            totals = [tuple(sum(b["games"][a][k] for b in rows)
                            for k in ("win", "net", "changes")) for a in "AJV"]
            self.assertEqual(totals, reference)

    def test_selected_moments(self):
        self.assertEqual(len(self.picks), 291)
        self.assertEqual(len({p["id"] for p in self.picks}), 291)
        self.assertEqual(len({(p["key"], p["row"]) for p in self.picks}), 291)
        self.assertEqual(len(self.by_game), 58)
        expected = dict(jPoints=3916, vPoints=3726, filteredGames=75, filteredPoints=2407,
                        differenceGames=58, differences=291, sent=192, changed=82, kept=99,
                        hits=119, encoded=286, featured=5)
        for k, value in expected.items():
            self.assertEqual(self.stats[k], value, k)
        for k in ("sent", "changed", "featured", "encoded"):
            self.assertEqual(sum(p[k] for p in self.picks), self.stats[k])
        self.assertEqual(sum(p["hit"] is not None for p in self.picks), self.stats["hits"])
        featured = {}
        for p in self.picks:
            with self.subTest(pick=p["id"]):
                self.assertIn(p["block"], self.blocks)
                self.assertEqual(p["key"], p["block"] + "-V")
                self.assertRegex(p["game"], rf'^pilot-{p["key"]}-[0-9]{{3}}$')
                self.assertEqual(p["id"], f'{p["key"]}-{p["frame"]}-{p["actor"]["id"]}')
                self.assertNotEqual(p["old"]["uid"], p["new"]["uid"])
                self.check_selection(p)
                if p["featured"]:
                    self.assertTrue(p["encoded"])
                    self.assertFalse(self.blocks[p["block"]]["retry"])
                    featured[p["key"], p["frame"]] = (
                        p["actor"]["id"], p["old"]["id"], p["new"]["id"],
                        p["shot"], p["hit"], p["death"], p["killer"])
        self.assertEqual(featured, FEATURED)

    def check_selection(self, p):
        candidates = p["candidates"]
        counts = Counter()
        for bullet in p["bullets"]:
            k = bullet["slot"]
            active = bullet["timer"] > 0 and (bullet["x"], bullet["y"]) != (bullet["tx"], bullet["ty"])
            self.assertIs(bullet["active"], active)
            for field in ("id", "uid"):
                self.assertEqual(bullet[field], candidates[k][field])
            counts["old", k] += 1
            counts["new", k] += active
        self.assertTrue(any(not b["active"] for b in p["bullets"]))
        for mode in ("old", "new"):
            for k, u in enumerate(candidates):
                self.assertEqual(u["slot"], k)
                self.assertEqual(u["nominal"], {65: 8, 66: 18}[u["type"]])
                self.assertEqual(u[mode + "Air"], counts[mode, k])
                self.assertEqual(u[mode + "Remain"], u["hp"] + u["shield"] -
                                 (u["reserved"] + counts[mode, k]) * u["nominal"])
            self.assertEqual(p[mode], candidates[p[mode]["slot"]])
            valid = [u for u in candidates if u[mode + "Remain"] > 0]
            gate = p[mode + "Gate"]
            if gate == "fallback":
                self.assertFalse(valid)
                self.assertEqual(p[mode]["id"], p["rule"])
            elif gate in ("rank", "reload"):
                self.assertEqual(p[mode], max(valid, key=lambda u: u["prob"]))
            else:
                self.assertIn(gate, ("hold", "threshold"))
                self.assertEqual(p[mode]["id"], p["current"])

    def test_all_game_files(self):
        # Decode each gzip once. Never materialize the whole archive in memory.
        expected = {f"{b}-{arm}.json.gz" for b in self.blocks for arm in "AJV"}
        self.assertEqual({p.name for p in (DATA / "games").glob("*.json.gz")}, expected)
        for b in self.index:
            for arm in "AJV":
                key = b["id"] + "-" + arm
                with self.subTest(game=key):
                    meta = b["games"][arm]
                    path = DATA / "games" / (key + ".json.gz")
                    g = dataset(gzip.decompress(path.read_bytes()))
                    self.assertEqual((g["id"], g["map"], g["tiles"], g["end"]),
                                     (key, b["map"], MAPS[b["map"]], meta["end"]))
                    self.assertEqual(len(g["changes"]), meta["changes"])
                    self.assertTrue(g["units"])
                    self.check_ledger(g, meta)
                    if key in self.by_game:
                        self.check_trace(g, self.by_game[key])

    def check_ledger(self, g, meta):
        army = {e["fight"]: e for e in g["fights"] if e["category"] == "army"}
        self.assertEqual(len(army), meta["battles"])
        losses = Counter()
        for frame, _, _, _, cost, fight, side, kind in g["deaths"]:
            if fight in army and kind in COST:
                self.assertEqual(cost, COST[kind])
                self.assertIn(side, (0, 1))
                self.assertTrue(army[fight]["start"] <= frame <= army[fight]["end"])
                losses[fight, side] += COST[kind]
        for n, e in army.items():
            self.assertEqual(e["own_loss"], losses[n, 0])
            self.assertEqual(e["enemy_loss"], losses[n, 1])
            self.assertEqual(e["net"], losses[n, 1] - losses[n, 0])
        self.assertEqual(sum(e["net"] for e in army.values()), meta["net"])

    def check_trace(self, g, picks):
        # UIDs can have several track segments. Resolve the one covering this frame.
        tracks = defaultdict(list)
        for uid, side, kind, start, end, *_ in g["units"]:
            tracks[uid].append((start, end, side, kind))
        shots = {tuple(z[:3]) for z in g["shots"]}
        hits = {(z[0], z[1], z[2], z[5]) for z in g["hits"]}
        deaths = {(z[0], z[1]): z[5] for z in g["deaths"]}
        orders = {(z[0], z[1]): (z[3], z[6]) for z in g["orders"] if z[2] == 1}
        changes = {(z[0], z[1]): z[3] for z in g["changes"]}
        fights = {e["fight"]: e for e in g["fights"]}
        for p in picks:
            frame, actor, target = p["frame"], p["actor"]["uid"], p["new"]["uid"]
            self.assertTrue(0 < frame <= g["end"])
            for field in ("actor", "old", "new"):
                u = p[field]
                self.assertTrue(any(a <= frame <= b and side == int(field != "actor") and k == u["type"]
                                    for a, b, side, k in tracks[u["uid"]]), p["id"])
            self.assertEqual(p["sent"], p["action"] == "accepted")
            self.assertEqual(p["packet"], frame + 3 if p["sent"] else None)
            self.assertEqual(p["changed"], (frame, actor) in changes)
            if p["sent"]:
                self.assertEqual(orders[frame, actor], (target, int(p["changed"])))
            else:
                self.assertEqual(p["action"], "keep")
                self.assertNotIn((frame, actor), orders)
            if p["changed"]:
                self.assertEqual(changes[frame, actor], target)
            if p["shot"] is not None:
                self.assertIn((p["shot"], actor, target), shots)
            if p["hit"] is not None:
                self.assertTrue(p["shot"] <= p["hit"] <= p["shot"] + 32)
                self.assertIn((p["hit"], actor, target, p["damage"]), hits)
            if p["death"] is not None:
                self.assertEqual(deaths[p["death"], target], p["fight"])
                fight = fights[p["fight"]]
                self.assertEqual((p["category"], p["net"]), (fight["category"], fight["net"]))
            if p["oldDeath"] is not None:
                self.assertIn((p["oldDeath"], p["old"]["uid"]), deaths)


if __name__ == "__main__":
    unittest.main()

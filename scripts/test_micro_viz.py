"""Stdlib-only integrity checks for site/micro-viz/ (runs inside GitHub Pages CI)."""

import gzip
import json
import math
from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]
PAGE = ROOT / "site" / "micro-viz"
DATA = PAGE / "data"


def _assert_finite(obj, where: str) -> None:
    if isinstance(obj, float):
        if not math.isfinite(obj):
            raise AssertionError(f"Non-finite float at {where}: {obj!r}")
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            _assert_finite(item, f"{where}[{i}]")
    elif isinstance(obj, dict):
        for k, v in obj.items():
            _assert_finite(v, f"{where}.{k}")


class MicroVizSiteTests(unittest.TestCase):
    def test_frontend_dom_ids_and_relative_urls(self):
        html = (PAGE / "index.html").read_text(encoding="utf-8")
        js = (PAGE / "app.js").read_text(encoding="utf-8")
        html_ids = set(re.findall(r'\bid="([^"]+)"', html))
        used_ids = set(re.findall(r"\$\('([^']+)'\)", js))
        self.assertEqual(sorted(used_ids - html_ids), [])

        # Must stay subpath-safe for https://<user>.github.io/<repo>/micro-viz/
        self.assertNotIn("'/data/", js)
        self.assertNotIn("'/viewer/", js)
        self.assertNotIn("'/api/health'", js)
        self.assertIn("DecompressionStream", js)

    def test_manifest_and_exported_bundles(self):
        manifest_path = DATA / "manifest.json"
        self.assertTrue(manifest_path.is_file(), "Missing site/micro-viz/data/manifest.json")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(manifest.get("schema_version"), "pluto_viz_v1")
        items = manifest.get("items", [])
        self.assertIsInstance(items, list)
        seen_ids = set()
        data_root = DATA.resolve()

        for entry in items:
            vid = entry["id"]
            self.assertNotIn(vid, seen_ids, f"Duplicate micro-viz id: {vid}")
            seen_ids.add(vid)

            viz_path = (DATA / entry["viz_file"]).resolve()
            self.assertTrue(viz_path.is_relative_to(data_root), f"Path escape: {entry['viz_file']}")
            self.assertTrue(viz_path.is_file(), f"Missing bundle: {viz_path}")
            self.assertEqual(viz_path.stat().st_size, entry["viz_bytes"])

            raw_gz = viz_path.read_bytes()
            if viz_path.suffix == ".gz":
                self.assertEqual(raw_gz[:2], b"\x1f\x8b", f"Invalid gzip header: {viz_path.name}")
                payload = gzip.decompress(raw_gz)
            else:
                payload = raw_gz
            bundle = json.loads(payload.decode("utf-8"))

            self.assertEqual(bundle["schema_version"], "pluto_viz_v1")
            meta = bundle["meta"]
            self.assertEqual(meta["id"], vid)
            stride = meta["unit_stride"]
            self.assertEqual(stride, 18)
            self.assertEqual(len(meta["unit_fields"]), 18)
            self.assertEqual(len(bundle["terrain"]), meta["map_tile_w"] * meta["map_tile_h"])
            self.assertEqual(len(bundle["frames"]), len(bundle["units_by_frame"]))
            self.assertEqual(len(bundle["frames"]), len(bundle["flags_by_frame"]))
            for row in bundle["units_by_frame"]:
                self.assertEqual(len(row) % stride, 0)
            _assert_finite(bundle.get("army_val_curve", []), f"{vid}.army_val_curve")
            _assert_finite(bundle.get("win_curve", {}), f"{vid}.win_curve")

            if entry.get("replay_file"):
                rep_path = (DATA / entry["replay_file"]).resolve()
                self.assertTrue(rep_path.is_relative_to(data_root), f"Replay escape: {entry['replay_file']}")
                self.assertTrue(rep_path.is_file(), f"Missing replay: {rep_path}")
                self.assertGreater(rep_path.stat().st_size, 32)


if __name__ == "__main__":
    unittest.main()

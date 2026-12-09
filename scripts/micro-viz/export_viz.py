"""Export compact interactive replay visualization bundles (.viz.json.gz)
from Pluto-distill .npz files, raw Brood War 1.16.1 .rep files, and optional
C++ runtime sidecar control logs (NN vs Code per-unit attribution + live flags).

Supports:
  - Pluto vs Pluto extracted .npz (both v1 and Dec-4+ schemas with pluto_steps/pluto_value)
  - Raw .rep files (automatically runs extractor/build/pluto_extractor.exe)
  - Optional --sidecar trace.jsonl for exact runtime ctrl (0=code, 1=nn, 2=nn_aux) and runtime flags
  - Optional --infer-448-owner <0|1> for legacy MicroScorerNet 448px takeover replays
    (explicitly labeled in metadata as radius-inferred, never misrepresented as ground-truth logs)
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import gzip
import json
import math
from pathlib import Path
import shutil
import sys
import tempfile
import time

import numpy as np


SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]
DEFAULT_OUT_DIR = REPO_ROOT / "site" / "micro-viz" / "data"
DEFAULT_MPQ_DIR = REPO_ROOT / "site" / "game-data"
_EXT_NAME = "pluto_extractor.exe" if sys.platform == "win32" else "pluto_extractor"
DEFAULT_EXTRACTOR = SCRIPT_DIR / "extractor" / "build" / _EXT_NAME

# Reuse exact dtypes & helpers from sibling extract_dataset.py
sys.path.insert(0, str(SCRIPT_DIR))
import extract_dataset as ed

SCHEMA_VERSION = "pluto_viz_v1"

# v2 controlled ground combat unit IDs (Zealot, Dragoon, Dark Templar, Archon)
CONTROLLED_GROUND_IDS = frozenset({65, 66, 61, 68})

UNIT_NAMES = {
    60: "Corsair",
    61: "Dark Templar",
    63: "Dark Archon",
    64: "Probe",
    65: "Zealot",
    66: "Dragoon",
    67: "High Templar",
    68: "Archon",
    69: "Shuttle",
    70: "Scout",
    71: "Arbiter",
    72: "Carrier",
    83: "Reaver",
    84: "Observer",
    154: "Nexus",
    155: "Robotics Facility",
    156: "Pylon",
    157: "Assimilator",
    159: "Observatory",
    160: "Gateway",
    162: "Photon Cannon",
    163: "Citadel of Adun",
    164: "Cybernetics Core",
    165: "Templar Archives",
    166: "Forge",
    167: "Stargate",
    169: "Fleet Beacon",
    170: "Arbiter Tribunal",
    171: "Robotics Support Bay",
    172: "Shield Battery",
}

# Approximate building footprints in build tiles (w, h) for clean 2D tactical rendering
BUILDING_TILE_SIZES = {
    154: (4, 3),  # Nexus
    155: (3, 2),  # Robo
    156: (2, 2),  # Pylon
    157: (4, 2),  # Assimilator
    159: (3, 2),  # Observatory
    160: (4, 3),  # Gateway
    162: (2, 2),  # Photon Cannon
    163: (3, 2),  # Citadel
    164: (3, 2),  # Core
    165: (3, 2),  # Archives
    166: (3, 2),  # Forge
    167: (4, 3),  # Stargate
    169: (3, 2),  # Fleet Beacon
    170: (3, 2),  # Arbiter Tribunal
    171: (3, 2),  # Support Bay
    172: (3, 2),  # Shield Battery
}

ACT_NAME_TO_KIND = {
    "none": 0, "idle": 0,
    "mv": 1, "move": 1, "follow": 1,
    "atk": 2, "attack": 2, "attack_unit": 2,
    "amv": 3, "attack_move": 3,
    "hold": 4, "stay": 4,
    "stop": 5,
    "patrol": 6,
    "spell": 7, "other": 7,
}

CTRL_NAME_TO_ID = {
    "code": 0, "macro": 0, "script": 0,
    "nn": 1, "neural": 1, "pluto": 1,
    "nn_aux": 2, "aux": 2,
}


def load_sidecar_jsonl(path: Path) -> dict[tuple[int, int], dict]:
    """Load runtime per-frame control sidecar JSONL.

    Accepted line format:
      {
        "frame": 4800,
        "owner": 0,                 # optional, defaults to 0
        "flag": [1420, 3100],       # optional [x, y] runtime rally/flag
        "units": [
          [uid, ctrl, kind, tx, ty, tuid],
          # OR dict form:
          {"id": 1512, "ctrl": "nn", "act": "atk", "tx": 1290, "ty": 3433, "tgt": 1505}
        ]
      }
    Returns mapping (frame, owner) -> {"flag": [x, y] | None, "units": {uid: (ctrl, kind, tx, ty, tuid)}}.
    """
    records: dict[tuple[int, int], dict] = {}
    with path.open("r", encoding="utf-8") as f:
        for raw in f:
            s = raw.strip()
            if not s:
                continue
            row = json.loads(s)
            frame = int(row["frame"])
            owner = int(row.get("owner", 0))
            flag = row.get("flag")
            if flag is not None and len(flag) >= 2:
                flag = [int(round(flag[0])), int(round(flag[1]))]
            else:
                flag = None
            umap: dict[int, tuple[int, int, int, int, int]] = {}
            for item in row.get("units", []):
                if isinstance(item, (list, tuple)) and len(item) >= 2:
                    uid = int(item[0])
                    ctrl = int(item[1]) if isinstance(item[1], (int, float)) else CTRL_NAME_TO_ID.get(str(item[1]).lower(), 0)
                    kind = int(item[2]) if len(item) > 2 else -1
                    tx = int(item[3]) if len(item) > 3 else -1
                    ty = int(item[4]) if len(item) > 4 else -1
                    tuid = int(item[5]) if len(item) > 5 else -1
                    umap[uid] = (ctrl, kind, tx, ty, tuid)
                elif isinstance(item, dict):
                    uid = int(item["id"])
                    raw_c = item.get("ctrl", 0)
                    ctrl = int(raw_c) if isinstance(raw_c, (int, float)) else CTRL_NAME_TO_ID.get(str(raw_c).lower(), 0)
                    raw_a = item.get("act", -1)
                    if isinstance(raw_a, (int, float)):
                        kind = int(raw_a)
                    else:
                        kind = ACT_NAME_TO_KIND.get(str(raw_a).lower(), -1)
                    tx = int(item.get("tx", -1))
                    ty = int(item.get("ty", -1))
                    tuid = int(item.get("tgt", -1))
                    umap[uid] = (ctrl, kind, tx, ty, tuid)
            records[(frame, owner)] = {"flag": flag, "units": umap}
    return records


def downsample_walk_grid(walk_grid: np.ndarray) -> tuple[int, int, list[int]]:
    """Downsample 8px walk-tile grid (H*4, W*4) -> 32px build-tile grid (H, W).

    Each build-tile packs:
      bits 0..2: walkable_bucket (0=blocked, 1=25%, 2=50%, 3=75%, 4=100% walkable)
      bits 3..4: dominant ground_height (0=low, 1=mid/ramp, 2=high, 3=very_high)
    """
    wh, ww = walk_grid.shape
    th, tw = wh // 4, ww // 4
    trimmed = walk_grid[: th * 4, : tw * 4].reshape(th, 4, tw, 4).transpose(0, 2, 1, 3)
    walk_cnt = (trimmed & 1).sum(axis=(2, 3))  # 0..16
    walk_bkt = np.rint(walk_cnt * 4.0 / 16.0).astype(np.uint8)
    gh_mean = np.rint(((trimmed >> 1) & 3).mean(axis=(2, 3))).astype(np.uint8)
    packed = (walk_bkt & 7) | ((gh_mean & 3) << 3)
    return tw, th, packed.reshape(-1).tolist()


def build_group_commands(
    cmds: np.ndarray,
    steps: np.ndarray,
    units: np.ndarray,
    owners: list[int],
    frame_stride: int,
) -> list[list]:
    """Group explicit .rep commands into Pluto-style group command events.

    Matches DESIGN_v2.md: Pluto observes at frame 6t and commands land at 6t+4
    (occasionally +5/+6), so we map each command to decision step t = max(0, (f - 4) // 6)
    when commands follow Pluto's mod-6 cadence, or directly by frame bucket otherwise.

    Each output item:
      [decision_frame, cmd_frame, owner, kind, tx, ty, tuid, cx, cy, member_uids, is_own_atk_quirk]
    """
    if len(cmds) == 0:
        return []

    # Detect whether replay has Pluto's 6k+4 cadence (>85% of cmds at frame%6 in {4,5})
    mod6 = cmds["frame"] % 6
    is_pluto_cadence = float(np.mean((mod6 == 4) | (mod6 == 5))) > 0.85

    # Build quick position lookup for unit centroids: (step_frame, owner) -> {uid: (x, y)}
    pos_by_frame: dict[tuple[int, int], dict[int, tuple[int, int]]] = {}
    for s_idx in range(len(steps)):
        fr = int(steps["frame"][s_idx])
        ow = int(steps["owner"][s_idx])
        su = units[steps["unit_row_start"][s_idx]:steps["unit_row_end"][s_idx]]
        own = su[su["is_self"] == 1]
        pos_by_frame[(fr, ow)] = {int(r["unit_id"]): (int(r["x"]), int(r["y"])) for r in own}

    available_frames = sorted(set(int(f) for f in steps["frame"]))
    avail_arr = np.array(available_frames, dtype=np.int32)

    # Group by (decision_frame, owner, kind, tx, ty, tuid)
    buckets: dict[tuple[int, int, int, int, int, int], dict] = {}
    for c in cmds:
        cf = int(c["frame"])
        ow = int(c["owner"])
        if ow not in owners:
            continue
        if is_pluto_cadence:
            df = max(0, ((cf - 4) // 6) * 6)
        else:
            df = (cf // frame_stride) * frame_stride
        kind = int(c["cmd_kind"])
        tx = int(c["target_x"])
        ty = int(c["target_y"])
        tuid = int(c["target_unit_id"])
        tflags = int(c["target_flags"])
        own_quirk = 1 if (kind == 2 and tuid >= 0 and (tflags & 2) == 0) else 0
        key = (df, ow, kind, tx, ty, tuid)
        b = buckets.get(key)
        if b is None:
            b = {"cf": cf, "uids": [], "seen": set(), "quirk": own_quirk}
            buckets[key] = b
        uid = int(c["unit_id"])
        if uid not in b["seen"]:
            b["seen"].add(uid)
            b["uids"].append(uid)

    events: list[list] = []
    for (df, ow, kind, tx, ty, tuid), b in sorted(buckets.items(), key=lambda kv: (kv[0][0], kv[0][1], -len(kv[1]["uids"]))):
        # Snap to nearest extracted step frame for centroid lookup
        idx = int(np.searchsorted(avail_arr, df, side="left"))
        if idx >= len(avail_arr):
            idx = len(avail_arr) - 1
        snap_f = int(avail_arr[idx])
        pmap = pos_by_frame.get((snap_f, ow), {})
        xs, ys = [], []
        for u in b["uids"]:
            p = pmap.get(u)
            if p is not None:
                xs.append(p[0])
                ys.append(p[1])
        cx = int(round(sum(xs) / len(xs))) if xs else (tx if tx >= 0 else 0)
        cy = int(round(sum(ys) / len(ys))) if ys else (ty if ty >= 0 else 0)
        events.append([df, b["cf"], ow, kind, tx, ty, tuid, cx, cy, b["uids"], b["quirk"]])
    return events


def extract_from_raw_rep(rep_path: Path, match_id: str, map_name: str, extractor_exe: Path, mpq_dir: Path, work_dir: Path) -> tuple[Path, Path, Path]:
    """Run extract_dataset.py on a standalone .rep into work_dir."""
    raw_dir = work_dir / "raw" / match_id
    raw_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(rep_path, raw_dir / "match.rep")
    (raw_dir / "match_meta.json").write_text(
        json.dumps({"match_id": match_id, "map": map_name, "accepted": True}),
        encoding="utf-8",
    )
    ext_dir = work_dir / "extracted"
    sk_dir = work_dir / "skirmishes"
    ed.extract_one_match(
        raw_dir,
        extractor_exe=extractor_exe,
        mpq_dir=mpq_dir,
        out_extracted=ext_dir,
        out_skirmishes=sk_dir,
        stride=6,
        phase=0,
        cmd_window=6,
        cmd_offset=0,
        overwrite=True,
    )
    return (
        ext_dir / f"{match_id}.npz",
        ext_dir / f"{match_id}.meta.json",
        sk_dir / f"{match_id}_skirmishes.json",
    )


def build_viz_bundle(
    *,
    npz_path: Path,
    meta_path: Path | None,
    match_meta_path: Path | None,
    skirmish_path: Path | None,
    replay_path: Path | None,
    sidecar_path: Path | None,
    viz_id: str,
    title: str | None,
    mode: str,
    infer_448_owner: int | None,
    step_every: int,
    out_dir: Path,
    copy_replay: bool,
) -> dict:
    t0 = time.monotonic()
    ext_meta = json.loads(meta_path.read_text(encoding="utf-8")) if (meta_path and meta_path.is_file()) else {}
    raw_meta = json.loads(match_meta_path.read_text(encoding="utf-8")) if (match_meta_path and match_meta_path.is_file()) else {}
    skirmishes_raw = json.loads(skirmish_path.read_text(encoding="utf-8")) if (skirmish_path and skirmish_path.is_file()) else []
    sidecar = load_sidecar_jsonl(sidecar_path) if (sidecar_path and sidecar_path.is_file()) else None
    sidecar_frames_by_owner: dict[int, np.ndarray] = {}
    if sidecar:
        tmp_f: dict[int, list[int]] = defaultdict(list)
        for fr, ow in sidecar:
            tmp_f[ow].append(fr)
        for ow, flist in tmp_f.items():
            sidecar_frames_by_owner[ow] = np.array(sorted(flist), dtype=np.int32)

    with np.load(npz_path, allow_pickle=False) as d:
        walk_grid = d["walk_grid"]
        start_locs = d["start_locations"]
        steps = d["steps"]
        units = d["units"]
        probes = d["terrain_probes"]
        cmds = d["cmds"]
        deaths = d["deaths"]

        c_step = d["combat_step_idx"]
        c_urow = d["combat_unit_row_idx"]
        c_frame = d["combat_frame"]
        c_owner = d["combat_owner"]
        c_uid = d["combat_uid"]
        c_type = d["combat_type_id"]
        eff_kind = d["eff_action_kind"]
        eff_tx = d["eff_target_x"]
        eff_ty = d["eff_target_y"]
        eff_tuid = d["eff_target_uid"]
        exp_kind = d["exp_cmd_kind"]
        is_exp = d["is_explicit"]
        ned = d["nearest_enemy_dist"]
        in_cmb = d["in_combat"]
        pluto_wp = d["pluto_win_prob"]
        pluto_val_arr = d["pluto_value"] if "pluto_value" in d.files else None
        pluto_steps_arr = d["pluto_steps"] if "pluto_steps" in d.files else None
        hindsight_horizons = d["hindsight_horizons"].tolist() if "hindsight_horizons" in d.files else [48, 144, 240, 480]
        local_en_v = d["local_enemy_val_lost"] if "local_enemy_val_lost" in d.files else None
        local_sf_v = d["local_self_val_lost"] if "local_self_val_lost" in d.files else None

    owners = sorted(int(o) for o in np.unique(steps["owner"]))
    base_stride = int(ext_meta.get("stride", 6))
    tw, th, tile_grid = downsample_walk_grid(walk_grid)
    map_px_w = tw * 32
    map_px_h = th * 32

    # Index step rows by (frame, owner)
    all_frames = sorted(int(f) for f in np.unique(steps["frame"]))
    end_frame = int(ext_meta.get("end_frame") or (all_frames[-1] if all_frames else 0))
    step_lookup: dict[tuple[int, int], int] = {}
    for s_idx in range(len(steps)):
        step_lookup[(int(steps["frame"][s_idx]), int(steps["owner"][s_idx]))] = s_idx

    # Index combat label row by unit_row_idx (1-to-1 with own completed combat units)
    label_by_urow: dict[int, int] = {}
    for ci in range(len(c_urow)):
        label_by_urow[int(c_urow[ci])] = ci

    # Precompute army-wide v2 Hindsight Flags (DESIGN_v2.md §4):
    # Future centroid at frame + H of ALL currently controlled ground units (Zealot/Dragoon/DT/Archon),
    # with validity spread <= 1500 px.
    ctrl_pos_by_fo: dict[tuple[int, int], dict[int, tuple[int, int]]] = {}
    for fr in all_frames:
        for ow in owners:
            s_idx = step_lookup.get((fr, ow))
            if s_idx is None:
                continue
            su = units[steps["unit_row_start"][s_idx]:steps["unit_row_end"][s_idx]]
            m = (su["is_self"] == 1) & ((su["flags"] & ed.UF_COMPLETED) != 0) & ((su["flags"] & ed.UF_COMBAT) != 0)
            cu = su[m]
            gmap: dict[int, tuple[int, int]] = {}
            fallback_map: dict[int, tuple[int, int]] = {}
            for r in cu:
                tid = int(r["type_id"])
                pt = (int(r["x"]), int(r["y"]))
                fallback_map[int(r["unit_id"])] = pt
                if tid in CONTROLLED_GROUND_IDS:
                    gmap[int(r["unit_id"])] = pt
            ctrl_pos_by_fo[(fr, ow)] = gmap if gmap else fallback_map

    all_frames_arr = np.array(all_frames, dtype=np.int32)

    # Track sparse building lifecycles across the full game
    bldg_life: dict[tuple[int, int], list] = {}
    # Sample every 4th step (~24 frames = 1s) for fast, exact building tracking
    for fr in all_frames[::4] + (all_frames[-1:] if all_frames else []):
        for ow in owners:
            s_idx = step_lookup.get((fr, ow))
            if s_idx is None:
                continue
            su = units[steps["unit_row_start"][s_idx]:steps["unit_row_end"][s_idx]]
            bm = (su["is_self"] == 1) & ((su["flags"] & ed.UF_BUILDING) != 0)
            for r in su[bm]:
                key = (ow, int(r["unit_id"]))
                tid = int(r["type_id"])
                rec = bldg_life.get(key)
                if rec is None:
                    bw, bh = BUILDING_TILE_SIZES.get(tid, (3, 2))
                    bldg_life[key] = [int(r["unit_id"]), ow, tid, int(r["x"]), int(r["y"]), fr, fr, bw, bh]
                else:
                    if fr > rec[6]:
                        rec[6] = fr
    buildings = sorted(bldg_life.values(), key=lambda x: (x[5], x[1], x[0]))

    # Track non-combat units referenced as explicit/effective attack targets (e.g. Probes)
    keep_frames = all_frames[::max(1, step_every)]
    if all_frames and keep_frames[-1] != all_frames[-1]:
        keep_frames.append(all_frames[-1])

    # Determine attribution source label
    if sidecar is not None:
        ctrl_source = "sidecar"
    elif infer_448_owner is not None:
        ctrl_source = "radius_448_inferred"
    elif mode == "pluto_pvp":
        ctrl_source = "all_pluto"
    else:
        ctrl_source = "rep_commands"

    # Build packed unit frames & hindsight/runtime flags
    # Unit tuple (18 ints):
    # [uid, owner, type_id, x, y, hp, max_hp, sh, max_sh, cd, gh, ctrl, eff_kind, tx, ty, tuid, is_exp, pmask]
    # where pmask low 8 bits = direction blocked at 64px, high 8 bits = higher ground at 96px.
    units_by_frame: list[list[int]] = []
    flags_by_frame: list[list] = []  # per frame: by owner index -> [cx, cy, spread, [fx0,fy0,...], is_runtime_flag]
    army_val_curve: list[list[int]] = []  # [frame, p0_val, p1_val, p0_nn_cnt, p1_nn_cnt]
    win_curve: dict[str, list[list]] = {str(o): [] for o in owners}

    # Build win_curve from pluto_steps (best resolution) or raw_meta win_traj or pluto_wp
    if pluto_steps_arr is not None and len(pluto_steps_arr) > 0:
        for ow in owners:
            ps = pluto_steps_arr[pluto_steps_arr["owner"] == ow]
            for r in ps[::8]:  # every 48 frames (~2s)
                v = float(r["value"])
                if math.isfinite(v):
                    win_curve[str(ow)].append([int(r["frame"]), round(v, 3)])
    else:
        for idx_o, ow in enumerate(owners):
            side_key = "p0" if idx_o == 0 else "p1"
            pinfo_list = ext_meta.get("players", [])
            if idx_o < len(pinfo_list):
                pn = pinfo_list[idx_o].get("name", "")
                if pn == "PlutoA":
                    side_key = "p0"
                elif pn == "PlutoB":
                    side_key = "p1"
            wtraj = ((raw_meta.get(side_key) or {}).get("end") or {}).get("win_traj")
            if wtraj:
                n_w = len(wtraj)
                for wi, val in enumerate(wtraj):
                    fr_w = int(round(end_frame * wi / max(1, n_w - 1)))
                    win_curve[str(ow)].append([fr_w, round(float(val), 3)])

    total_nn_rows = 0
    total_code_rows = 0
    for fi, fr in enumerate(keep_frames):
        frame_units: list[int] = []
        target_uids_needed: set[int] = set()
        own_workers_by_uid: dict[int, tuple[int, np.void]] = {}
        own_val = [0, 0]
        nn_cnt = [0, 0]

        # Collect visible enemy positions per owner for radius-448 inference if enabled
        vis_enemy_attackable: dict[int, tuple[np.ndarray, np.ndarray]] = {}
        if infer_448_owner is not None:
            s_inf = step_lookup.get((fr, infer_448_owner))
            if s_inf is not None:
                su_inf = units[steps["unit_row_start"][s_inf]:steps["unit_row_end"][s_inf]]
                em = (su_inf["is_self"] == 0) & ((su_inf["flags"] & ed.UF_DETECTED) != 0)
                vis_enemy_attackable[infer_448_owner] = (
                    su_inf["x"][em].astype(np.float32),
                    su_inf["y"][em].astype(np.float32),
                )

        # Lookup nearest sidecar record within +/- 6 frames if supplied
        sc_for_owner: dict[int, dict | None] = {}
        if sidecar is not None:
            for ow in owners:
                sf_arr = sidecar_frames_by_owner.get(ow)
                if sf_arr is not None and len(sf_arr) > 0:
                    pos = int(np.searchsorted(sf_arr, fr, side="right")) - 1
                    best_f = None
                    if pos >= 0 and abs(int(sf_arr[pos]) - fr) <= 6:
                        best_f = int(sf_arr[pos])
                    elif pos + 1 < len(sf_arr) and abs(int(sf_arr[pos + 1]) - fr) <= 6:
                        best_f = int(sf_arr[pos + 1])
                    sc_for_owner[ow] = sidecar.get((best_f, ow)) if best_f is not None else None
                else:
                    sc_for_owner[ow] = None

        emitted_uids: set[int] = set()
        for oi, ow in enumerate(owners):
            s_idx = step_lookup.get((fr, ow))
            if s_idx is None:
                continue
            if oi < 2:
                own_val[oi] = int(steps["own_army_value"][s_idx])
            u_start = int(steps["unit_row_start"][s_idx])
            u_end = int(steps["unit_row_end"][s_idx])
            su = units[u_start:u_end]
            sc_rec = sc_for_owner.get(ow)
            sc_units = sc_rec["units"] if sc_rec else None

            for rel_i in range(len(su)):
                r = su[rel_i]
                if int(r["is_self"]) != 1:
                    continue
                fl = int(r["flags"])
                uid = int(r["unit_id"])
                tid = int(r["type_id"])
                is_cmb = (fl & ed.UF_COMBAT) != 0 and (fl & ed.UF_COMPLETED) != 0
                if not is_cmb:
                    if (fl & ed.UF_WORKER) != 0 and (fl & ed.UF_COMPLETED) != 0:
                        own_workers_by_uid[uid] = (ow, r)
                    continue

                urow_idx = u_start + rel_i
                ci = label_by_urow.get(urow_idx)
                ux, uy = int(r["x"]), int(r["y"])
                ek = int(eff_kind[ci]) if ci is not None else ed.order_id_to_kind(int(r["order_id"]))
                etx = int(eff_tx[ci]) if ci is not None else int(r["order_target_x"])
                ety = int(eff_ty[ci]) if ci is not None else int(r["order_target_y"])
                etuid = int(eff_tuid[ci]) if ci is not None else int(r["order_target_uid"])
                iexp = int(is_exp[ci]) if ci is not None else 0

                # Compact 8-dir terrain probe summary:
                # low 8 bits = direction blocked at 64px; high 8 bits = higher ground at 96px
                pmask = 0
                pidx = int(r["probe_idx"])
                if 0 <= pidx < len(probes):
                    pf = probes["flags"][pidx]
                    hd = probes["hdiff_96"][pidx]
                    for d_i in range(8):
                        if (int(pf[d_i]) & 0x40) == 0:
                            pmask |= (1 << d_i)
                        if int(hd[d_i]) > 0:
                            pmask |= (1 << (8 + d_i))

                # Determine control source: 0=code, 1=nn, 2=nn_aux, 3=opponent
                if sc_units is not None and uid in sc_units:
                    c_val, s_kind, s_tx, s_ty, s_tuid = sc_units[uid]
                    ctrl = c_val
                    if s_kind >= 0:
                        ek = s_kind
                    if s_tx >= 0 and s_ty >= 0:
                        etx, ety = s_tx, s_ty
                    if s_tuid >= -1 and s_kind == 2:
                        etuid = s_tuid
                elif sc_rec is not None:
                    ctrl = 0  # sidecar active for this owner; unlisted unit is code-controlled
                elif sidecar is not None and ow not in sidecar_frames_by_owner:
                    ctrl = 3  # opponent when sidecar tracks only our bot's owner slot
                elif infer_448_owner is not None:
                    if ow == infer_448_owner:
                        if tid in CONTROLLED_GROUND_IDS:
                            ex_arr, ey_arr = vis_enemy_attackable.get(ow, (np.empty(0), np.empty(0)))
                            if len(ex_arr) > 0 and float(np.min((ex_arr - ux) ** 2 + (ey_arr - uy) ** 2)) <= 448.0 * 448.0:
                                ctrl = 1
                            else:
                                ctrl = 0
                        else:
                            ctrl = 0
                    else:
                        ctrl = 3
                elif mode == "pluto_pvp":
                    ctrl = 1 if tid in CONTROLLED_GROUND_IDS else 2
                else:
                    ctrl = 0

                if ctrl == 1:
                    total_nn_rows += 1
                    if oi < 2:
                        nn_cnt[oi] += 1
                elif ctrl == 0:
                    total_code_rows += 1

                if ek == 2 and etuid >= 0:
                    target_uids_needed.add(etuid)

                emitted_uids.add(uid)
                frame_units.extend([
                    uid, ow, tid, ux, uy,
                    int(r["hp"]), int(r["max_hp"]),
                    int(r["shields"]), int(r["max_shields"]),
                    int(r["ground_cd"]), int(r["ground_height"]),
                    ctrl, ek, etx, ety, etuid, iexp, pmask,
                ])

        # Also include workers being explicitly attacked in this frame so focus lines snap accurately
        for tuid in target_uids_needed:
            if tuid in emitted_uids:
                continue
            w_entry = own_workers_by_uid.get(tuid)
            if w_entry is not None:
                wow, wr = w_entry
                emitted_uids.add(tuid)
                frame_units.extend([
                    tuid, wow, int(wr["type_id"]), int(wr["x"]), int(wr["y"]),
                    int(wr["hp"]), int(wr["max_hp"]),
                    int(wr["shields"]), int(wr["max_shields"]),
                    int(wr["ground_cd"]), int(wr["ground_height"]),
                    3, 0, -1, -1, -1, 0, 0,
                ])

        units_by_frame.append(frame_units)

        if fi % 4 == 0 or fi == len(keep_frames) - 1:
            army_val_curve.append([fr, own_val[0], own_val[1], nn_cnt[0], nn_cnt[1]])

        # Compute v2 hindsight flags (or runtime sidecar flag) per owner
        frame_flags = []
        for ow in owners:
            sc_rec = sc_for_owner.get(ow)
            cur_map = ctrl_pos_by_fo.get((fr, ow), {})
            if not cur_map:
                frame_flags.append(None)
                continue
            cxs = [p[0] for p in cur_map.values()]
            cys = [p[1] for p in cur_map.values()]
            cx = int(round(sum(cxs) / len(cxs)))
            cy = int(round(sum(cys) / len(cys)))
            spread = int(round(max(math.hypot(x - cx, y - cy) for x, y in cur_map.values())))
            if sc_rec is not None and sc_rec.get("flag") is not None:
                rf = sc_rec["flag"]
                frame_flags.append([cx, cy, spread, [rf[0], rf[1]] * len(hindsight_horizons), 1])
            else:
                h_coords: list[int] = []
                for h_fr in hindsight_horizons:
                    hi = int(np.searchsorted(all_frames_arr, fr + int(h_fr), side="left"))
                    if hi >= len(all_frames_arr):
                        h_coords.extend([-1, -1])
                        continue
                    fut_map = ctrl_pos_by_fo.get((int(all_frames_arr[hi]), ow), {})
                    fxs, fys = [], []
                    for uid in cur_map:
                        pt = fut_map.get(uid)
                        if pt is not None:
                            fxs.append(pt[0])
                            fys.append(pt[1])
                    if fxs:
                        h_coords.extend([int(round(sum(fxs) / len(fxs))), int(round(sum(fys) / len(fys)))])
                    else:
                        h_coords.extend([-1, -1])
                frame_flags.append([cx, cy, spread, h_coords, 0])
        flags_by_frame.append(frame_flags)

    # Group commands (DESIGN_v2.md: 1 command -> group of units)
    group_cmds = build_group_commands(cmds, steps, units, owners, base_stride)

    # Compact deaths: [frame, owner, type_id, x, y, value]
    deaths_list = [
        [int(r["frame"]), int(r["owner"]), int(r["type_id"]), int(r["x"]), int(r["y"]), int(r["value"])]
        for r in deaths
        if int(r["x"]) >= 0 and int(r["y"]) >= 0
    ]

    # Compact skirmish jump chips
    skirmishes = []
    for si, sk in enumerate(skirmishes_raw):
        p0a = sk.get("p0_army", [])
        p1a = sk.get("p1_army", [])
        tf = int(sk.get("trigger_frame", 0))
        sf = int(sk.get("snapshot_frame", max(0, tf - 48)))
        skirmishes.append({
            "idx": si + 1,
            "trigger_frame": tf,
            "snapshot_frame": sf,
            "cx": int(round(float(sk.get("center_x", map_px_w / 2)))),
            "cy": int(round(float(sk.get("center_y", map_px_h / 2)))),
            "p0_units": len(p0a),
            "p1_units": len(p1a),
            "buildings": len(sk.get("p0_buildings", [])) + len(sk.get("p1_buildings", [])),
            "has_high_ground": len(set(int(u.get("ground_height", 0)) for u in (p0a + p1a))) > 1,
        })

    # Player cards
    players_out = []
    p_meta_list = ext_meta.get("players", [])
    om_dict = ext_meta.get("owner_meta", {})
    default_colors = ["#38bdf8", "#fb7185"]
    has_any_winner = any(om_dict.get(str(o), {}).get("won") is True for o in owners)
    for oi, ow in enumerate(owners):
        pinfo = next((p for p in p_meta_list if int(p.get("owner", -1)) == ow), {})
        om = om_dict.get(str(ow), {})
        pname = pinfo.get("name") or om.get("name") or f"Player {ow}"
        raw_bo = om.get("bo") or ""
        bo = "" if raw_bo.lower() == "unknown" else raw_bo
        won = om.get("won")
        result_str = ("win" if won is True else "loss") if (has_any_winner and isinstance(won, bool)) else ""
        sx = int(pinfo.get("start_x", start_locs[oi, 0] if oi < len(start_locs) else 0))
        sy = int(pinfo.get("start_y", start_locs[oi, 1] if oi < len(start_locs) else 0))
        players_out.append({
            "owner": ow,
            "name": pname,
            "bo": bo,
            "result": result_str,
            "color": default_colors[oi % len(default_colors)],
            "start_x": sx,
            "start_y": sy,
            "total_combat_cmds": int(pinfo.get("total_combat_cmds", 0)),
        })

    # Handle .rep link / copy so OpenBW WASM iframe can load it directly
    out_dir.mkdir(parents=True, exist_ok=True)
    replay_rel = None
    if replay_path and replay_path.is_file():
        reps_dir = out_dir / "reps"
        reps_dir.mkdir(parents=True, exist_ok=True)
        dst_rep = reps_dir / f"{viz_id}.rep"
        if copy_replay or not dst_rep.exists():
            shutil.copy2(replay_path, dst_rep)
        replay_rel = f"reps/{viz_id}.rep"

    map_display = raw_meta.get("map") or ext_meta.get("map") or "Unknown"
    if not title:
        if mode == "pluto_pvp" and len(players_out) == 2 and players_out[0]["bo"] and players_out[1]["bo"]:
            title = f"Pluto PvP · {map_display} ({players_out[0]['bo']} vs {players_out[1]['bo']})"
        elif len(players_out) == 2:
            title = f"{players_out[0]['name']} vs {players_out[1]['name']} · {map_display}"
        else:
            title = f"{viz_id} · {map_display}"

    bundle = {
        "schema_version": SCHEMA_VERSION,
        "meta": {
            "id": viz_id,
            "title": title,
            "map": map_display,
            "mode": mode,
            "ctrl_source": ctrl_source,
            "infer_448_owner": infer_448_owner,
            "takeover_radius_px": 448 if infer_448_owner is not None else None,
            "map_tile_w": tw,
            "map_tile_h": th,
            "map_px_w": map_px_w,
            "map_px_h": map_px_h,
            "end_frame": end_frame,
            "stride": base_stride * max(1, step_every),
            "hindsight_horizons": hindsight_horizons,
            "replay_file": replay_rel,
            "players": players_out,
            "unit_stride": 18,
            "unit_fields": [
                "uid", "owner", "type_id", "x", "y",
                "hp", "max_hp", "sh", "max_sh",
                "cd", "gh", "ctrl", "eff_kind",
                "tx", "ty", "tuid", "is_exp", "pmask",
            ],
            "stats": {
                "num_frames": len(keep_frames),
                "total_group_cmds": len(group_cmds),
                "total_deaths": len(deaths_list),
                "skirmishes": len(skirmishes),
                "nn_unit_samples": total_nn_rows,
                "code_unit_samples": total_code_rows,
                "has_win_curve": any(len(v) > 0 for v in win_curve.values()),
                "has_sidecar": sidecar is not None,
            },
        },
        "unit_names": {str(k): v for k, v in UNIT_NAMES.items()},
        "terrain": tile_grid,
        "buildings": buildings,
        "frames": keep_frames,
        "units_by_frame": units_by_frame,
        "flags_by_frame": flags_by_frame,
        "group_cmds": group_cmds,
        "deaths": deaths_list,
        "skirmishes": skirmishes,
        "army_val_curve": army_val_curve,
        "win_curve": win_curve,
    }

    gz_path = out_dir / f"{viz_id}.viz.json.gz"
    raw_bytes = json.dumps(bundle, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with gzip.open(gz_path, "wb", compresslevel=6) as gz:
        gz.write(raw_bytes)

    manifest_entry = {
        "id": viz_id,
        "title": title,
        "map": map_display,
        "mode": mode,
        "ctrl_source": ctrl_source,
        "end_frame": end_frame,
        "duration_sec": int(round(end_frame * 0.042)),
        "players": players_out,
        "skirmishes": len(skirmishes),
        "group_cmds": len(group_cmds),
        "has_replay": replay_rel is not None,
        "replay_file": replay_rel,
        "viz_file": gz_path.name,
        "viz_bytes": gz_path.stat().st_size,
        "raw_bytes": len(raw_bytes),
    }
    update_manifest(out_dir, manifest_entry)
    elapsed = round(time.monotonic() - t0, 2)
    print(
        f"[VIZ] {viz_id}: {len(keep_frames)} frames, {len(group_cmds)} group cmds, "
        f"{len(skirmishes)} skirmishes -> {gz_path.name} "
        f"({gz_path.stat().st_size / 1024:.1f} KB gz / {len(raw_bytes) / (1024*1024):.2f} MB raw, {elapsed}s)",
        flush=True,
    )
    return manifest_entry


def update_manifest(out_dir: Path, entry: dict) -> None:
    mpath = out_dir / "manifest.json"
    if mpath.is_file():
        data = json.loads(mpath.read_text(encoding="utf-8"))
        items = [it for it in data.get("items", []) if it.get("id") != entry["id"]]
    else:
        items = []
    items.append(entry)
    # Keep Pluto PvP first, then newest/alphabetical
    items.sort(key=lambda it: (
        0 if it.get("ctrl_source") == "sidecar" else (1 if it.get("mode") == "pluto_pvp" else 2),
        it.get("sort_order", 999),
        it.get("id", ""),
    ))
    mpath.write_text(
        json.dumps({"schema_version": SCHEMA_VERSION, "items": items}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Path to extracted .npz, match folder (with match.rep), or raw .rep file")
    parser.add_argument("--id", dest="viz_id", default="", help="Output bundle ID (defaults to input stem)")
    parser.add_argument("--title", default="", help="Human-readable display title")
    parser.add_argument("--map", dest="map_name", default="", help="Override map name when importing raw .rep")
    parser.add_argument("--mode", choices=("pluto_pvp", "hybrid_nn", "rep_only"), default="pluto_pvp")
    parser.add_argument("--replay", type=Path, default=None, help="Explicit .rep path (auto-discovered for data/extracted/*.npz)")
    parser.add_argument("--sidecar", type=Path, default=None, help="Optional per-unit NN/Code control JSONL log")
    parser.add_argument("--infer-448-owner", type=int, default=None, help="Infer legacy MicroScorerNet 448px takeover for owner 0 or 1")
    parser.add_argument("--step-every", type=int, default=1, help="Subsample every K extracted steps (default: 1 = every 6 frames)")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--extractor", type=Path, default=DEFAULT_EXTRACTOR)
    parser.add_argument("--mpq-dir", type=Path, default=DEFAULT_MPQ_DIR)
    parser.add_argument("--no-copy-replay", action="store_true")
    args = parser.parse_args()

    inp = args.input.resolve()
    if not inp.exists():
        raise FileNotFoundError(f"Input not found: {inp}")

    if inp.suffix.lower() == ".npz":
        viz_id = args.viz_id or inp.stem
        meta_path = inp.with_suffix(".meta.json")
        # Auto-discover matching sibling raw_replays/<id>/match.rep & skirmishes
        data_root = inp.parent.parent
        raw_dir = data_root / "raw_replays" / inp.stem
        match_meta_path = raw_dir / "match_meta.json" if (raw_dir / "match_meta.json").is_file() else None
        replay_path = args.replay or (raw_dir / "match.rep" if (raw_dir / "match.rep").is_file() else None)
        sk_path = data_root / "skirmishes" / f"{inp.stem}_skirmishes.json"
        build_viz_bundle(
            npz_path=inp,
            meta_path=meta_path if meta_path.is_file() else None,
            match_meta_path=match_meta_path,
            skirmish_path=sk_path if sk_path.is_file() else None,
            replay_path=replay_path,
            sidecar_path=args.sidecar,
            viz_id=viz_id,
            title=args.title or None,
            mode=args.mode,
            infer_448_owner=args.infer_448_owner,
            step_every=args.step_every,
            out_dir=args.out_dir,
            copy_replay=not args.no_copy_replay,
        )
        return 0

    rep_path = (inp / "match.rep") if inp.is_dir() else inp
    if not rep_path.is_file() or rep_path.suffix.lower() != ".rep":
        raise ValueError(f"Expected .npz, .rep, or folder containing match.rep: {inp}")
    match_meta_path = (inp / "match_meta.json") if (inp.is_dir() and (inp / "match_meta.json").is_file()) else None
    viz_id = args.viz_id or (inp.name if inp.is_dir() else inp.stem)

    mpq_dir = args.mpq_dir
    if not mpq_dir.is_dir():
        raise FileNotFoundError(
            f"MPQ directory not found: {mpq_dir} (pass --mpq-dir pointing to StarDat/BrooDat/Patch_rt.mpq)"
        )
    if not args.extractor.is_file():
        raise FileNotFoundError(
            f"Extractor binary not found: {args.extractor}\n"
            f"Build it first via scripts/micro-viz/build_extractor.sh (Linux) or build_extractor.ps1 (Windows),\n"
            f"or pass --extractor /path/to/pluto_extractor (note: importing an already-extracted .npz needs no binary)."
        )

    with tempfile.TemporaryDirectory(prefix="pluto_viz_ext_") as td:
        npz_p, meta_p, sk_p = extract_from_raw_rep(
            rep_path, viz_id, args.map_name or "", args.extractor, mpq_dir, Path(td)
        )
        build_viz_bundle(
            npz_path=npz_p,
            meta_path=meta_p,
            match_meta_path=match_meta_path,
            skirmish_path=sk_p,
            replay_path=rep_path,
            sidecar_path=args.sidecar,
            viz_id=viz_id,
            title=args.title or None,
            mode=args.mode,
            infer_448_owner=args.infer_448_owner,
            step_every=args.step_every,
            out_dir=args.out_dir,
            copy_replay=not args.no_copy_replay,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())

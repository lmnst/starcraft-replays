"""Extract validated schema_v1 trajectory datasets (.npz) and real combat
skirmish snapshots (.json) from archived Pluto vs Pluto (PvP mirror) replays.

Runs the native C++ OpenBW extractor (pluto_extractor.exe), verifies strict
binary struct alignment and desync/FoW invariants, computes multi-horizon
hindsight squad flags ("小旗子") and resource-value deltas (for future RL /
aggression conditioning), and writes compact compressed .npz shards.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

import numpy as np


SCRIPT_DIR = Path(__file__).resolve().parent
DISTILL_ROOT = SCRIPT_DIR.parents[1]
DEFAULT_MPQ_DIR = DISTILL_ROOT / "site" / "game-data"
DEFAULT_EXTRACTOR = SCRIPT_DIR / "extractor" / "build" / ("pluto_extractor.exe" if sys.platform == "win32" else "pluto_extractor")

SCHEMA_VERSION = "pluto_pvp_npz_v1"

# Exact #pragma pack(push, 1) dtypes matching extractor/pluto_extractor.cpp
STEP_DTYPE = np.dtype([
    ("frame", "<i4"),
    ("owner", "u1"),
    ("race", "u1"),
    ("upgrades_mask", "<u2"),
    ("minerals", "<i4"),
    ("gas", "<i4"),
    ("supply_used", "<u2"),
    ("supply_total", "<u2"),
    ("own_army_value", "<i4"),
    ("vis_enemy_army_value", "<i4"),
    ("unit_row_start", "<u4"),
    ("unit_row_end", "<u4"),
    ("probe_row_start", "<u4"),
    ("probe_row_end", "<u4"),
])
assert STEP_DTYPE.itemsize == 44

UNIT_DTYPE = np.dtype([
    ("unit_id", "<u2"),
    ("type_id", "<u2"),
    ("is_self", "u1"),
    ("flags", "u1"),
    ("x", "<i2"),
    ("y", "<i2"),
    ("vx", "<i2"),
    ("vy", "<i2"),
    ("heading", "u1"),
    ("ground_height", "u1"),
    ("hp", "<i2"),
    ("max_hp", "<i2"),
    ("shields", "<i2"),
    ("max_shields", "<i2"),
    ("energy", "<i2"),
    ("ground_cd", "u1"),
    ("air_cd", "u1"),
    ("spell_cd", "u1"),
    ("is_moving", "u1"),
    ("ground_range", "<u2"),
    ("air_range", "<u2"),
    ("unit_value", "<u2"),
    ("order_id", "u1"),
    ("ammo_count", "u1"),
    ("order_target_x", "<i2"),
    ("order_target_y", "<i2"),
    ("order_target_uid", "<i4"),
    ("probe_idx", "<i4"),
    ("reserved", "<u2"),
])
assert UNIT_DTYPE.itemsize == 52

PROBE_DTYPE = np.dtype([
    ("flags", "u1", (8,)),
    ("hdiff_32", "i1", (8,)),
    ("hdiff_96", "i1", (8,)),
])
assert PROBE_DTYPE.itemsize == 24

CMD_DTYPE = np.dtype([
    ("frame", "<i4"),
    ("owner", "u1"),
    ("action_id", "u1"),
    ("cmd_kind", "u1"),
    ("resolved_order_id", "u1"),
    ("unit_id", "<u2"),
    ("unit_type_id", "<u2"),
    ("target_x", "<i2"),
    ("target_y", "<i2"),
    ("target_unit_id", "<i4"),
    ("sel_size", "u1"),
    ("target_flags", "u1"),
    ("reserved", "<u2"),
])
assert CMD_DTYPE.itemsize == 24

DEATH_DTYPE = np.dtype([
    ("frame", "<i4"),
    ("owner", "u1"),
    ("flags", "u1"),
    ("unit_id", "<u2"),
    ("type_id", "<u2"),
    ("x", "<i2"),
    ("y", "<i2"),
    ("mineral_cost", "<u2"),
    ("gas_cost", "<u2"),
    ("value", "<u2"),
])
assert DEATH_DTYPE.itemsize == 20

# Exact OpenBW Orders enum IDs (verified directly from openbw/bwenums.h)
ORDER_STOP = 1
ORDER_MOVE = 6
ORDER_REAVER_STOP = 7
ORDER_MOVE_TO_ATTACK = 9
ORDER_ATTACK_UNIT = 10
ORDER_ATTACK_TILE = 12
ORDER_ATTACK_MOVE = 14
ORDER_FOLLOW = 49
ORDER_REAVER_CARRIER_MOVE = 51
ORDER_CARRIER_STOP = 52
ORDER_CARRIER_ATTACK = 53
ORDER_CARRIER_MOVE_TO_ATTACK = 54
ORDER_CARRIER_FIGHT = 56
ORDER_CARRIER_HOLD = 57
ORDER_REAVER_ATTACK = 59
ORDER_REAVER_MOVE_TO_ATTACK = 60
ORDER_REAVER_FIGHT = 61
ORDER_REAVER_HOLD = 62
ORDER_HOLD_POSITION = 107
ORDER_PATROL = 152

# One row per Pluto model step, parsed from pX_pluto_infer.log (verbose shim).
# Step i is decided at frame i*stride; its unit commands land in the .rep at frame i*stride+4 (4-frame latency).
# a/arg/pos/u are Pluto's own action-head outputs (u = index into Pluto's unit list, not a BW unit id),
# lp = log-prob of the sampled action, value = Pluto's value head in [-1, 1] (it resigns at <= -0.8).
PLUTO_STEP_DTYPE = np.dtype([
    ("owner", "u1"),
    ("step", "<i4"),
    ("frame", "<i4"),
    ("n_units", "<i2"),
    ("a", "<i2"),
    ("arg", "<i2"),
    ("pos", "<i4"),
    ("u", "<i2"),
    ("lp", "<f4"),
    ("value", "<f4"),
])
INFER_STEP_RE = re.compile(
    r"\[pluto_infer\] step (\d+) N=(\d+) a=(-?\d+) arg=(-?\d+) pos=(-?\d+) u=(-?\d+) lp=(-?[\d.]+) win=(-?[\d.]+)"
)

HINDSIGHT_HORIZONS = np.array([48, 144, 240, 480], dtype=np.int32)  # 2s, 6s, 10s, 20s
REWARD_HORIZONS = np.array([48, 120, 240], dtype=np.int32)          # 2s, 5s, 10s

# Unit flags bitmasks (matching pluto_extractor.cpp)
UF_COMPLETED = 1
UF_BUILDING = 2
UF_WORKER = 4
UF_COMBAT = 8
UF_FLYING = 16
UF_CLOAKED = 32
UF_DETECTED = 64
UF_ATTACKING = 128


def order_id_to_kind(order_id: int) -> int:
    if order_id in (ORDER_MOVE, ORDER_FOLLOW, ORDER_REAVER_CARRIER_MOVE):
        return 1  # MOVE
    if order_id in (
        ORDER_ATTACK_UNIT, ORDER_MOVE_TO_ATTACK, ORDER_ATTACK_TILE,
        ORDER_REAVER_ATTACK, ORDER_REAVER_MOVE_TO_ATTACK, ORDER_REAVER_FIGHT,
        ORDER_CARRIER_ATTACK, ORDER_CARRIER_MOVE_TO_ATTACK, ORDER_CARRIER_FIGHT,
    ):
        return 2  # ATTACK_UNIT
    if order_id == ORDER_ATTACK_MOVE:
        return 3  # ATTACK_MOVE
    if order_id in (ORDER_HOLD_POSITION, ORDER_REAVER_HOLD, ORDER_CARRIER_HOLD):
        return 4  # HOLD
    if order_id in (ORDER_STOP, ORDER_REAVER_STOP, ORDER_CARRIER_STOP):
        return 5  # STOP
    if order_id == ORDER_PATROL:
        return 6  # PATROL
    return 0      # IDLE / OTHER


def vec_to_dir8(dx: float, dy: float, stay_thresh: float = 8.0) -> int:
    """Map (dx, dy) in Brood War pixel space (+x right, +y down) to 0..7 or 8=STAY.
    0:E, 1:SE, 2:S, 3:SW, 4:W, 5:NW, 6:N, 7:NE (matches DIR_DX/DIR_DY in C++).
    """
    if dx * dx + dy * dy < stay_thresh * stay_thresh:
        return 8
    ang = math.atan2(dy, dx)  # [-pi, pi], 0 = East, +pi/2 = South
    sector = int(math.floor((ang + math.pi / 8.0) / (math.pi / 4.0))) % 8
    return sector


def parse_infer_log(path: Path, owner: int, stride: int) -> np.ndarray:
    rows = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        m = INFER_STEP_RE.search(line)
        if m:
            s, n, a, arg, pos, u, lp, win = m.groups()
            rows.append((owner, int(s), int(s) * stride, int(n), int(a), int(arg), int(pos), int(u), float(lp), float(win)))
    return np.array(rows, dtype=PLUTO_STEP_DTYPE)


def interpolate_win_prob(win_traj: list[float] | None, frame: int, end_frame: int) -> float:
    if not win_traj:
        return 0.5
    if len(win_traj) == 1 or end_frame <= 0:
        return float(win_traj[0])
    pos = max(0.0, min(1.0, frame / float(end_frame))) * (len(win_traj) - 1)
    lo = int(math.floor(pos))
    hi = min(len(win_traj) - 1, lo + 1)
    frac = pos - lo
    return float(win_traj[lo] * (1.0 - frac) + win_traj[hi] * frac)


def extract_skirmishes(
    match_id: str,
    map_name: str,
    steps: np.ndarray,
    units: np.ndarray,
    min_units_per_side: int = 3,
    engage_dist: float = 600.0,
    min_gap_frames: int = 600,
    lead_frames: int = 48,
) -> list[dict]:
    """Slice real combat engagements 48 frames prior for training-camp scenarios."""
    owners = sorted(int(o) for o in np.unique(steps["owner"]))
    if len(owners) != 2:
        return []
    # Use owner 0's timeline (frames are identical across owners)
    p0_steps = np.where(steps["owner"] == owners[0])[0]
    p1_steps = np.where(steps["owner"] == owners[1])[0]
    p1_by_frame = {int(steps["frame"][idx]): int(idx) for idx in p1_steps}

    skirmishes: list[dict] = []
    last_trigger_frame = -10**9

    for pos_i, s0_idx in enumerate(p0_steps):
        frame = int(steps["frame"][s0_idx])
        if frame < 1500 or frame - last_trigger_frame < min_gap_frames:
            continue
        s1_idx = p1_by_frame.get(frame)
        if s1_idx is None:
            continue

        u0 = units[steps["unit_row_start"][s0_idx]:steps["unit_row_end"][s0_idx]]
        u1 = units[steps["unit_row_start"][s1_idx]:steps["unit_row_end"][s1_idx]]
        c0 = u0[(u0["is_self"] == 1) & ((u0["flags"] & UF_COMBAT) != 0) & ((u0["flags"] & UF_COMPLETED) != 0)]
        c1 = u1[(u1["is_self"] == 1) & ((u1["flags"] & UF_COMBAT) != 0) & ((u1["flags"] & UF_COMPLETED) != 0)]
        if len(c0) < min_units_per_side or len(c1) < min_units_per_side:
            continue

        # Pairwise distances between p0 combat and p1 combat
        dx = c0["x"][:, None].astype(np.float32) - c1["x"][None, :].astype(np.float32)
        dy = c0["y"][:, None].astype(np.float32) - c1["y"][None, :].astype(np.float32)
        d2 = dx * dx + dy * dy
        thr2 = engage_dist * engage_dist
        in_c0 = np.any(d2 <= thr2, axis=1)
        in_c1 = np.any(d2 <= thr2, axis=0)
        if int(in_c0.sum()) < min_units_per_side or int(in_c1.sum()) < min_units_per_side:
            continue

        # Triggered! Rewind by lead_frames to capture exact pre-engagement initial condition
        target_frame = max(0, frame - lead_frames)
        # Find nearest earlier step index
        snap_pos = pos_i
        while snap_pos > 0 and int(steps["frame"][p0_steps[snap_pos]]) > target_frame:
            snap_pos -= 1
        snap_s0 = int(p0_steps[snap_pos])
        snap_frame = int(steps["frame"][snap_s0])
        snap_s1 = p1_by_frame.get(snap_frame)
        if snap_s1 is None:
            continue

        # Battle center at trigger frame
        eng_x = np.concatenate([c0["x"][in_c0], c1["x"][in_c1]]).astype(np.float32)
        eng_y = np.concatenate([c0["y"][in_c0], c1["y"][in_c1]]).astype(np.float32)
        cx, cy = float(eng_x.mean()), float(eng_y.mean())
        radius = 800.0

        def serialize_side(s_idx: int) -> tuple[list[dict], list[dict]]:
            su = units[steps["unit_row_start"][s_idx]:steps["unit_row_end"][s_idx]]
            own_u = su[su["is_self"] == 1]
            army_list = []
            bldg_list = []
            for row in own_u:
                dist = math.hypot(float(row["x"]) - cx, float(row["y"]) - cy)
                if dist > radius:
                    continue
                if (int(row["flags"]) & UF_BUILDING) != 0:
                    bldg_list.append({
                        "type_id": int(row["type_id"]),
                        "x": int(row["x"]), "y": int(row["y"]),
                        "hp": int(row["hp"]), "shields": int(row["shields"]),
                        "completed": int((int(row["flags"]) & UF_COMPLETED) != 0),
                    })
                elif (int(row["flags"]) & UF_COMBAT) != 0 and (int(row["flags"]) & UF_COMPLETED) != 0:
                    army_list.append({
                        "type_id": int(row["type_id"]),
                        "x": int(row["x"]), "y": int(row["y"]),
                        "hp": int(row["hp"]), "shields": int(row["shields"]),
                        "ground_height": int(row["ground_height"]),
                    })
            return army_list, bldg_list

        p0_army, p0_bld = serialize_side(snap_s0)
        p1_army, p1_bld = serialize_side(snap_s1)
        if len(p0_army) >= min_units_per_side and len(p1_army) >= min_units_per_side:
            skirmishes.append({
                "match_id": match_id,
                "map_name": map_name,
                "trigger_frame": frame,
                "snapshot_frame": snap_frame,
                "center_x": round(cx, 1),
                "center_y": round(cy, 1),
                "p0_upgrades_mask": int(steps["upgrades_mask"][snap_s0]),
                "p1_upgrades_mask": int(steps["upgrades_mask"][snap_s1]),
                "p0_army": p0_army,
                "p1_army": p1_army,
                "p0_buildings": p0_bld,
                "p1_buildings": p1_bld,
            })
            last_trigger_frame = frame

    return skirmishes


def build_combat_labels_and_hindsight(
    steps: np.ndarray,
    units: np.ndarray,
    cmds: np.ndarray,
    deaths: np.ndarray,
    stride: int,
    cmd_window: int,
    cmd_offset: int,
    owner_meta: dict[int, dict],
    end_frame: int,
) -> dict[str, np.ndarray]:
    """Compute per-own-combat-unit causal action labels, context tags,
    multi-horizon hindsight squad flags, and local/global resource-value deltas.
    """
    n_steps = len(steps)

    # Index cmds by (owner, unit_id) sorted by frame for fast binary search
    cmd_index: dict[tuple[int, int], tuple[np.ndarray, np.ndarray]] = {}
    if len(cmds) > 0:
        order = np.lexsort((cmds["frame"], cmds["unit_id"], cmds["owner"]))
        cmds_sorted = cmds[order]
        keys_owner = cmds_sorted["owner"]
        keys_uid = cmds_sorted["unit_id"]
        # Find boundaries of (owner, unit_id) groups
        diff = np.empty(len(cmds_sorted), dtype=bool)
        diff[0] = True
        diff[1:] = (keys_owner[1:] != keys_owner[:-1]) | (keys_uid[1:] != keys_uid[:-1])
        starts = np.flatnonzero(diff)
        ends = np.append(starts[1:], len(cmds_sorted))
        for st_i, en_i in zip(starts, ends):
            k = (int(keys_owner[st_i]), int(keys_uid[st_i]))
            cmd_index[k] = (cmds_sorted["frame"][st_i:en_i], cmds_sorted[st_i:en_i])

    # Pre-index per-owner step frames and combat unit position maps for hindsight lookup
    owners = sorted(int(o) for o in np.unique(steps["owner"]))
    owner_step_indices: dict[int, np.ndarray] = {}
    owner_step_frames: dict[int, np.ndarray] = {}
    # Per (owner, local_step_pos): dict[uid -> (x, y, order_id, order_tx, order_ty, order_tuid)]
    owner_combat_maps: dict[int, list[dict[int, tuple[int, int, int, int, int, int]]]] = {}
    # Also arrays of combat units per step for fast squad radius query
    owner_combat_arrays: dict[int, list[tuple[np.ndarray, np.ndarray, np.ndarray]]] = {}

    for o in owners:
        idxs = np.flatnonzero(steps["owner"] == o)
        owner_step_indices[o] = idxs
        owner_step_frames[o] = steps["frame"][idxs]
        cmap_list = []
        carr_list = []
        for s_idx in idxs:
            su = units[steps["unit_row_start"][s_idx]:steps["unit_row_end"][s_idx]]
            c_mask = (su["is_self"] == 1) & ((su["flags"] & UF_COMBAT) != 0) & ((su["flags"] & UF_COMPLETED) != 0)
            cu = su[c_mask]
            d = {}
            for row in cu:
                d[int(row["unit_id"])] = (
                    int(row["x"]), int(row["y"]),
                    int(row["order_id"]), int(row["order_target_x"]),
                    int(row["order_target_y"]), int(row["order_target_uid"]),
                )
            cmap_list.append(d)
            carr_list.append((
                cu["unit_id"].astype(np.int32),
                cu["x"].astype(np.float32),
                cu["y"].astype(np.float32),
            ))
        owner_combat_maps[o] = cmap_list
        owner_combat_arrays[o] = carr_list

    # Pre-sort deaths by frame for fast horizon range slices
    if len(deaths) > 0:
        d_ord = np.argsort(deaths["frame"], kind="mergesort")
        deaths_sorted = deaths[d_ord]
        death_frames = deaths_sorted["frame"]
    else:
        deaths_sorted = deaths
        death_frames = np.empty(0, dtype=np.int32)

    # Count total own completed combat unit rows (matches terrain_probes length!)
    total_combat = int(np.sum(steps["probe_row_end"] - steps["probe_row_start"]))

    out_step_idx = np.empty(total_combat, dtype=np.int32)
    out_unit_row_idx = np.empty(total_combat, dtype=np.int32)
    out_frame = np.empty(total_combat, dtype=np.int32)
    out_owner = np.empty(total_combat, dtype=np.uint8)
    out_uid = np.empty(total_combat, dtype=np.uint16)
    out_type_id = np.empty(total_combat, dtype=np.uint16)

    exp_cmd_kind = np.zeros(total_combat, dtype=np.uint8)
    exp_cmd_frame = np.full(total_combat, -1, dtype=np.int32)
    exp_target_x = np.full(total_combat, -1, dtype=np.int16)
    exp_target_y = np.full(total_combat, -1, dtype=np.int16)
    exp_target_uid = np.full(total_combat, -1, dtype=np.int32)
    exp_sel_size = np.zeros(total_combat, dtype=np.uint8)
    exp_cmd_count = np.zeros(total_combat, dtype=np.uint8)

    eff_action_kind = np.zeros(total_combat, dtype=np.uint8)
    eff_dir8 = np.full(total_combat, -1, dtype=np.int8)
    eff_target_x = np.full(total_combat, -1, dtype=np.int16)
    eff_target_y = np.full(total_combat, -1, dtype=np.int16)
    eff_target_uid = np.full(total_combat, -1, dtype=np.int32)
    is_explicit = np.zeros(total_combat, dtype=np.uint8)

    nearest_enemy_dist = np.full(total_combat, 9999.0, dtype=np.float32)
    in_combat = np.zeros(total_combat, dtype=np.uint8)
    is_marching = np.zeros(total_combat, dtype=np.uint8)

    n_h = len(HINDSIGHT_HORIZONS)
    hindsight_flag_x = np.zeros((total_combat, n_h), dtype=np.int16)
    hindsight_flag_y = np.zeros((total_combat, n_h), dtype=np.int16)
    hindsight_alive_frac = np.zeros((total_combat, n_h), dtype=np.float32)

    n_r = len(REWARD_HORIZONS)
    local_enemy_val_lost = np.zeros((total_combat, n_r), dtype=np.float32)
    local_self_val_lost = np.zeros((total_combat, n_r), dtype=np.float32)
    global_enemy_val_lost = np.zeros((total_combat, n_r), dtype=np.float32)
    global_self_val_lost = np.zeros((total_combat, n_r), dtype=np.float32)

    pluto_win_prob = np.full(total_combat, 0.5, dtype=np.float32)
    player_won = np.zeros(total_combat, dtype=np.uint8)

    cursor = 0
    for o in owners:
        s_indices = owner_step_indices[o]
        s_frames = owner_step_frames[o]
        cmaps = owner_combat_maps[o]
        carrs = owner_combat_arrays[o]
        ometa = owner_meta.get(o, {})
        win_traj = ometa.get("win_traj")
        won_val = 1 if ometa.get("won") else 0
        n_local = len(s_indices)

        # Precompute future local indices for each hindsight horizon & +24f march check
        for li in range(n_local):
            s_idx = int(s_indices[li])
            frame = int(s_frames[li])
            u_start = int(steps["unit_row_start"][s_idx])
            u_end = int(steps["unit_row_end"][s_idx])
            su = units[u_start:u_end]

            # Visible enemy positions for nearest_enemy_dist
            en_mask = (su["is_self"] == 0)
            en_x = su["x"][en_mask].astype(np.float32)
            en_y = su["y"][en_mask].astype(np.float32)

            # Next step map (for fallback ongoing order right after step f executes!)
            next_cmap = cmaps[li + 1] if li + 1 < n_local else cmaps[li]

            # Future step indices for +24f marching check and hindsight horizons
            march_li = int(np.searchsorted(s_frames, frame + 24, side="left"))
            if march_li >= n_local:
                march_li = n_local - 1
            march_cmap = cmaps[march_li]

            h_lis = []
            for h in HINDSIGHT_HORIZONS:
                hi = int(np.searchsorted(s_frames, frame + int(h), side="left"))
                if hi >= n_local:
                    hi = n_local - 1
                h_lis.append(hi)

            # Pre-slice death events for each reward horizon
            r_slices = []
            d_lo = int(np.searchsorted(death_frames, frame, side="right"))
            for rh in REWARD_HORIZONS:
                d_hi = int(np.searchsorted(death_frames, frame + int(rh), side="right"))
                sub_d = deaths_sorted[d_lo:d_hi]
                r_slices.append(sub_d)

            cur_uids, cur_xs, cur_ys = carrs[li]
            wp = interpolate_win_prob(win_traj, frame, end_frame)

            # Iterate own completed combat units in exact units.bin order (matches probe_idx!)
            own_c_rel = np.flatnonzero(
                (su["is_self"] == 1) & ((su["flags"] & UF_COMBAT) != 0) & ((su["flags"] & UF_COMPLETED) != 0)
            )
            for idx_in_c, rel_i in enumerate(own_c_rel):
                row = su[rel_i]
                uid = int(row["unit_id"])
                ux = int(row["x"])
                uy = int(row["y"])

                out_step_idx[cursor] = s_idx
                out_unit_row_idx[cursor] = u_start + int(rel_i)
                out_frame[cursor] = frame
                out_owner[cursor] = o
                out_uid[cursor] = uid
                out_type_id[cursor] = int(row["type_id"])
                pluto_win_prob[cursor] = wp
                player_won[cursor] = won_val

                # Nearest visible enemy
                if len(en_x) > 0:
                    dd = (en_x - ux) ** 2 + (en_y - uy) ** 2
                    nd = float(math.sqrt(float(dd.min())))
                else:
                    nd = 9999.0
                nearest_enemy_dist[cursor] = nd

                is_atk_flag = (int(row["flags"]) & UF_ATTACKING) != 0
                cmb_now = (nd <= 640.0) or (int(row["ground_cd"]) > 0) or (int(row["air_cd"]) > 0) or is_atk_flag
                in_combat[cursor] = 1 if cmb_now else 0

                if not cmb_now and uid in march_cmap:
                    mx, my = march_cmap[uid][0], march_cmap[uid][1]
                    if (mx - ux) ** 2 + (my - uy) ** 2 >= 32 * 32:
                        is_marching[cursor] = 1

                # Causal explicit command lookup in [frame + cmd_offset, frame + cmd_offset + cmd_window)
                win_lo = frame + cmd_offset
                win_hi = win_lo + cmd_window
                c_entry = cmd_index.get((o, uid))
                found_cmd = None
                if c_entry is not None:
                    c_frames, c_recs = c_entry
                    c_i0 = int(np.searchsorted(c_frames, win_lo, side="left"))
                    c_i1 = int(np.searchsorted(c_frames, win_hi, side="left"))
                    if c_i1 > c_i0:
                        found_cmd = c_recs[c_i0]
                        exp_cmd_count[cursor] = min(255, c_i1 - c_i0)

                if found_cmd is not None:
                    ck = int(found_cmd["cmd_kind"])
                    tx = int(found_cmd["target_x"])
                    ty = int(found_cmd["target_y"])
                    tuid = int(found_cmd["target_unit_id"])
                    exp_cmd_kind[cursor] = ck
                    exp_cmd_frame[cursor] = int(found_cmd["frame"])
                    exp_target_x[cursor] = tx
                    exp_target_y[cursor] = ty
                    exp_target_uid[cursor] = tuid
                    exp_sel_size[cursor] = int(found_cmd["sel_size"])

                    eff_action_kind[cursor] = ck
                    eff_target_x[cursor] = tx
                    eff_target_y[cursor] = ty
                    eff_target_uid[cursor] = tuid
                    is_explicit[cursor] = 1
                    if ck in (1, 3, 6):
                        eff_dir8[cursor] = vec_to_dir8(tx - ux, ty - uy)
                    elif ck in (4, 5):
                        eff_dir8[cursor] = 8
                    elif ck == 2 and tx >= 0 and ty >= 0:
                        eff_dir8[cursor] = vec_to_dir8(tx - ux, ty - uy)
                else:
                    # Fallback to live order at next step (captures ongoing Move/Attack smoothly)
                    if uid in next_cmap:
                        _, _, oid, otx, oty, otuid = next_cmap[uid]
                    else:
                        oid = int(row["order_id"])
                        otx = int(row["order_target_x"])
                        oty = int(row["order_target_y"])
                        otuid = int(row["order_target_uid"])
                    ck = order_id_to_kind(oid)
                    eff_action_kind[cursor] = ck
                    eff_target_x[cursor] = otx
                    eff_target_y[cursor] = oty
                    eff_target_uid[cursor] = otuid
                    is_explicit[cursor] = 0
                    if ck in (1, 3, 6) and otx >= 0 and oty >= 0:
                        eff_dir8[cursor] = vec_to_dir8(otx - ux, oty - uy)
                    elif ck in (4, 5):
                        eff_dir8[cursor] = 8
                    elif ck == 2 and otx >= 0 and oty >= 0:
                        eff_dir8[cursor] = vec_to_dir8(otx - ux, oty - uy)

                # Multi-horizon Hindsight Squad Goal ("小旗子")
                # Local squad = own combat units within 400 px of (ux, uy) at current step
                if len(cur_uids) > 0:
                    sq_d2 = (cur_xs - ux) ** 2 + (cur_ys - uy) ** 2
                    sq_uids = cur_uids[sq_d2 <= 400.0 * 400.0]
                else:
                    sq_uids = np.array([uid], dtype=np.int32)
                n_sq = max(1, len(sq_uids))
                prev_fx, prev_fy = ux, uy
                for h_i, hi in enumerate(h_lis):
                    fut_map = cmaps[hi]
                    sx_sum = 0.0
                    sy_sum = 0.0
                    alive_cnt = 0
                    for suid in sq_uids:
                        pos_t = fut_map.get(int(suid))
                        if pos_t is not None:
                            sx_sum += pos_t[0]
                            sy_sum += pos_t[1]
                            alive_cnt += 1
                    if alive_cnt > 0:
                        fx = int(round(sx_sum / alive_cnt))
                        fy = int(round(sy_sum / alive_cnt))
                        prev_fx, prev_fy = fx, fy
                        hindsight_flag_x[cursor, h_i] = fx
                        hindsight_flag_y[cursor, h_i] = fy
                        hindsight_alive_frac[cursor, h_i] = alive_cnt / float(n_sq)
                    else:
                        # Squad wiped before horizon; anchor to last surviving centroid
                        hindsight_flag_x[cursor, h_i] = prev_fx
                        hindsight_flag_y[cursor, h_i] = prev_fy
                        hindsight_alive_frac[cursor, h_i] = 0.0

                # Multi-horizon local & global resource-value deltas (mineral + 2*gas)
                for r_i, sub_d in enumerate(r_slices):
                    if len(sub_d) == 0:
                        continue
                    vals = sub_d["value"].astype(np.float32)
                    is_own_d = (sub_d["owner"] == o)
                    global_self_val_lost[cursor, r_i] = float(vals[is_own_d].sum())
                    global_enemy_val_lost[cursor, r_i] = float(vals[~is_own_d].sum())
                    dd2 = (sub_d["x"].astype(np.float32) - ux) ** 2 + (sub_d["y"].astype(np.float32) - uy) ** 2
                    near_d = dd2 <= 800.0 * 800.0
                    if np.any(near_d):
                        local_self_val_lost[cursor, r_i] = float(vals[near_d & is_own_d].sum())
                        local_enemy_val_lost[cursor, r_i] = float(vals[near_d & (~is_own_d)].sum())

                cursor += 1

    assert cursor == total_combat, f"cursor mismatch: {cursor} != {total_combat}"
    return {
        "combat_step_idx": out_step_idx,
        "combat_unit_row_idx": out_unit_row_idx,
        "combat_frame": out_frame,
        "combat_owner": out_owner,
        "combat_uid": out_uid,
        "combat_type_id": out_type_id,
        "exp_cmd_kind": exp_cmd_kind,
        "exp_cmd_frame": exp_cmd_frame,
        "exp_target_x": exp_target_x,
        "exp_target_y": exp_target_y,
        "exp_target_uid": exp_target_uid,
        "exp_sel_size": exp_sel_size,
        "exp_cmd_count": exp_cmd_count,
        "eff_action_kind": eff_action_kind,
        "eff_dir8": eff_dir8,
        "eff_target_x": eff_target_x,
        "eff_target_y": eff_target_y,
        "eff_target_uid": eff_target_uid,
        "is_explicit": is_explicit,
        "nearest_enemy_dist": nearest_enemy_dist,
        "in_combat": in_combat,
        "is_marching": is_marching,
        "hindsight_horizons": HINDSIGHT_HORIZONS,
        "hindsight_flag_x": hindsight_flag_x,
        "hindsight_flag_y": hindsight_flag_y,
        "hindsight_alive_frac": hindsight_alive_frac,
        "reward_horizons": REWARD_HORIZONS,
        "local_enemy_val_lost": local_enemy_val_lost,
        "local_self_val_lost": local_self_val_lost,
        "global_enemy_val_lost": global_enemy_val_lost,
        "global_self_val_lost": global_self_val_lost,
        "pluto_win_prob": pluto_win_prob,
        "player_won": player_won,
    }


def extract_one_match(
    match_dir: Path,
    *,
    extractor_exe: Path,
    mpq_dir: Path,
    out_extracted: Path,
    out_skirmishes: Path,
    stride: int,
    phase: int,
    cmd_window: int,
    cmd_offset: int,
    overwrite: bool,
) -> dict:
    match_id = match_dir.name
    meta_path = match_dir / "match_meta.json"
    rep_path = match_dir / "match.rep"
    npz_path = out_extracted / f"{match_id}.npz"
    out_meta_path = out_extracted / f"{match_id}.meta.json"
    skirmish_path = out_skirmishes / f"{match_id}_skirmishes.json"

    if not overwrite and npz_path.is_file() and out_meta_path.is_file():
        return json.loads(out_meta_path.read_text(encoding="utf-8"))

    if not rep_path.is_file():
        raise FileNotFoundError(f"Missing replay: {rep_path}")
    match_meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.is_file() else {}
    if meta_path.is_file() and not match_meta.get("accepted", True):
        raise RuntimeError(f"Refusing to extract non-accepted match: {match_id}")

    t0 = time.monotonic()
    with tempfile.TemporaryDirectory(prefix=f"pluto_ext_{match_id}_") as td:
        tmp_out = Path(td)
        cmd = [
            str(extractor_exe),
            str(mpq_dir),
            str(rep_path),
            str(tmp_out),
            "--stride", str(stride),
            "--phase", str(phase),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode != 0:
            raise RuntimeError(f"Extractor failed ({res.returncode}): {res.stderr.strip() or res.stdout.strip()}")

        summary = json.loads((tmp_out / "summary.json").read_text(encoding="utf-8"))
        walk_w = int(summary["map_walk_w"])
        walk_h = int(summary["map_walk_h"])
        walk_grid = np.fromfile(tmp_out / "walk_grid.bin", dtype=np.uint8).reshape((walk_h, walk_w))
        steps = np.fromfile(tmp_out / "steps.bin", dtype=STEP_DTYPE)
        units = np.fromfile(tmp_out / "units.bin", dtype=UNIT_DTYPE)
        probes = np.fromfile(tmp_out / "terrain_probes.bin", dtype=PROBE_DTYPE)
        cmds = np.fromfile(tmp_out / "cmds.bin", dtype=CMD_DTYPE)
        deaths = np.fromfile(tmp_out / "deaths.bin", dtype=DEATH_DTYPE)

    assert len(steps) == int(summary["num_steps"])
    assert len(units) == int(summary["num_unit_rows"])
    assert len(probes) == int(summary["num_probe_rows"])
    assert len(cmds) == int(summary["num_cmd_events"])
    assert len(deaths) == int(summary["num_death_events"])

    # Map player slot owner -> match_meta p0/p1 info by name ("PlutoA" / "PlutoB")
    owner_meta: dict[int, dict] = {}
    start_locs = np.zeros((2, 2), dtype=np.int16)
    for idx_p, pinfo in enumerate(summary["players"]):
        owner = int(pinfo["owner"])
        pname = pinfo["name"]
        if idx_p < 2:
            start_locs[idx_p, 0] = int(pinfo["start_x"])
            start_locs[idx_p, 1] = int(pinfo["start_y"])
        side_key = "p0" if pname == "PlutoA" else ("p1" if pname == "PlutoB" else f"p{idx_p}")
        side_blob = match_meta.get(side_key, {})
        end_rec = side_blob.get("end") or {}
        start_rec = side_blob.get("start") or {}
        owner_meta[owner] = {
            "side": side_key,
            "name": pname,
            "bo": start_rec.get("bo", "unknown"),
            "won": end_rec.get("result") == "win",
            "win_traj": end_rec.get("win_traj"),
            "frames": end_rec.get("frames"),
        }

    end_frame = int(summary["end_frame"])
    labels = build_combat_labels_and_hindsight(
        steps=steps,
        units=units,
        cmds=cmds,
        deaths=deaths,
        stride=stride,
        cmd_window=cmd_window,
        cmd_offset=cmd_offset,
        owner_meta=owner_meta,
        end_frame=end_frame,
    )

    # Pluto per-step outputs (a/arg/pos/u/lp/value) from the verbose infer logs, keyed by BW owner.
    pluto_parts = []
    pluto_value = np.full(len(labels["combat_frame"]), np.nan, dtype=np.float32)
    for owner, om in owner_meta.items():
        log_path = match_dir / f"{om['side']}_pluto_infer.log"
        if not log_path.is_file():
            continue
        ps = parse_infer_log(log_path, owner, stride)
        pluto_parts.append(ps)
        if len(ps) == 0:
            continue
        by_step = np.full(int(ps["step"].max()) + 1, np.nan, dtype=np.float32)
        by_step[ps["step"]] = ps["value"]
        sel = np.flatnonzero(labels["combat_owner"] == owner)
        si = labels["combat_frame"][sel] // stride
        ok = si < len(by_step)
        pluto_value[sel[ok]] = by_step[si[ok]]
    pluto_steps = np.concatenate(pluto_parts) if pluto_parts else np.empty(0, dtype=PLUTO_STEP_DTYPE)
    labels["pluto_steps"] = pluto_steps
    labels["pluto_value"] = pluto_value

    out_extracted.mkdir(parents=True, exist_ok=True)
    out_skirmishes.mkdir(parents=True, exist_ok=True)

    np.savez_compressed(
        npz_path,
        walk_grid=walk_grid,
        start_locations=start_locs,
        steps=steps,
        units=units,
        terrain_probes=probes,
        cmds=cmds,
        deaths=deaths,
        **labels,
    )

    skirmishes = extract_skirmishes(
        match_id=match_id,
        map_name=match_meta.get("map") or summary["map_name"],
        steps=steps,
        units=units,
    )
    skirmish_path.write_text(json.dumps(skirmishes, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Quick alignment & label diagnostics for metadata
    n_combat = len(labels["combat_frame"])
    n_explicit = int(labels["is_explicit"].sum())
    n_in_combat = int(labels["in_combat"].sum())
    n_marching = int(labels["is_marching"].sum())
    n_exp_in_combat = int(((labels["is_explicit"] == 1) & (labels["in_combat"] == 1)).sum())

    ext_meta = {
        "schema_version": SCHEMA_VERSION,
        "match_id": match_id,
        "map": match_meta.get("map") or summary["map_name"],
        "end_frame": end_frame,
        "simulated_frames": int(summary["simulated_frames"]),
        "stride": stride,
        "phase": phase,
        "cmd_window": cmd_window,
        "cmd_offset": cmd_offset,
        "npz_file": npz_path.name,
        "npz_bytes": npz_path.stat().st_size,
        "skirmish_count": len(skirmishes),
        "extract_seconds": round(time.monotonic() - t0, 2),
        "counts": {
            "steps": len(steps),
            "unit_rows": len(units),
            "combat_samples": n_combat,
            "in_combat_samples": n_in_combat,
            "marching_samples": n_marching,
            "explicit_cmd_samples": n_explicit,
            "explicit_in_combat_samples": n_exp_in_combat,
            "raw_cmd_events": len(cmds),
            "death_events": len(deaths),
            "pluto_steps": {str(o): int((pluto_steps["owner"] == o).sum()) for o in owner_meta},
            "combat_samples_with_value": int(np.isfinite(pluto_value).sum()),
        },
        "players": summary["players"],
        "owner_meta": {str(k): {kk: vv for kk, vv in v.items() if kk != "win_traj"} for k, v in owner_meta.items()},
    }
    out_meta_path.write_text(json.dumps(ext_meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(
        f"[EXTRACT] {match_id}: {end_frame}f -> {n_combat:,} combat samples "
        f"(in_combat={n_in_combat:,}, march={n_marching:,}, explicit={n_explicit:,}), "
        f"{len(skirmishes)} skirmishes, {npz_path.stat().st_size / (1024*1024):.2f} MB ({ext_meta['extract_seconds']}s)",
        flush=True,
    )
    return ext_meta


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw-dir", type=Path, default=DISTILL_ROOT / "data/raw_replays")
    parser.add_argument("--out-dir", type=Path, default=DISTILL_ROOT / "data/extracted")
    parser.add_argument("--skirmish-dir", type=Path, default=DISTILL_ROOT / "data/skirmishes")
    parser.add_argument("--extractor", type=Path, default=DEFAULT_EXTRACTOR)
    parser.add_argument("--mpq-dir", type=Path, default=DEFAULT_MPQ_DIR)
    parser.add_argument("--stride", type=int, default=6)
    parser.add_argument("--phase", type=int, default=0)
    parser.add_argument("--cmd-window", type=int, default=6)
    parser.add_argument("--cmd-offset", type=int, default=0, help="Causal frame offset for command matching")
    parser.add_argument("--match-id", default="", help="Extract only one specific match_id")
    parser.add_argument("--list", type=Path, default=None, help="Text file with one match_id per line (a fixed snapshot)")
    parser.add_argument("--jobs", type=int, default=1, help="Parallel worker processes")
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()

    if not args.extractor.is_file():
        raise FileNotFoundError(f"Extractor binary not found: {args.extractor} (run scripts/build_extractor.ps1)")

    if args.match_id:
        match_dirs = [args.raw_dir / args.match_id]
    elif args.list:
        ids = [s.strip() for s in args.list.read_text(encoding="utf-8").splitlines() if s.strip()]
        match_dirs = [args.raw_dir / i for i in ids]
    else:
        match_dirs = sorted([p for p in args.raw_dir.iterdir() if p.is_dir() and (p / "match.rep").is_file()])

    if not match_dirs:
        print(f"No accepted replay folders found in {args.raw_dir}")
        return 0

    kw = dict(
        extractor_exe=args.extractor,
        mpq_dir=args.mpq_dir,
        out_extracted=args.out_dir,
        out_skirmishes=args.skirmish_dir,
        stride=args.stride,
        phase=args.phase,
        cmd_window=args.cmd_window,
        cmd_offset=args.cmd_offset,
        overwrite=args.overwrite,
    )
    results, failures = [], []
    with ProcessPoolExecutor(max_workers=max(1, args.jobs)) as ex:
        futs = {ex.submit(extract_one_match, md, **kw): md.name for md in match_dirs}
        for fut in as_completed(futs):
            try:
                results.append(fut.result())
            except Exception as e:  # one bad replay must not stop a 1000-match run
                failures.append({"match_id": futs[fut], "error": f"{type(e).__name__}: {e}"})
                print(f"[FAIL] {futs[fut]}: {type(e).__name__}: {e}", flush=True)

    report = {"requested": len(match_dirs), "extracted": len(results), "failed": failures}
    args.out_dir.mkdir(parents=True, exist_ok=True)
    (args.out_dir / "extract_report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"\nExtracted {len(results)}/{len(match_dirs)} matches into {args.out_dir} ({len(failures)} failed)")
    return 0


if __name__ == "__main__":
    sys.exit(main())

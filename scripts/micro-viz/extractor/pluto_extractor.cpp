// Headless header-only OpenBW trajectory extractor for Pluto vs Pluto distillation.
// Compiles identically on Windows (MSVC x64) and Linux (g++/clang++ -O3 -std=c++17).
//
// Outputs packed little-endian binary tables into <out_dir>:
//   summary.json        - match metadata, player end-states, zero-desync/FoW verification stats
//   walk_grid.bin       - uint8[walk_h * walk_w]: bit0=walkable, bits1..2=ground_height(0..3)
//   steps.bin           - StepRecord[] (44 bytes each)
//   units.bin           - UnitRecord[] (52 bytes each, strictly legal FoW per owner)
//   terrain_probes.bin  - TerrainProbeRecord[] (24 bytes each, 8-dir dynamic terrain+building probes)
//   cmds.bin            - CmdEventRecord[] (24 bytes each, exact 1-frame combat commands from .rep)
//   deaths.bin          - DeathEventRecord[] (20 bytes each, exact unit death events for resource deltas)

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "replay.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace fs = std::filesystem;

#pragma pack(push, 1)
struct StepRecord {
    int32_t frame;
    uint8_t owner;
    uint8_t race;
    uint16_t upgrades_mask;
    int32_t minerals;
    int32_t gas;
    uint16_t supply_used;
    uint16_t supply_total;
    int32_t own_army_value;
    int32_t vis_enemy_army_value;
    uint32_t unit_row_start;
    uint32_t unit_row_end;
    uint32_t probe_row_start;
    uint32_t probe_row_end;
};

struct UnitRecord {
    uint16_t unit_id;
    uint16_t type_id;
    uint8_t is_self;
    uint8_t flags;
    int16_t x;
    int16_t y;
    int16_t vx;
    int16_t vy;
    uint8_t heading;
    uint8_t ground_height;
    int16_t hp;
    int16_t max_hp;
    int16_t shields;
    int16_t max_shields;
    int16_t energy;
    uint8_t ground_cd;
    uint8_t air_cd;
    uint8_t spell_cd;
    uint8_t is_moving;
    uint16_t ground_range;
    uint16_t air_range;
    uint16_t unit_value;
    uint8_t order_id;
    uint8_t ammo_count;
    int16_t order_target_x;
    int16_t order_target_y;
    int32_t order_target_uid;
    int32_t probe_idx;
    uint16_t reserved;
};

struct TerrainProbeRecord {
    uint8_t flags[8];
    int8_t hdiff_32[8];
    int8_t hdiff_96[8];
};

struct CmdEventRecord {
    int32_t frame;
    uint8_t owner;
    uint8_t action_id;
    uint8_t cmd_kind;
    uint8_t resolved_order_id;
    uint16_t unit_id;
    uint16_t unit_type_id;
    int16_t target_x;
    int16_t target_y;
    int32_t target_unit_id;
    uint8_t sel_size;
    uint8_t target_flags;
    uint16_t reserved;
};

struct DeathEventRecord {
    int32_t frame;
    uint8_t owner;
    uint8_t flags;
    uint16_t unit_id;
    uint16_t type_id;
    int16_t x;
    int16_t y;
    uint16_t mineral_cost;
    uint16_t gas_cost;
    uint16_t value;
};
#pragma pack(pop)

static_assert(sizeof(StepRecord) == 44, "StepRecord size must be 44");
static_assert(sizeof(UnitRecord) == 52, "UnitRecord size must be 52");
static_assert(sizeof(TerrainProbeRecord) == 24, "TerrainProbeRecord size must be 24");
static_assert(sizeof(CmdEventRecord) == 24, "CmdEventRecord size must be 24");
static_assert(sizeof(DeathEventRecord) == 20, "DeathEventRecord size must be 20");

static bool file_exists_ci(const std::string& dir, const std::string& name, std::string& resolved) {
    fs::path p = fs::path(dir) / name;
    if (fs::exists(p)) { resolved = p.string(); return true; }
    std::string upper = name;
    for (char& c : upper) c = (char)std::toupper((unsigned char)c);
    p = fs::path(dir) / upper;
    if (fs::exists(p)) { resolved = p.string(); return true; }
    std::string lower = name;
    for (char& c : lower) c = (char)std::tolower((unsigned char)c);
    p = fs::path(dir) / lower;
    if (fs::exists(p)) { resolved = p.string(); return true; }
    return false;
}

static bwgame::data_loading::data_files_loader<> load_mpqs(const std::string& dir) {
    bwgame::data_loading::data_files_loader<> loader;
    const char* names[3] = {"Patch_rt.mpq", "BrooDat.mpq", "StarDat.mpq"};
    for (const char* n : names) {
        std::string resolved;
        if (!file_exists_ci(dir, n, resolved)) {
            throw std::runtime_error(std::string("Missing MPQ file: ") + n + " in " + dir);
        }
        loader.add_mpq_file(resolved);
    }
    return loader;
}

static std::string json_escape(const std::string& s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') { out.push_back('\\'); out.push_back((char)c); }
        else if (c == '\n') out += "\\n";
        else if (c == '\r') out += "\\r";
        else if (c == '\t') out += "\\t";
        else if (c >= 32) out.push_back((char)c);
    }
    out.push_back('"');
    return out;
}

static inline int16_t clamp_i16(int v) {
    if (v < -32768) return -32768;
    if (v > 32767) return 32767;
    return (int16_t)v;
}

static inline uint8_t clamp_u8(int v) {
    if (v < 0) return 0;
    if (v > 255) return 255;
    return (uint8_t)v;
}

// 8 compass directions: E, SE, S, SW, W, NW, N, NE
static constexpr double DIR_DX[8] = {1.0,  0.70710678, 0.0, -0.70710678, -1.0, -0.70710678,  0.0,  0.70710678};
static constexpr double DIR_DY[8] = {0.0,  0.70710678, 1.0,  0.70710678,  0.0, -0.70710678, -1.0, -0.70710678};
static constexpr int PROBE_RADII[3] = {32, 64, 96};

struct ExtractorReplayFuncs : bwgame::replay_functions {
    using bwgame::replay_functions::replay_functions;

    std::vector<int> active_owners;
    std::vector<StepRecord> steps;
    std::vector<UnitRecord> units;
    std::vector<TerrainProbeRecord> probes;
    std::vector<CmdEventRecord> cmds;
    std::vector<DeathEventRecord> deaths;

    struct PlayerAudit {
        int total_combat_cmds = 0;
        int attack_unit_cmds = 0;
        int attack_target_alive = 0;
        int attack_target_enemy = 0;
        int attack_target_visible = 0;
        int attack_target_invisible = 0;
        int attack_target_detected = 0;
        int attack_target_missing = 0;
        std::array<int, 6> cmd_frame_mod6{};
        std::map<int, int> cmd_kind_counts;
    };
    std::array<PlayerAudit, 8> audit;

    int stride = 6;
    int phase = 0;

    bool is_combat_unit(const bwgame::unit_t* u) const {
        if (!u || !u->unit_type) return false;
        if (ut_worker(u) || ut_building(u)) return false;
        auto tid = u->unit_type->id;
        if (tid == bwgame::UnitTypes::Protoss_Interceptor || tid == bwgame::UnitTypes::Protoss_Scarab) return false;
        if (tid == bwgame::UnitTypes::Zerg_Larva || tid == bwgame::UnitTypes::Zerg_Egg) return false;
        if (tid == bwgame::UnitTypes::Terran_Vulture_Spider_Mine) return false;
        return true;
    }

    static uint16_t compute_unit_value(const bwgame::unit_type_t* ut) {
        if (!ut) return 0;
        int v = ut->mineral_cost + 2 * ut->gas_cost;
        return v > 0 ? (uint16_t)std::min(v, 65535) : 0;
    }

    uint16_t encode_upgrades(int owner) const {
        uint16_t m = 0;
        const auto& up = st.upgrade_levels.at(owner);
        if (up[bwgame::UpgradeTypes::Singularity_Charge] > 0) m |= (1u << 0);
        if (up[bwgame::UpgradeTypes::Leg_Enhancements] > 0) m |= (1u << 1);
        m |= (uint16_t)((std::min(3, up[bwgame::UpgradeTypes::Protoss_Ground_Weapons]) & 3) << 2);
        m |= (uint16_t)((std::min(3, up[bwgame::UpgradeTypes::Protoss_Ground_Armor]) & 3) << 4);
        m |= (uint16_t)((std::min(3, up[bwgame::UpgradeTypes::Protoss_Plasma_Shields]) & 3) << 6);
        if (up[bwgame::UpgradeTypes::Gravitic_Boosters] > 0) m |= (1u << 8);
        if (up[bwgame::UpgradeTypes::Sensor_Array] > 0) m |= (1u << 9);
        if (up[bwgame::UpgradeTypes::Gravitic_Drive] > 0) m |= (1u << 10);
        if (up[bwgame::UpgradeTypes::Reaver_Capacity] > 0) m |= (1u << 11);
        if (st.tech_researched.at(owner)[bwgame::TechTypes::Psionic_Storm]) m |= (1u << 12);
        return m;
    }

    bool tile_is_unoccupied(int px, int py) const {
        if (px < 0 || py < 0) return false;
        size_t tx = (size_t)(px / 32);
        size_t ty = (size_t)(py / 32);
        if (tx >= game_st.map_tile_width || ty >= game_st.map_tile_height) return false;
        return (st.tiles[ty * game_st.map_tile_width + tx].flags & bwgame::tile_t::flag_occupied) == 0;
    }

    TerrainProbeRecord compute_terrain_probe(bwgame::xy pos) const {
        TerrainProbeRecord rec{};
        int h_self = get_ground_height_at(pos);
        int max_px = (int)game_st.map_width;
        int max_py = (int)game_st.map_height;
        for (int d = 0; d < 8; ++d) {
            uint8_t fl = 0;
            int8_t hd32 = 0, hd96 = 0;
            for (int r_idx = 0; r_idx < 3; ++r_idx) {
                int r = PROBE_RADII[r_idx];
                int nx = pos.x + (int)std::lround(DIR_DX[d] * r);
                int ny = pos.y + (int)std::lround(DIR_DY[d] * r);
                bool in_b = (nx >= 0 && ny >= 0 && nx < max_px && ny < max_py);
                bool walk = in_b && is_walkable(bwgame::xy(nx, ny));
                bool unocc = in_b && tile_is_unoccupied(nx, ny);
                if (walk) fl |= (uint8_t)(1u << r_idx);
                if (unocc) fl |= (uint8_t)(1u << (3 + r_idx));
                if (r_idx == 1 && walk && unocc) fl |= (1u << 6);
                if (r_idx == 2 && in_b) fl |= (1u << 7);
                int h = in_b ? get_ground_height_at(bwgame::xy(nx, ny)) : h_self;
                int dh = std::max(-3, std::min(3, h - h_self));
                if (r_idx == 0) hd32 = (int8_t)dh;
                if (r_idx == 2) hd96 = (int8_t)dh;
            }
            rec.flags[d] = fl;
            rec.hdiff_32[d] = hd32;
            rec.hdiff_96[d] = hd96;
        }
        return rec;
    }

    uint8_t classify_cmd_kind(int action_id, int resolved_oid, bool has_enemy_target) const {
        if (action_id == 43 ||
            resolved_oid == (int)bwgame::Orders::HoldPosition ||
            resolved_oid == (int)bwgame::Orders::ReaverHoldPosition ||
            resolved_oid == (int)bwgame::Orders::CarrierHoldPosition) return 4; // HOLD
        if (action_id == 26 ||
            resolved_oid == (int)bwgame::Orders::Stop ||
            resolved_oid == (int)bwgame::Orders::ReaverStop ||
            resolved_oid == (int)bwgame::Orders::CarrierStop) return 5;        // STOP
        if (resolved_oid == (int)bwgame::Orders::Patrol) return 6;              // PATROL
        if (resolved_oid == (int)bwgame::Orders::AttackUnit ||
            resolved_oid == (int)bwgame::Orders::MoveToAttack ||
            resolved_oid == (int)bwgame::Orders::AttackTile ||
            resolved_oid == (int)bwgame::Orders::ReaverAttack ||
            resolved_oid == (int)bwgame::Orders::ReaverMoveToAttack ||
            resolved_oid == (int)bwgame::Orders::ReaverFight ||
            resolved_oid == (int)bwgame::Orders::CarrierAttack ||
            resolved_oid == (int)bwgame::Orders::CarrierMoveToAttack ||
            resolved_oid == (int)bwgame::Orders::CarrierFight ||
            (action_id == 20 && has_enemy_target)) return 2;                    // ATTACK_UNIT
        if (resolved_oid == (int)bwgame::Orders::AttackMove) return 3;          // ATTACK_MOVE
        if (resolved_oid == (int)bwgame::Orders::Move ||
            resolved_oid == (int)bwgame::Orders::Follow ||
            resolved_oid == (int)bwgame::Orders::ReaverCarrierMove) return 1;   // MOVE
        return 7;                                                               // ABILITY_OR_OTHER
    }

    void on_unit_destroy(bwgame::unit_t* u) override {
        if (u && u->unit_type && u->owner >= 0 && u->owner < 8) {
            DeathEventRecord d{};
            d.frame = st.current_frame;
            d.owner = (uint8_t)u->owner;
            uint8_t fl = 0;
            if (u_completed(u)) fl |= 1;
            if (ut_building(u)) fl |= 2;
            if (ut_worker(u)) fl |= 4;
            if (is_combat_unit(u)) fl |= 8;
            d.flags = fl;
            d.unit_id = get_unit_id(u).raw_value;
            d.type_id = (uint16_t)u->unit_type->id;
            d.x = u->sprite ? clamp_i16(u->sprite->position.x) : -1;
            d.y = u->sprite ? clamp_i16(u->sprite->position.y) : -1;
            d.mineral_cost = (uint16_t)std::max(0, u->unit_type->mineral_cost);
            d.gas_cost = (uint16_t)std::max(0, u->unit_type->gas_cost);
            d.value = compute_unit_value(u->unit_type);
            deaths.push_back(d);
        }
        bwgame::replay_functions::on_unit_destroy(u);
    }

    void snapshot_state_for_owner(int owner) {
        StepRecord sr{};
        sr.frame = st.current_frame;
        sr.owner = (uint8_t)owner;
        sr.race = (uint8_t)st.players[owner].race;
        sr.upgrades_mask = encode_upgrades(owner);
        sr.minerals = st.current_minerals[owner];
        sr.gas = st.current_gas[owner];
        int ridx = (int)st.players[owner].race;
        if (ridx < 0 || ridx > 2) ridx = 2;
        sr.supply_used = (uint16_t)std::max<int>(0, st.supply_used[owner][ridx].raw_value);
        sr.supply_total = (uint16_t)std::max<int>(0, st.supply_available[owner][ridx].raw_value);
        sr.unit_row_start = (uint32_t)units.size();
        sr.probe_row_start = (uint32_t)probes.size();

        int own_army_val = 0;
        int vis_enemy_val = 0;

        auto emit_unit = [&](const bwgame::unit_t* u, bool is_self) {
            if (!u || !u->sprite || !u->unit_type || unit_dead(u) || us_hidden(u)) return;
            if (!is_self) {
                // STRICT LEGAL FOG-OF-WAR GATE
                if ((u->sprite->visibility_flags & (1u << owner)) == 0) return;
            }
            UnitRecord ur{};
            ur.unit_id = get_unit_id(u).raw_value;
            ur.type_id = (uint16_t)u->unit_type->id;
            ur.is_self = is_self ? 1 : 0;

            bool completed = u_completed(u);
            bool bld = ut_building(u);
            bool wrk = ut_worker(u);
            bool cmb = is_combat_unit(u);
            bool fly = u_flying(u);
            bool clk = (u->status_flags & (bwgame::unit_t::status_flag_cloaked | bwgame::unit_t::status_flag_requires_detector)) != 0;
            bool det = is_self ? true : (!unit_is_undetected(u, owner));
            bool atk = (u->order_type && (u->order_type->id == bwgame::Orders::AttackUnit ||
                                          u->order_type->id == bwgame::Orders::AttackTile ||
                                          u->order_type->id == bwgame::Orders::ReaverAttack ||
                                          u->order_type->id == bwgame::Orders::CarrierAttack)) ||
                       (u->ground_weapon_cooldown > 0) || (u->air_weapon_cooldown > 0);
            ur.flags = (uint8_t)(
                (completed ? 1 : 0) |
                (bld ? 2 : 0) |
                (wrk ? 4 : 0) |
                (cmb ? 8 : 0) |
                (fly ? 16 : 0) |
                (clk ? 32 : 0) |
                (det ? 64 : 0) |
                (atk ? 128 : 0)
            );

            ur.x = clamp_i16(u->sprite->position.x);
            ur.y = clamp_i16(u->sprite->position.y);
            ur.vx = clamp_i16(u->velocity.x.raw_value);
            ur.vy = clamp_i16(u->velocity.y.raw_value);
            ur.heading = (uint8_t)(u->heading.raw_value & 0xFF);
            ur.ground_height = (uint8_t)get_ground_height_at(u->sprite->position);

            ur.hp = clamp_i16(u->hp.integer_part());
            ur.max_hp = clamp_i16(u->unit_type->hitpoints.integer_part());
            ur.shields = clamp_i16(u->shield_points.integer_part());
            ur.max_shields = clamp_i16(u->unit_type->shield_points);
            ur.energy = clamp_i16(u->energy.integer_part());

            ur.ground_cd = clamp_u8(u->ground_weapon_cooldown);
            ur.air_cd = clamp_u8(u->air_weapon_cooldown);
            ur.spell_cd = clamp_u8(u->spell_cooldown);
            ur.is_moving = (u->current_speed.raw_value > 0) ? 1 : 0;

            const auto* gw = unit_or_subunit_ground_weapon(u);
            const auto* aw = unit_or_subunit_air_weapon(u);
            ur.ground_range = gw ? (uint16_t)std::max(0, weapon_max_range(u, gw)) : 0;
            ur.air_range = aw ? (uint16_t)std::max(0, weapon_max_range(u, aw)) : 0;
            ur.unit_value = compute_unit_value(u->unit_type);

            if (is_self) {
                ur.order_id = u->order_type ? (uint8_t)u->order_type->id : 0;
                if (u->unit_type->id == bwgame::UnitTypes::Protoss_Reaver) {
                    ur.ammo_count = clamp_u8((int)u->reaver.inside_count);
                } else if (u->unit_type->id == bwgame::UnitTypes::Protoss_Carrier) {
                    ur.ammo_count = clamp_u8((int)(u->carrier.inside_count + u->carrier.outside_count));
                } else {
                    ur.ammo_count = 0;
                }
                ur.order_target_x = clamp_i16(u->order_target.pos.x);
                ur.order_target_y = clamp_i16(u->order_target.pos.y);
                ur.order_target_uid = (u->order_target.unit && !unit_dead(u->order_target.unit))
                                          ? (int32_t)get_unit_id(u->order_target.unit).raw_value
                                          : -1;
                if (cmb && completed) {
                    own_army_val += ur.unit_value;
                    ur.probe_idx = (int32_t)probes.size();
                    probes.push_back(compute_terrain_probe(u->sprite->position));
                } else {
                    ur.probe_idx = -1;
                }
            } else {
                // Do not leak hidden enemy internal orders!
                ur.order_id = 0;
                ur.ammo_count = 0;
                ur.order_target_x = -1;
                ur.order_target_y = -1;
                ur.order_target_uid = -1;
                ur.probe_idx = -1;
                if (cmb && completed) vis_enemy_val += ur.unit_value;
            }
            units.push_back(ur);
        };

        // Own units
        for (bwgame::unit_t* u : ptr(st.player_units[owner])) {
            emit_unit(u, true);
        }
        // Legally visible enemy units (all other active owners)
        for (int other : active_owners) {
            if (other == owner) continue;
            for (bwgame::unit_t* u : ptr(st.player_units[other])) {
                emit_unit(u, false);
            }
        }

        sr.own_army_value = own_army_val;
        sr.vis_enemy_army_value = vis_enemy_val;
        sr.unit_row_end = (uint32_t)units.size();
        sr.probe_row_end = (uint32_t)probes.size();
        steps.push_back(sr);
    }

    void execute_and_record_actions() {
        uint8_t* begin = replay_st.actions_data_buffer.data();
        uint8_t* end = begin + replay_st.actions_data_buffer.size();
        if (st.current_frame != action_st.next_action_frame) return;
        while (action_st.actions_data_position != size_t(end - begin)) {
            bwgame::data_loading::data_reader_le r(begin + action_st.actions_data_position, end);
            int frame = r.get<int32_t>();
            if (frame != st.current_frame) {
                action_st.next_action_frame = frame;
                return;
            }
            size_t actions_size = r.get<uint8_t>();
            const uint8_t* ptr = r.get_n(actions_size);
            const uint8_t* pkt_end = ptr + actions_size;
            bwgame::data_loading::data_reader_le r2(ptr, pkt_end);
            while (r2.ptr != pkt_end) {
                const uint8_t* action_start = r2.ptr;
                int player_id = r2.get<uint8_t>();
                auto it = std::find(action_st.player_id.begin(), action_st.player_id.end(), player_id);
                if (it == action_st.player_id.end()) {
                    bwgame::error("execute_action: player id %d not found", player_id);
                }
                int owner = (int)(it - action_st.player_id.begin());
                int action_id = r2.get<uint8_t>();

                int raw_x = -1, raw_y = -1;
                bwgame::unit_t* raw_target = nullptr;
                bool queued = false;
                bool is_unit_order_action = (action_id == 20 || action_id == 21 || action_id == 26 || action_id == 43 ||
                                             action_id == 40 || action_id == 41 || action_id == 42);
                std::vector<bwgame::unit_t*> sel_snapshot;
                if (is_unit_order_action && owner >= 0 && owner < 8) {
                    for (bwgame::unit_t* u : selected_units(owner)) {
                        sel_snapshot.push_back(u);
                    }
                    bwgame::data_loading::data_reader_le peek(r2.ptr, pkt_end);
                    if (action_id == 20) {
                        raw_x = peek.get<int16_t>();
                        raw_y = peek.get<int16_t>();
                        raw_target = get_unit(bwgame::unit_id(peek.get<uint16_t>()));
                        peek.get<uint16_t>(); // target_unit_type
                        queued = peek.get<uint8_t>() != 0;
                    } else if (action_id == 21) {
                        raw_x = peek.get<int16_t>();
                        raw_y = peek.get<int16_t>();
                        raw_target = get_unit(bwgame::unit_id(peek.get<uint16_t>()));
                        peek.get<uint16_t>(); // target_unit_type
                        peek.get<uint8_t>();  // order_id
                        queued = peek.get<uint8_t>() != 0;
                    } else if (action_id == 26 || action_id == 43 || action_id == 40) {
                        queued = peek.get<uint8_t>() != 0;
                    } else if (action_id == 41) {
                        raw_target = get_unit(bwgame::unit_id(peek.get<uint16_t>()));
                    }
                }

                // Let OpenBW execute natively
                r2.ptr = action_start + 1;
                read_action(owner, r2);

                if (is_unit_order_action && owner >= 0 && owner < 8 && !sel_snapshot.empty()) {
                    auto& pa = audit[owner];
                    for (bwgame::unit_t* u : sel_snapshot) {
                        if (!is_combat_unit(u) || unit_dead(u)) continue;
                        ++pa.total_combat_cmds;
                        pa.cmd_frame_mod6[st.current_frame % 6]++;

                        int resolved_oid = u->order_type ? (int)u->order_type->id : 0;
                        bwgame::unit_t* eff_target = u->order_target.unit ? u->order_target.unit : raw_target;
                        bool tgt_exists = (eff_target != nullptr && !unit_dead(eff_target));
                        bool tgt_enemy = tgt_exists && unit_target_is_enemy(u, eff_target);
                        bool tgt_vis = tgt_exists && eff_target->sprite && ((eff_target->sprite->visibility_flags & (1u << owner)) != 0);
                        bool tgt_det = tgt_exists && !unit_is_undetected(eff_target, owner);

                        uint8_t kind = classify_cmd_kind(action_id, resolved_oid, tgt_enemy);
                        pa.cmd_kind_counts[(int)kind]++;

                        if (kind == 2 && eff_target) {
                            ++pa.attack_unit_cmds;
                            if (tgt_exists) {
                                ++pa.attack_target_alive;
                                if (tgt_enemy) ++pa.attack_target_enemy;
                                if (tgt_vis) ++pa.attack_target_visible;
                                else ++pa.attack_target_invisible;
                                if (tgt_det) ++pa.attack_target_detected;
                            } else {
                                ++pa.attack_target_missing;
                            }
                        }

                        CmdEventRecord cr{};
                        cr.frame = st.current_frame;
                        cr.owner = (uint8_t)owner;
                        cr.action_id = (uint8_t)action_id;
                        cr.cmd_kind = kind;
                        cr.resolved_order_id = (uint8_t)resolved_oid;
                        cr.unit_id = get_unit_id(u).raw_value;
                        cr.unit_type_id = (uint16_t)u->unit_type->id;
                        if (raw_x >= 0 && raw_y >= 0) {
                            cr.target_x = clamp_i16(raw_x);
                            cr.target_y = clamp_i16(raw_y);
                        } else if (tgt_exists && eff_target->sprite) {
                            cr.target_x = clamp_i16(eff_target->sprite->position.x);
                            cr.target_y = clamp_i16(eff_target->sprite->position.y);
                        } else {
                            cr.target_x = clamp_i16(u->order_target.pos.x);
                            cr.target_y = clamp_i16(u->order_target.pos.y);
                        }
                        cr.target_unit_id = tgt_exists ? (int32_t)get_unit_id(eff_target).raw_value : -1;
                        cr.sel_size = clamp_u8((int)sel_snapshot.size());
                        cr.target_flags = (uint8_t)(
                            (tgt_exists ? 1 : 0) |
                            (tgt_enemy ? 2 : 0) |
                            (tgt_vis ? 4 : 0) |
                            (tgt_det ? 8 : 0) |
                            (queued ? 16 : 0)
                        );
                        cr.reserved = 0;
                        cmds.push_back(cr);
                    }
                }
            }
            action_st.actions_data_position = (size_t)(pkt_end - begin);
        }
    }

    void step_frame() {
        if (st.current_frame == replay_st.end_frame) return;
        // CAUSAL ORDER: snapshot state BEFORE executing commands on this frame!
        if ((st.current_frame % stride) == phase) {
            for (int owner : active_owners) {
                snapshot_state_for_owner(owner);
            }
        }
        execute_and_record_actions();
        state_functions::next_frame();
    }
};

template <typename T>
static void write_vec(const fs::path& path, const std::vector<T>& v) {
    std::ofstream f(path, std::ios::binary);
    if (!f) throw std::runtime_error("Failed to open for write: " + path.string());
    if (!v.empty()) {
        f.write(reinterpret_cast<const char*>(v.data()), (std::streamsize)(v.size() * sizeof(T)));
    }
    if (!f) throw std::runtime_error("Write failed: " + path.string());
}

int main(int argc, char** argv) {
    if (argc < 4) {
        std::fprintf(stderr, "Usage: pluto_extractor <mpq_dir> <replay.rep> <out_dir> [--stride 6] [--phase 0]\n");
        return 2;
    }
    try {
        std::string mpq_dir = argv[1];
        std::string rep_path = argv[2];
        fs::path out_dir = argv[3];
        int stride = 6;
        int phase = 0;
        for (int i = 4; i < argc; ++i) {
            if (std::strcmp(argv[i], "--stride") == 0 && i + 1 < argc) stride = std::atoi(argv[++i]);
            else if (std::strcmp(argv[i], "--phase") == 0 && i + 1 < argc) phase = std::atoi(argv[++i]);
        }
        if (stride < 1) stride = 6;
        phase = ((phase % stride) + stride) % stride;

        fs::create_directories(out_dir);

        auto loader = load_mpqs(mpq_dir);
        auto global_st = std::make_unique<bwgame::global_state>();
        auto game_st = std::make_unique<bwgame::game_state>();
        auto st = std::make_unique<bwgame::state>();
        st->global = global_st.get();
        st->game = game_st.get();
        bwgame::global_init(*global_st, loader);

        bwgame::action_state action_st;
        bwgame::replay_state replay_st;
        ExtractorReplayFuncs funcs(*st, action_st, replay_st);
        funcs.stride = stride;
        funcs.phase = phase;
        funcs.load_replay_file(rep_path);

        for (int p = 0; p < 8; ++p) {
            if (!replay_st.player_name[p].empty() &&
                st->players[p].controller == bwgame::player_t::controller_occupied) {
                funcs.active_owners.push_back(p);
            }
        }
        if (funcs.active_owners.size() != 2) {
            throw std::runtime_error("Expected 2 occupied players in PvP replay, got " +
                                     std::to_string(funcs.active_owners.size()));
        }

        // Export static walkability + ground height grid (walk-tile resolution: 8x8 px)
        size_t walk_w = game_st->map_tile_width * 4;
        size_t walk_h = game_st->map_tile_height * 4;
        std::vector<uint8_t> walk_grid(walk_w * walk_h, 0);
        for (size_t wy = 0; wy < walk_h; ++wy) {
            for (size_t wx = 0; wx < walk_w; ++wx) {
                bwgame::xy px((int)(wx * 8 + 4), (int)(wy * 8 + 4));
                uint8_t val = funcs.is_walkable(px) ? 1 : 0;
                uint8_t gh = (uint8_t)(funcs.get_ground_height_at(px) & 3);
                walk_grid[wy * walk_w + wx] = (uint8_t)(val | (gh << 1));
            }
        }
        write_vec(out_dir / "walk_grid.bin", walk_grid);

        // Reserve memory for speed
        size_t est_steps = (size_t)((replay_st.end_frame / stride + 2) * 2);
        funcs.steps.reserve(est_steps);
        funcs.units.reserve(est_steps * 64);
        funcs.probes.reserve(est_steps * 20);
        funcs.cmds.reserve(est_steps * 8);
        funcs.deaths.reserve(2048);

        while (!funcs.is_done()) {
            funcs.step_frame();
        }
        // Final state snapshot at end_frame
        for (int owner : funcs.active_owners) {
            funcs.snapshot_state_for_owner(owner);
        }

        write_vec(out_dir / "steps.bin", funcs.steps);
        write_vec(out_dir / "units.bin", funcs.units);
        write_vec(out_dir / "terrain_probes.bin", funcs.probes);
        write_vec(out_dir / "cmds.bin", funcs.cmds);
        write_vec(out_dir / "deaths.bin", funcs.deaths);

        // Write summary.json
        std::ofstream sj(out_dir / "summary.json");
        sj << "{\n";
        sj << "  \"schema_version\": \"pluto_pvp_raw_v1\",\n";
        sj << "  \"replay_path\": " << json_escape(rep_path) << ",\n";
        sj << "  \"map_name\": " << json_escape(replay_st.map_name.c_str()) << ",\n";
        sj << "  \"map_tile_w\": " << game_st->map_tile_width << ",\n";
        sj << "  \"map_tile_h\": " << game_st->map_tile_height << ",\n";
        sj << "  \"map_walk_w\": " << walk_w << ",\n";
        sj << "  \"map_walk_h\": " << walk_h << ",\n";
        sj << "  \"end_frame\": " << replay_st.end_frame << ",\n";
        sj << "  \"simulated_frames\": " << st->current_frame << ",\n";
        sj << "  \"stride\": " << stride << ",\n";
        sj << "  \"phase\": " << phase << ",\n";
        sj << "  \"num_steps\": " << funcs.steps.size() << ",\n";
        sj << "  \"num_unit_rows\": " << funcs.units.size() << ",\n";
        sj << "  \"num_probe_rows\": " << funcs.probes.size() << ",\n";
        sj << "  \"num_cmd_events\": " << funcs.cmds.size() << ",\n";
        sj << "  \"num_death_events\": " << funcs.deaths.size() << ",\n";
        sj << "  \"players\": [\n";
        for (size_t i = 0; i < funcs.active_owners.size(); ++i) {
            int p = funcs.active_owners[i];
            int bld = 0, wrk = 0, cmb = 0;
            for (bwgame::unit_t* u : ptr(st->player_units[p])) {
                if (funcs.ut_building(u)) ++bld;
                else if (funcs.ut_worker(u)) ++wrk;
                else if (funcs.is_combat_unit(u)) ++cmb;
            }
            const auto& pa = funcs.audit[p];
            auto sl = game_st->start_locations[p];
            sj << "    {\n";
            sj << "      \"owner\": " << p << ",\n";
            sj << "      \"name\": " << json_escape(replay_st.player_name[p].c_str()) << ",\n";
            sj << "      \"race\": " << (int)st->players[p].race << ",\n";
            sj << "      \"start_x\": " << sl.x << ",\n";
            sj << "      \"start_y\": " << sl.y << ",\n";
            sj << "      \"end_minerals\": " << st->current_minerals[p] << ",\n";
            sj << "      \"end_gas\": " << st->current_gas[p] << ",\n";
            sj << "      \"end_buildings\": " << bld << ",\n";
            sj << "      \"end_workers\": " << wrk << ",\n";
            sj << "      \"end_combat\": " << cmb << ",\n";
            sj << "      \"total_combat_cmds\": " << pa.total_combat_cmds << ",\n";
            sj << "      \"attack_unit_cmds\": " << pa.attack_unit_cmds << ",\n";
            sj << "      \"attack_target_alive\": " << pa.attack_target_alive << ",\n";
            sj << "      \"attack_target_enemy\": " << pa.attack_target_enemy << ",\n";
            sj << "      \"attack_target_visible\": " << pa.attack_target_visible << ",\n";
            sj << "      \"attack_target_invisible\": " << pa.attack_target_invisible << ",\n";
            sj << "      \"attack_target_detected\": " << pa.attack_target_detected << ",\n";
            sj << "      \"attack_target_missing\": " << pa.attack_target_missing << ",\n";
            sj << "      \"cmd_frame_mod6\": [" << pa.cmd_frame_mod6[0] << "," << pa.cmd_frame_mod6[1] << ","
               << pa.cmd_frame_mod6[2] << "," << pa.cmd_frame_mod6[3] << ","
               << pa.cmd_frame_mod6[4] << "," << pa.cmd_frame_mod6[5] << "],\n";
            sj << "      \"cmd_kind_counts\": {";
            bool first_k = true;
            for (const auto& kv : pa.cmd_kind_counts) {
                if (!first_k) sj << ",";
                first_k = false;
                sj << "\"" << kv.first << "\":" << kv.second;
            }
            sj << "}\n";
            sj << "    }" << (i + 1 < funcs.active_owners.size() ? "," : "") << "\n";
        }
        sj << "  ]\n";
        sj << "}\n";
        sj.close();

        std::printf("Extracted %s: %d frames, %zu steps, %zu units, %zu probes, %zu cmds, %zu deaths\n",
                    rep_path.c_str(), st->current_frame, funcs.steps.size(),
                    funcs.units.size(), funcs.probes.size(), funcs.cmds.size(), funcs.deaths.size());
        return 0;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "EXTRACTOR ERROR: %s\n", e.what());
        return 1;
    }
}

// Standalone header-only OpenBW probe for dissecting Pluto .rep action streams
// and verifying zero-desync simulation + legal fog-of-war alignment.
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "replay.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <map>
#include <set>
#include <string>
#include <vector>

namespace fs = std::filesystem;

static bool file_exists_ci(const std::string& dir, const std::string& name, std::string& resolved) {
    fs::path p = fs::path(dir) / name;
    if (fs::exists(p)) {
        resolved = p.string();
        return true;
    }
    std::string upper = name;
    for (char& c : upper) c = (char)std::toupper((unsigned char)c);
    p = fs::path(dir) / upper;
    if (fs::exists(p)) {
        resolved = p.string();
        return true;
    }
    std::string lower = name;
    for (char& c : lower) c = (char)std::tolower((unsigned char)c);
    p = fs::path(dir) / lower;
    if (fs::exists(p)) {
        resolved = p.string();
        return true;
    }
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

struct ProbeReplayFuncs : bwgame::replay_functions {
    using bwgame::replay_functions::replay_functions;

    struct Stats {
        std::map<int, int> action_id_counts;
        std::map<int, int> combat_order_counts;
        std::map<int, int> combat_sel_size_counts;
        std::map<int, int> combat_frame_mod6;
        std::map<int, int> combat_delta_hist;
        std::map<int, int> last_cmd_frame; // unit index -> frame
        std::map<int, int> unit_type_cmd_counts;
        int total_combat_cmds = 0;
        int attack_unit_cmds = 0;
        int attack_target_alive = 0;
        int attack_target_enemy = 0;
        int attack_target_visible = 0;
        int attack_target_detected = 0;
        int attack_target_missing = 0;
        int attack_target_invisible = 0;
        int first_combat_cmd_frame = -1;
        int last_combat_cmd_frame = -1;
        int sample_prints = 0;
    };

    std::array<Stats, 8> pstats;
    bool print_samples = true;

    bool is_combat_unit(const bwgame::unit_t* u) const {
        if (!u || !u->unit_type) return false;
        if (ut_worker(u) || ut_building(u)) return false;
        auto tid = u->unit_type->id;
        if (tid == bwgame::UnitTypes::Protoss_Interceptor || tid == bwgame::UnitTypes::Protoss_Scarab) return false;
        if (tid == bwgame::UnitTypes::Zerg_Larva || tid == bwgame::UnitTypes::Zerg_Egg) return false;
        return true;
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
                if (owner >= 0 && owner < 8) {
                    pstats[owner].action_id_counts[action_id]++;
                }

                // Peek payload before letting OpenBW execute it
                int raw_x = 0, raw_y = 0, raw_order = -1;
                bwgame::unit_t* raw_target = nullptr;
                bool is_unit_order_action = (action_id == 20 || action_id == 21 || action_id == 26 || action_id == 43);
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
                    } else if (action_id == 21) {
                        raw_x = peek.get<int16_t>();
                        raw_y = peek.get<int16_t>();
                        raw_target = get_unit(bwgame::unit_id(peek.get<uint16_t>()));
                        peek.get<uint16_t>(); // target_unit_type
                        raw_order = peek.get<uint8_t>();
                    }
                }

                // Rewind to action_id and let OpenBW execute natively
                r2.ptr = action_start + 1;
                read_action(owner, r2);

                if (is_unit_order_action && owner >= 0 && owner < 8 && !sel_snapshot.empty()) {
                    auto& ps = pstats[owner];
                    int combat_in_sel = 0;
                    for (bwgame::unit_t* u : sel_snapshot) {
                        if (is_combat_unit(u)) ++combat_in_sel;
                    }
                    if (combat_in_sel > 0) {
                        ps.combat_sel_size_counts[(int)sel_snapshot.size()]++;
                        ps.combat_frame_mod6[st.current_frame % 6]++;
                        if (ps.first_combat_cmd_frame < 0) ps.first_combat_cmd_frame = st.current_frame;
                        ps.last_combat_cmd_frame = st.current_frame;
                    }
                    for (bwgame::unit_t* u : sel_snapshot) {
                        if (!is_combat_unit(u)) continue;
                        ++ps.total_combat_cmds;
                        ps.unit_type_cmd_counts[(int)u->unit_type->id]++;
                        int resolved_oid = u->order_type ? (int)u->order_type->id : -1;
                        ps.combat_order_counts[resolved_oid]++;

                        auto prev = ps.last_cmd_frame.find((int)u->index);
                        if (prev != ps.last_cmd_frame.end()) {
                            int df = st.current_frame - prev->second;
                            int bucket = df <= 36 ? df : (df <= 120 ? (df / 6) * 6 : 999);
                            ps.combat_delta_hist[bucket]++;
                        }
                        ps.last_cmd_frame[(int)u->index] = st.current_frame;

                        bwgame::unit_t* eff_target = u->order_target.unit ? u->order_target.unit : raw_target;
                        bool is_atk = (resolved_oid == (int)bwgame::Orders::AttackUnit ||
                                       resolved_oid == (int)bwgame::Orders::AttackTile ||
                                       (action_id == 20 && raw_target && unit_target_is_enemy(u, raw_target)));
                        if (is_atk && eff_target) {
                            ++ps.attack_unit_cmds;
                            if (!unit_dead(eff_target)) {
                                ++ps.attack_target_alive;
                                if (unit_target_is_enemy(u, eff_target)) ++ps.attack_target_enemy;
                                bool vis = eff_target->sprite && ((eff_target->sprite->visibility_flags & (1u << owner)) != 0);
                                if (vis) ++ps.attack_target_visible;
                                else ++ps.attack_target_invisible;
                                bool det = !unit_is_undetected(eff_target, owner);
                                if (det) ++ps.attack_target_detected;
                            } else {
                                ++ps.attack_target_missing;
                            }
                        }

                        if (print_samples && ps.sample_prints < 25 && st.current_frame > 3000) {
                            ++ps.sample_prints;
                            std::printf("  [SAMPLE p%d f=%d] act=%d raw_ord=%d -> res_ord=%d sel=%zu uid=%zu(t=%d pos=%d,%d cd=%d) raw_xy=(%d,%d) tgt=%d(vis=%d)\n",
                                owner, st.current_frame, action_id, raw_order, resolved_oid, sel_snapshot.size(),
                                (size_t)u->index, (int)u->unit_type->id,
                                u->sprite ? u->sprite->position.x : -1, u->sprite ? u->sprite->position.y : -1,
                                u->ground_weapon_cooldown, raw_x, raw_y,
                                eff_target ? (int)eff_target->index : -1,
                                (eff_target && eff_target->sprite && ((eff_target->sprite->visibility_flags & (1u << owner)) != 0)) ? 1 : 0);
                        }
                    }
                }
            }
            action_st.actions_data_position = (size_t)(pkt_end - begin);
        }
    }

    void step_frame() {
        if (st.current_frame == replay_st.end_frame) return;
        execute_and_record_actions();
        state_functions::next_frame();
    }
};

int main(int argc, char** argv) {
    if (argc < 3) {
        std::fprintf(stderr, "Usage: rep_probe <mpq_dir> <replay.rep>\n");
        return 2;
    }
    try {
        std::string mpq_dir = argv[1];
        std::string rep_path = argv[2];

        auto loader = load_mpqs(mpq_dir);
        auto global_st = std::make_unique<bwgame::global_state>();
        auto game_st = std::make_unique<bwgame::game_state>();
        auto st = std::make_unique<bwgame::state>();
        st->global = global_st.get();
        st->game = game_st.get();
        bwgame::global_init(*global_st, loader);

        bwgame::action_state action_st;
        bwgame::replay_state replay_st;
        ProbeReplayFuncs funcs(*st, action_st, replay_st);
        funcs.load_replay_file(rep_path);

        std::printf("Loaded replay: %s\n", rep_path.c_str());
        std::printf("Map: %s (%zux%zu tiles), end_frame=%d\n",
            replay_st.map_name.c_str(), st->game->map_tile_width, st->game->map_tile_height, replay_st.end_frame);
        for (int p = 0; p < 8; ++p) {
            if (!replay_st.player_name[p].empty() || st->players[p].controller != bwgame::player_t::controller_inactive) {
                std::printf("  Slot %d: name=\"%s\" ctrl=%d race=%d force=%d\n",
                    p, replay_st.player_name[p].c_str(), st->players[p].controller, (int)st->players[p].race, st->players[p].force);
            }
        }

        while (!funcs.is_done()) {
            funcs.step_frame();
        }

        std::printf("\nSimulation completed cleanly at frame %d / %d\n", st->current_frame, replay_st.end_frame);
        for (int p = 0; p < 8; ++p) {
            if (replay_st.player_name[p].empty()) continue;
            int workers = 0, buildings = 0, combat = 0;
            for (bwgame::unit_t* u : ptr(st->player_units[p])) {
                if (funcs.ut_worker(u)) ++workers;
                else if (funcs.ut_building(u)) ++buildings;
                else ++combat;
            }
            const auto& ps = funcs.pstats[p];
            std::printf("\n=== Player %d (%s) ===\n", p, replay_st.player_name[p].c_str());
            std::printf("  End state: minerals=%d gas=%d buildings=%d workers=%d combat=%d\n",
                st->current_minerals[p], st->current_gas[p], buildings, workers, combat);
            std::printf("  Action IDs:");
            for (auto& kv : ps.action_id_counts) std::printf(" [%d]=%d", kv.first, kv.second);
            std::printf("\n  Combat cmds=%d (frames %d..%d)\n", ps.total_combat_cmds, ps.first_combat_cmd_frame, ps.last_combat_cmd_frame);
            std::printf("  Combat sel sizes:");
            for (auto& kv : ps.combat_sel_size_counts) std::printf(" [sz=%d]=%d", kv.first, kv.second);
            std::printf("\n  Combat frame%%6:");
            for (auto& kv : ps.combat_frame_mod6) std::printf(" [m%d]=%d", kv.first, kv.second);
            std::printf("\n  Combat resolved orders:");
            for (auto& kv : ps.combat_order_counts) std::printf(" [ord=%d]=%d", kv.first, kv.second);
            std::printf("\n  Combat unit types:");
            for (auto& kv : ps.unit_type_cmd_counts) std::printf(" [ut=%d]=%d", kv.first, kv.second);
            std::printf("\n  Combat delta-frame hist:");
            for (auto& kv : ps.combat_delta_hist) std::printf(" [df=%d]=%d", kv.first, kv.second);
            std::printf("\n  AttackUnit targets: total=%d alive=%d enemy=%d visible=%d invisible=%d detected=%d missing=%d\n",
                ps.attack_unit_cmds, ps.attack_target_alive, ps.attack_target_enemy,
                ps.attack_target_visible, ps.attack_target_invisible, ps.attack_target_detected, ps.attack_target_missing);
        }
        return 0;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "ERROR: %s\n", e.what());
        return 1;
    }
}

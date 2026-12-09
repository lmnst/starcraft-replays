# 微操高亮可视化回放 — 上传与交接指南

- **线上地址**：`https://lmnst.github.io/starcraft-replays/micro-viz/`
- **仓库地址**：`https://github.com/lmnst/starcraft-replays`
- **前端目录**：`site/micro-viz/`（纯静态，自动随 `main` 分支通过 GitHub Actions 发布）
- **数据目录**：`site/micro-viz/data/`（`manifest.json` + `<id>.viz.json.gz` + `reps/<id>.rep`）
- **工具目录**：`scripts/micro-viz/`

---

## 1. 功能概览

支持 **双渲染模式**（无需重新编译 OpenBW WASM）：
1. **星际原画 + 叠层**：内嵌 `../viewer/native.html`（复用仓库自带的 `site/game-data/*.mpq`），通过 `_ui_get_screen_pos(0/1)` 像素级同步透明 `<canvas>`。
2. **纯战术地形图**：基于 `walk_grid` 绘制高地/坡道/不可通行地形 + 稀疏建筑生命周期 + 血盾条，支持滚轮缩放、拖拽平移、点击查单兵详情（离线零 MPQ 可用）。

可逐项开关的叠加图层：
- **控制来源高亮**：`NN / Pluto 主力`（青/绿圆环）、`Pluto 辅助`（紫虚线环）、`C++ 代码`（琥珀色方框）、`Hold/Stop`（中心白点）
- **移动轨迹尾迹**：颜色随单位 `ctrl` 变化，可直接看出 `NN ↔ Code` 频繁交接点（可调 0–5s）
- **走位意图箭头**：`Move / Follow`（蓝实线）、`Attack-Move`（琥珀虚线）、`Patrol`（紫点线）
- **集火攻击连线**：`AttackUnit` 红线 + 多兵集火 `×N` 靶标；Pluto `a=16` 点己方 quirk 自动标蓝 `self→mv`
- **组命令脉冲**：按 `frame % 6 ∈ {4,5}` 自动合并 Pluto v2 组命令，显示 `GRP×K`
- **小旗子 (Flag)**：支持切换 `2s / 6s / 10s / 20s` 事后 Hindsight 视野（`spread > 1500 px` 自动半透明）；提供 `--sidecar` 时优先显示实测运行时小旗子
- **448px 接管圈 / 8 向地形探针 / 阵亡战损 (`-225`) / 双曲线时间轴**（兵力造价 `矿 + 2×气` + 胜率估值 + 交火片段一键跳转）

---

## 2. 环境准备

```bash
git clone https://github.com/lmnst/starcraft-replays.git
cd starcraft-replays
pip install numpy
```

- **如果你已有提取好的 `.npz`（例如 CPU 服务器 `$Z/pluto-distill/data/datasets/.../extracted/*.npz`）**：只需 `numpy`，**不需要**编译 C++ 提取器。
- **如果你要直接导入裸 `.rep` 文件**：编译一次 OpenBW 头文件提取器（产物落在 `scripts/micro-viz/extractor/build/`，已被 `.gitignore` 忽略，无需提交）：
  - **Linux / WSL / macOS**：
    ```bash
    bash scripts/micro-viz/build_extractor.sh
    # 若本机已有 OpenBW 源码目录（含 replay.h），可直接传入避免联网克隆：
    # bash scripts/micro-viz/build_extractor.sh /path/to/openbw
    ```
  - **Windows (PowerShell + MSVC x64)**：
    ```powershell
    powershell -ExecutionPolicy Bypass -File scripts/micro-viz/build_extractor.ps1
    # 若本机已有 OpenBW 源码或非默认 VS 路径：
    # ... -OpenBwDir D:\path\to\openbw -VcVars "C:\...\vcvars64.bat"
    ```
  - 仓库已自带 `site/game-data/{StarDat,BrooDat,Patch_rt}.mpq`，`export_viz.py` 会自动读取，无需手动配置 MPQ 路径。

---

## 3. 上传新回放（4 种常见场景）

`export_viz.py` 默认输出到 `site/micro-viz/data/`，会自动生成 `<id>.viz.json.gz`、复制 `.rep` 到 `site/micro-viz/data/reps/<id>.rep` 并更新 `site/micro-viz/data/manifest.json`。

### 场景 A：导入带 C++ 运行时侧车日志的回放（精确 NN vs Code，**推荐**）

```bash
python scripts/micro-viz/export_viz.py path/to/match.rep \
  --mode hybrid_nn \
  --id my-bot-vs-opponent-01 \
  --map Destination \
  --sidecar path/to/micro-viz.jsonl \
  --title "Distilled v2 vs Opponent · Destination"
```

### 场景 B：导入已提取的 Pluto PvP `.npz`（无需 C++ 二进制）

```bash
python scripts/micro-viz/export_viz.py path/to/match.npz \
  --replay path/to/match.rep \
  --mode pluto_pvp
```

> 若 `.npz` 位于标准 `data/extracted/` 目录结构下，会自动发现同名的 `.meta.json`、`../raw_replays/<id>/match.rep`、`match_meta.json` 和 `../skirmishes/<id>_skirmishes.json`。

### 场景 C：导入旧版 448px 接管回放（无 sidecar，按半径反推）

先用 `rep_probe` 确认我方 bot 在 Slot `0` 还是 Slot `1`：

```bash
./scripts/micro-viz/extractor/build/rep_probe site/game-data path/to/match.rep | head -n 6
```

再用 `--infer-448-owner <0|1>` 导出：

```bash
python scripts/micro-viz/export_viz.py path/to/match.rep \
  --mode hybrid_nn \
  --infer-448-owner 1 \
  --map Destination \
  --title "MicroScorerNet vs Opponent · Destination (448px 反推)"
```

### 场景 D：导入纯 `.rep` 查看轨迹与集火（不区分 NN / Code）

```bash
python scripts/micro-viz/export_viz.py path/to/match.rep \
  --mode rep_only \
  --map Destination \
  --title "BotA vs BotB · Destination"
```

> **控制来源标注说明**：纯 `.rep` 不含“命令由 NN 还是 C++ 发出”的字段，界面顶部胶囊会明确区分：
> - `实测侧车日志` (`sidecar`)：精确逐单位归因 + 实测小旗子
> - `Pluto 全军接管` (`all_pluto`)：Pluto 镜像局
> - `448px 规则反推` (`radius_448_inferred`)：启发式估算，不等同于真实日志
> - `纯 .rep 指令流` (`rep_only`)

---

## 4. 本地预览与推送上线

### 4.1 本地预览

```bash
# 普通预览
python scripts/micro-viz/serve_viz.py --port 8765

# 如需完全模拟 GitHub Pages 静态托管（无 Content-Encoding: gzip，测浏览器端解压）：
python scripts/micro-viz/serve_viz.py --port 8765 --raw-gzip
```

浏览器打开：`http://127.0.0.1:8765/micro-viz/`（可用 `?id=<回放id>` 直接分享单局链接，或 `?mode=tactical` 默认进入 2D 战术图）。

### 4.2 校验 & 推送到 GitHub

```bash
# 运行标准库校验（与 GitHub Actions 一致）
python -m unittest scripts/test_micro_viz.py -v

git pull --rebase origin main
git add site/micro-viz/data/
git commit -m "Add micro-viz replay: <id>"
git push origin main
```

推送后等待 GitHub Actions **Validate and publish replay archive** 变绿（约 1–2 分钟），刷新 `https://lmnst.github.io/starcraft-replays/micro-viz/` 即可看到新回放。

> **文件体积提示**：单局 `.viz.json.gz` 通常在 `0.5–1.6 MB`。若遇到 40 分钟以上超大局，可加 `--step-every 2`（每 12 帧采样，体积约减半）。避免一次提交超过几十 MB 的回放包（GitHub Pages 仓库建议保持精简）。

---

## 5. 删除 / 替换已上传的回放

- **替换**：用相同的 `--id` 重新跑一次 `export_viz.py`，会自动覆盖 `.viz.json.gz` / `.rep` 并更新 `manifest.json`（前端按 `viz_bytes` 附带缓存参数）。
- **下架**：从 `site/micro-viz/data/manifest.json` 的 `items` 中删掉对应条目，同时删除对应的 `<id>.viz.json.gz` 与 `reps/<id>.rep`，提交推送即可。

---

## 6. C++ 侧车日志 `micro-viz.jsonl` 格式规范

在 C++ Bot 的微操决策循环中，每 `6` 帧（或每个决策 tick）追加一行 JSON（支持紧凑数组或可读字典两种 `units` 写法）：

```json
{"frame": 4800, "owner": 0, "flag": [1420, 3100], "units": [[1512, 1, 2, 1290, 3433, 1505], [1513, 0, 1, 1400, 3200, -1]]}
{"frame": 4806, "owner": 0, "flag": [1420, 3100], "units": [{"id": 1512, "ctrl": "nn", "act": "atk", "tx": 1290, "ty": 3433, "tgt": 1505}]}
```

| 字段 | 说明 |
| --- | --- |
| `frame` | BW 游戏帧号（导出器自动对齐 `±6` 帧内最近记录） |
| `owner` | BW 玩家槽位 ID（`BWAPI::Broodwar->self()->getID()`，默认 `0`） |
| `flag` | 可选，当前宏观代码下发的 `[x, y]` 集结点 / 打窝坐标（像素） |
| `id` / `unit[0]` | BW 单位 ID（`unit->getID()`） |
| `ctrl` / `unit[1]` | `0`/`"code"` = C++ 代码；`1`/`"nn"` = 神经网络主力；`2`/`"nn_aux"` = 辅助单位。<br>**注意**：某帧只要有该 `owner` 的记录，未列出的己方战斗单位默认归为 `code (0)` |
| `act` / `unit[2]` | 可选，`0` idle、`1`/`"mv"` move、`2`/`"atk"` attack_unit、`3`/`"amv"` attack_move、`4`/`"hold"` hold、`5`/`"stop"` stop、`6`/`"patrol"` patrol、`7`/`"spell"` spell；省略或 `-1` 则沿用 `.rep` 提取结果 |
| `tx, ty, tgt` | 可选，目标像素坐标与目标单位 ID（无目标填 `-1`） |

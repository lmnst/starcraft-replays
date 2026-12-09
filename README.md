# Replay Archive

正式站：https://lmnst.github.io/starcraft-replays/

管理后台：https://app.pagescms.org/lmnst/starcraft-replays/main/collection/matches

独立于 `starcraft-replay-pilot` 和 `starcraft-replay-viewer`。英文默认，`?lang=zh` 使用中文。比赛链接示例：`?match=h-c-win`。

当前六场保留原始胜负与 bot：H / Heartbreak Ridge（PylonPuller，v6 胜 / v3 负），B / Benzene（Steamhammer，v5 胜 / v3 负），D / Destination（Locutus，v6 胜 / v3 负）。原始回放完整，升级网页播放核心后重新验证，未以补跑败局替换原有胜局。

新 Windows 对战核心、Linux 回放校验器与网页 WASM 使用统一 OpenBW 源码。新对战首场的 22,074 帧已逐帧核对对战、原生回放与网页；时间轴与自由镜头已实测。原始六场保留其自然终局及真实胜负来源，另将实际网页的每帧状态指纹与新原生回放逐帧核对。历史对战没有留存同格式的逐帧指纹，不宣称已将它们每一帧与历史对战重新比较。证据见 `verification/unified/`。

等级沿用 https://starskirmish.com/hillclimb/ 的对手分组，不宣称本地二进制与官方版本完全相同。六场是精选演示，不用于宣称受控的版本提升。构建方式见 `scripts/unified/README.md`。

## 管理比赛

1. 管理员进入 Pages CMS，选择本仓库 `main` 的 Matches。
2. 新增时填写唯一小写永久 ID（字母、数字、连字符），中英文标题、选手、地图和 `.rep` 文件。只填写已核实的事实，未知胜负选 unknown。
3. 勾选 Show on website 后 Save。CMS 保存至 GitHub 后自动检查和发布，等待 Actions 的 Validate and publish replay archive 成功。
4. 替换：编辑同一记录，上传新文件并 Save；不要改 ID。前台按回放 SHA256 更新文件请求参数，比赛链接不变。
5. 下架：取消 Show on website 并 Save。成功部署后移出列表和公开 catalog，未引用的回放也不进入新发布产物。Git 历史、旧下载、浏览器缓存和旧构建不保证立即清除。

上传文件与保存记录仍可能产生两次提交 / 部署；上传中的未引用文件不会进入公开产物。不自动删除仓库历史文件。

## 对战效果模块

比赛库右上角的「对战效果 / Replay room」按钮进入独立的 `replay-room.html`，可随时返回比赛库。原六场精选比赛及其链接不变；新模块首次发布为空，不加入示例比赛。

对战效果使用独立清单 `content/replay-room/<id>.json` 和媒体目录 `site/room-media/`。后台的 Replay room 集合可管理这些记录。必填字段为 `id`、`title_en`、`title_zh`、`type`、`file` 和 `visible`：`type: replay` 对应 `.rep`，复用已有的有声交互播放器；`type: video` 对应 `.mp4` 或 `.webm`，使用浏览器视频控件。地图、版本、选手和说明均可选，不要求精选比赛的版本配对或等级分组。

本项目后续回放文件以 63 号节点共享盘原件为源，直接从服务器上传，不使用本机媒体副本。服务器上传流程需同时保存媒体和上述清单；上传后等待现有 Pages 工作流验证并发布。`file` 使用 `/room-media/文件名.rep` 等站内路径。构建只发布 `visible: true` 的清单及其引用文件，未引用文件和下架文件不会进入新的发布产物；Git 历史和旧缓存不受此设置清除。原始回放发布前仍应检查网页载入、声音和终局兼容性；视频的声音取决于源文件是否含音轨。

## 人类指挥模块

`human-commander/` 共30局：本地17局在前，接着11局，原有两局放在最后。页面和网页数据不显示对局日期时间；对局ID为“地图-对手-胜负[-序号]”，重新导入时按回放SHA256对上已有ID。每局发布原始 `.rep`、完整日志对局包及网页用索引；同一份原始回放支持我方迷雾／全局视角切换。导入脚本按ID更新、追加，保留已有顺序，也支持传入单个对局目录或整个matches目录。

这17局横跨7种实际操作版本。`site/human-commander/data/keymaps.json` 保存历史释义，每条按键按日志中的版本解释，并区分8与Alt+8；旧版未记录的提示或字段明确显示未记录。早期8键方案不能套用后来的十键规则。374帧短局保留原记录胜负，并注明结束原因未核实。页面提供播放、暂停、倍速、进度条和逐次操作跳转；地图示意图使用各局对应地形，不代表完整游戏画面。

本次30局均通过无界面浏览器的实际回放引擎验证：我方／全局视野开关、播放暂停、首末按键跳转、存在Alt+8时的跳转及对局日志末尾帧。未使用截图或录屏。验证记录见 `verification/human-commander/`。

## 微操高亮可视化模块（`micro-viz/`）

`micro-viz/` 提供双模式微操可视化回放器（**OpenBW 星际原画 + 透明 Canvas 同步叠层**，以及零 MPQ 依赖的 **纯 2D 战术地形图**），支持高亮区分 `NN / Pluto` 与 `C++ 代码` 单位控制来源、移动轨迹尾迹、走位/集火连线、Pluto v2 组命令脉冲与小旗子（Rally Flag）。

- 线上入口：`https://lmnst.github.io/starcraft-replays/micro-viz/`
- 上传新回放、编译 OpenBW 提取器与 C++ 运行时侧车日志（`micro-viz.jsonl`）规范见 [`scripts/micro-viz/HANDOVER.md`](scripts/micro-viz/HANDOVER.md)。

## 构建和验证

Linux / WSL，Python 3、Node、g++，无额外包：

```sh
mkdir -p build
g++ -std=c++14 -O2 scripts/validate-replay.cpp -o build/validate-replay
node --check site/app.js
node --check site/viewer/pilot-bridge.js
node --check site/viewer/archive-ui.js
python3 scripts/build.py
python3 -m unittest discover -s scripts -p 'test_*.py'
python3 -m http.server 8767 --directory dist --bind 127.0.0.1
```

结构校验检查原始 1.16.1 回放标识、分段解压、CRC、动作帧范围和内嵌地图必要块；不替代完整模拟兼容性测试。五份初始回放的既有完整无界面播放证据及文件哈希在 `verification/`。新回放应在浏览器复查载入、控制和终局。MPQ 校验包括文件头、大小和 SHA256。

缓存使用 IndexedDB `ReplayArchiveSelfHosted_DB_v1`，与 pilot 隔离。缓存不可用时直接下载并继续观看。首次下载约 90.3 MB。GitHub Pages 容量 / 带宽限制仍适用，不承诺瞬间载入或绝对稳定。

DOM 控件提供双语；游戏图像、单位名称及引擎画布统计保留原始语言。触屏和不同浏览器验收状态见 `VERIFICATION.md`。

## 恢复上一正常版本

先保存故障部署链接和提交 SHA。在仓库 Actions 找到上一成功提交，并核对其页面可用证据。对引入故障的提交执行 `git revert <SHA>` 并正常推送 main（不 force push，不重写 CMS 历史）；自动流水线重新生成完整产物。若由多次提交造成，用独立分支准备恢复提交并核对内容后再合入。紧急时可在 GitHub Pages deployment 历史重新运行上一成功工作流，但之后 main 内容仍需修复，避免下一次 CMS 保存又发布故障内容。

来源及版权记录见 `THIRD_PARTY.md`，游戏数据未重新声明为开源。

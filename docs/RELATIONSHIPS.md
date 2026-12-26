# 联合改动对照表

| 改动 | 必须同步的位置 |
| --- | --- |
| 改 `src/art3d/*` / `src/art.js` | `index.html` 和 `art-preview.html` 的 `?v=` 一起 +1 —— 预览页漏改就一直吃浏览器缓存，看着像"没生效" |
| 新增 / 拆分剧本分卷 | `index.html` 的 `<script>`（引擎永远最后）+ `tools/jsdata.py` 的 `SCRIPT_FILES` 按同一顺序登记，两处一致 |
| 新说话人 | `src/engine.js` `SPEAKERS` + `tools/validate_script.py` `SPEAKERS` + 立绘文件 |
| 新 BGM / SFX / 特效 | `src/audio.js` 或 `src/art.js` + `tools/validate_script.py` 白名单 |
| 新 3D 背景场景 | `src/art3d/worlds*.js` 或 `world*.js` 里 `A3D.register(id, …)` + `tools/validate_script.py` `PROCEDURAL_BG` + `DESIGN.md` 背景表 |
| 新环境音（跟背景绑定） | `src/audio.js` `ambience()` 的 switch（不在剧本里，所以不用进白名单） |
| 桌宠新操作 / 新姿势 | `src/pet.js` + `tools/validate_script.py` 的 `PET_OPS / PET_ANIMS` + STORY_GUIDE.md 桌宠节点表 |
| 新节点类型 | `src/engine.js` `applyNode()` + `tools/simulate_playthrough.py` 同语义分支 + `tools/validate_script.py` 检查 + STORY_GUIDE.md 节点表 |
| 改片头 `src/opening.js` / `src/opening_script.js` | `index.html` 与 `opening-preview.html` 里这两支的 `?v=` 一起 +1（预览页漏改就会一直吃缓存，看着像"没生效"） |
| 片头加段落 / 改时间线 | `opening_script.js` 的 `segments` + `DESIGN.md` 4.10（段落 id 是以后剧情穿插的接口，别随手改） |
| 存档快照结构 | 存档格式版本号 + 旧版本迁移（见 PLAN.md 存档章节） |
| 存档契约 / 后端接口 | `SAVE_API.md` + `server.py` + `tools/test_save_server.py`（前端接入后还有 `src/save.js`） |
| 小游戏新关卡 | `game/src/levels.js`（`w/h` 必须等于 `rows` 行列数；改老关地图时 `rev` +1，旧的 commit 快照与教学进度会作废）+ `python tools/validate_game.py` 必须通过；要新地块 / 新虫种再动 `game/src/tiles.js` / `game/src/bugs.js`，两者都要写 `hint`，图鉴会自动长出来；教学台词写在 `tut[].say`，说话人头像在 `game/src/ui.js` 的 `TALKERS` |
| 小游戏新事件动作 | `game/src/world.js` 的 `act1()` + `tools/validate_game.py` 的动作白名单 + `game/README.md` 的关卡字段表 |
| 小游戏接进主线 | 剧本新节点类型那一行（见上）+ `STORY_GUIDE.md` 节点表 + `game/README.md` 的"怎么接进视觉小说"章节 |


# 修复屎山 —— 仓库里的小游戏

双击 **`game/index.html`** 就能玩；根目录还留了一个带启动画面的入口 **`bugfix-game.html`**，
它会原样转发 `?level=` / `?box=` / `?perf=` 等参数，然后自动跳进 `game/index.html`（`?stay=1` 可停在入口页）。
和主线一样：零依赖、零构建、`file://` 直开，只用原生 Canvas / DOM / WebAudio。
它是独立小游戏，但**存档与主线完全隔离**（见下）。

玩法一句话：在一座屎山里跑动、躲甲虫（bug）、在 `-o-` 上落 commit 当存档，
把虫修干净、并且把该关的内存泄漏都解除之后 PR 门才会亮起，踩上去进下一关。引导关是一条一格宽的俯视走廊（没有重力），中段一间 5×5 暗室埋着陷阱，
Claude 和 DeepSeek 会在对话框里一步步教你：丢 log 照明并晃停甲虫 → 修普通虫和祖传虫 →
commit → 再用 log 探出 5×5 里的隐藏陷阱。

移动是**连续坐标 + AABB 碰撞**，世界按 60Hz 实时推进：玩家可以平滑地跑、跳、贴墙滑，
虫子和机关保留格子逻辑，但按自己的秒数节奏移动。

---

## 一、操作

**左手 `WASD` 走路，右手一整个功能块**：动词挤在 `U I O P / H J K / M` 这一小片上，两只手都不用离开主键盘区。
`方向键` 仍当移动备用键。

| 键 | 动作 |
| --- | --- |
| `WASD` | 移动（`方向键` 同效）。**实时制**：你平滑地跑，虫和机关按自己的节奏动 |
| `H` | 修虫（fix）。靠近它（判定箱中心距 ≤1.6 格，对角贴着也算）按住引导 0.375 秒；引导期间可以移动，只要完成那一刻不出这个圈就算修好，跑远了会提示重贴 |
| `K` | 盖测试（配额）。祖传虫必须先盖测试再删，否则当场变两只；普通虫不消耗配额（免得教学关里手滑把配额花光） |
| `J` | 丢 `console.log` 探针：沿视线**恒速直飞**（最远 6 格、满程 0.2 秒），撞到实心就提前落地；飞行途中照亮一路，落点 5×5 看穿假地块，范围内的虫晃停 6 秒（**只是不爬，贴上去照样撞死**，隔着一格多按 `H` 才安全）。探针的光和玩家共用照明记忆窗口（黑暗关都是 20 秒） |
| `空格` | 站在 `-o-` 上落一个 commit（`Enter` 同效，菜单里它也是确认键）；教学提示也要按它确认 |
| `W` / `↑` | 横版里起跳：固定 2 格高，带土狼时间和跳跃缓冲；跑动中起跳能跨 2 格坑 |
| `S` / `↓` | 横版里快速下落；站在单杠平台 `+` 上时按它直接下穿。坑和玻璃渣踩不下去（挡住了） |
| `U` | 打开回档面板，挑一个 commit 回去 |
| `O` / `Esc` | 图鉴 / 菜单 |
| `B` | 调试：仅 `?box=1` 启动时可用，显示 / 隐藏玩家判定箱（黄框）与甲虫致死盒（红框 0.6×0.6，跟着甲虫连续位置走）；无参数时按 B 无效。`?box=1` 启动即开，画出来的就是真实判定 |

**触屏**：检测到触屏设备（或 `?touch=1` 强开，`?touch=0` 强关）会在 canvas 上叠一层虚拟控件 ——
左下**万向摇杆**：角度就是移动方向（360° 连续，不再切八向扇区），**推杆幅度就是油门**
（推得越远跑得越快，带死区防手心误触），外圈速度环 + 中心百分比实时显示当前速度；
横版里上推过半起跳、下拉过了下穿 / 快落（带滞回防抖，和按 `W` / `S` 同效）。
右下 `修 / 测 / log / commit` 四个大键，上面一排小键是 `回 / 图 / 菜`（`箱` 是调试键，只在 `?debug=1` 时挂出来）。
控件尺寸与间距按 `min(宽,高)` 一起缩，并让开 `env(safe-area-inset-*)` 的刘海与手势条；
玩家不摆在画面正中，而是控件没遮住那块矩形的中心（`GTOUCH.safeCenter()` 给 `render.js` 用）。
竖屏手机上地图比屏幕矮时地块会放大到铺满高度，免得下半屏是一条黑边。
摇杆向量走 `U.Input.setStick → moveVec`，按键走 `BUGFIX.key / keyUp`（`T:` 前缀的假物理码账），
与键盘共用同一张键位表 —— 键位被打乱事件打乱时，摇杆向量按同一张方向表旋转，触屏照样跟着乱。
弹窗打开时控件层自动收起；失焦 / 切后台会主动松杆。
**键位布局调试**：右上「布局」按钮（`?layout=1` 启动就进编辑模式；按钮本身也只在 `?debug=1` / `?layout=1` 时出现）——
手机上直接拖动每个键 / 摇杆改位置、滑杆调大小，「保存 / 完成」写进 `localStorage` 的 `ea_bugfix_touchlayout`，
「全部重置」回默认摆位；布局只是 UI 配置，不进世界快照、不碰主线存档。

**对话**：台词放在关卡的 `dialogs[]`（与教学目标 `tut[]` 解耦），每段声明触发点：
`when:"start"` 开局，或 `at:[x,y]` 走到该格。底部弹出终端风对话框，左边是头像
（`game/assets/avatars/` 下从 `dsh-tui` 立绘缩出来的 DeepSeek / Claude 像素图），
右边逐字显示；空格第一下补完当前句、第二下翻页，也可以直接用鼠标 / 手指点对话框。
对话框是**模态**：开着时整局禁操作（移动归零、`H` / `J` / `K` 等一律不响应），
只有空格 / 点击用来补完当前句、翻下一句；读完最后一句对话框关闭才恢复操作。
尺寸与主线视觉小说的 `#textbox` 对齐（left/right 64、bottom 30、min-height 196、正文 26px）。
读完整段记进 `dialogDone` 并**随 commit 快照保存**：回档到某个 commit 后，该 commit 之后
才读过的对话属于「未保存」，回到触发点会从第一句重播（回到开局就从开场第一句播起）。

死亡不惩罚你多少时间，只惩罚你**回档**：回档会把地形、虫群、照明记忆一起还原，
但**每两次回档，屎山自己长一层熵**（`mutate` 点长虫）—— 越挣扎越脏。

## 二、上下文机制（黑暗就是难度）

没走过的格子不是纯黑，而是一层几乎不透光的黑色遮罩 —— 能隐约看到地形轮廓，但看不清是什么。
以角色为圆心的一个圆内是**实时可见**；走出光圈后，最近 `fog.mem` 秒内更新过的光照会保留
（保持记忆亮度，不随时间继续变暗），超过窗口的光照逐出，那块地回到遮罩状态。
光圈每 tick 都在更新，所以原地不动也不会让脚下的记忆过期。
灯（`l`）、commit 点（`o`）、PR 门（`P`）自带光源，永远看得见（`tiles.js` 的 `lamp` 半径）。
`console.log` 探针飞过 / 落点写进的是**同一张光照记忆图**：它照过的路在 `fog.mem` 秒内
和玩家自己照过的一样保留，黑暗关的 `mem` 统一是 20 秒。

第 1 关是一格宽的俯视走廊（`fog.r=3.2 / mem=20`）：开局只看得清身边 3 格左右，
第一发 `J` 就是教学的一部分 —— 探针照亮前面、把虫晃停，你才敢往前走。
之后每一关也都是 20 秒记忆，灯只是给你几个不会忘的锚点。

## 三、目录

```
bugfix-game.html      根目录入口：启动画面 + 参数转发（?stay=1 停留）
game/index.html       页面骨架 + <script> 顺序（引擎永远最后）
game/assets/avatars/  对话框头像：deepseek.png / claude.png（从 dsh-tui 立绘缩成 144×144；
                      上游 MIT，原包 LICENSE 见同目录 LICENSE-dsh-tui）
game/src/game.css     全部样式（类名前缀 gf-，配色接主线主题变量）
game/src/util.js      数学 / 哈希 / 输入表 + 摇杆模拟向量（含"键位打乱"给阴间事件用）
game/src/sfx.js       WebAudio 程序化音效与环境音，零音频素材
game/src/tiles.js     地块图例：一个字符 = 一种地形，纯数据
game/src/bugs.js      甲虫种类表 + AI（ai(W,b) 只碰 W 给的窄接口）
game/src/world.js     世界：建关 / 推进 tick / 照明记忆 / console.log 探针 / commit 快照 / 回档 / 教学对话
game/src/levels.js    关卡数据（纯 ASCII 地图 + 机关 + 事件 + 对话），见文件头字段说明
game/src/achievements.js  每关独立、只算这一局的成就判定（通关时读 W.runStats，不写存档）
game/src/render.js    只负责画：俯视 / 横版两套地块、虫、光、探针、后期（闪白 / 抖屏）
game/src/ui.js        只负责 DOM：HUD、九个弹窗、图鉴、对话框
game/src/touch.js     触屏层：万向调速摇杆 + 虚拟按键 + 键位布局调试（检测到触屏才挂出来）
game/src/game.js      主循环 + 状态机 + 按键路由 + 存档接线 + BUGFIX.mount()
```

横版地形是**另一套画法**（`render.js` 的 `paintTileSide` / `sideRock` / `sideStrip`）：
地面只画脚下一条岩层切面，墙是带层理和露头高光的岩壁，和俯视那套暖色地砖不共用任何绘制函数。

状态与表现严格分开：`world.js` 是纯逻辑（可整份 `JSON.stringify`），`render.js` / `ui.js` 只读它。
所以 commit 是**全量快照**，回档后重放完全一致（`.tmp` 里的无头机器人会断言这一点）。

## 四、存档隔离

小游戏只写 `localStorage` 的 **`ea_bugfix_*`** 两个键：`ea_bugfix_progress`（存档）和
`ea_bugfix_progress_backup`（"清空进度"前的旧档备份，标题页"恢复上次清空的进度"会把它换回来）；
主线用的是 `ea_blob:` / `ea_save_` / `ea_endings`，两边互不影响，也不需要后端。
`game/src/save.js` 里 `MAX_COMMITS = 3`：每关只有**最近三个** commit 会写盘，下次打开游戏从它们中间接着打。
局内的 commit 数不受这个限制。

## 五、校验与调试

```bash
python tools/check_js.py            # 会连 game/src/*.js 一起扫
python tools/validate_game.py       # 关卡静态校验：行宽、图例、虫位、配额、几何可达、事件动作
```

URL 参数：`game/index.html?level=3` 直跳某关简报（未解锁会被拽回第 1 关），`?box=1` 启动即显示判定箱并允许按 B 切换（不带 `box=1` 时 B 无效），`?perf=1` 右上角显示帧率与 `RENDER.draw` 耗时。根目录入口同样认这些参数：`bugfix-game.html?level=3` 会原样转发；`bugfix-game.html?stay=1` 停在入口页不自动跳。
测试第六关相位 2：`game/index.html?phase2=bad` 直接进入 100×80 的依赖迷宫，`?phase2=good` 进入直线快线；只写 `?phase2`（值按 `1` 处理）默认 `bad`。这个参数无视第六关有没有解锁、也不弹简报，每次从相位 2 的全新一局开始（仍会正常写自动存档 / 成就只在通关弹窗里算这一局）。不带这个参数时启动流程完全不变。

控制台句柄：`BUGFIX.state` / `BUGFIX.world`（世界状态）/ `BUGFIX.ctl.*`（切状态），
算法在 `WORLD.*`（如 `WORLD.brightness(BUGFIX.world, x, y)`），进度在 `GSAVE`。

> 几何可达只是**必要**条件。虫与事件的真实可通性要在浏览器里跑一遍 ——
> `file://` 直开、无控制台报错、标题 → 简报 → 改动涉及的关卡 → 死亡回档 → commit → 图鉴 → 过关，
> 每样点一遍。改到 `world.js` / `levels.js` 尤其别只信校验器。

## 六、关卡怎么加

1. 在 `game/src/levels.js` 末尾追加一份对象：`w/h` 必须等于 `rows` 的行列数，图例见 `tiles.js`。
   **改老关卡的地图 / 教学结构时把 `rev` 加一**（没有就是 1）：`game.js` 会把这个 id 的旧 commit
   与旧教学进度丢掉，避免从一张已经不存在的旧地图快照里恢复。
2. 想加新地块就改 `tiles.js`，新虫种就改 `bugs.js` —— 两边都要给 `hint`，图鉴会自动长出来。
   横版里的虫可以写 `range: 2` 围着出生点巡逻（不带就是全图走）；爬墙虫只在 `mode:"side"` 生成。
   **繁殖虫只放俯视（`mode:"top"`）**：横版重力下卵乱孵会堵路，`validate_game.py` 会抓横版 breeder。
3. 阴间脚本写在 `events[]` 里（`when: tick|onEnter|onKillKind|onRevert|onCommit|onBug|onPr`）。
   动作白名单：`msg / spawn / scramble / unscramble / fakePr / snakes`（改 `world.js` 的 `act1()`
   要同步 `tools/validate_game.py` 的 `ACTS`）。`when:"tick"` 的 `at` 是**秒数**；动作自带的坐标一律塞进
   `acts:[{act:…, at:[x,y]}]`，同一行写两个 `at:` 会被后者覆盖 —— 校验器会抓这个。
   `snakes` 是第 4 关奖励关的「双蛇相扣」：一蓝一金两条蛇从左下 / 右上扫进场，沿进场大弧把陈列室甲虫逐只卷走
   （`W.snakes.plan`），最后折成蓝上金下、方形互扣的双蛇徽。骨架是 `snakeCubics` 里自己用圆角折线搭的
   （**不读任何官方图标路径**）；成形瞬间清场，并炸出彩色粒子 + 圆形涟漪 + 白闪震屏。
   蛇身和蛇头完全由轨迹现画（变宽缎带 + 菱形鳞纹 + 分叉信子），演出期间相机锁到徽心、玩家脚也定住，看完再走；
   飘字移到舞台下方（`#gf-app.gf-cine`），别糊住双蛇徽。good 相位的甲虫是「陈列品」，全程不走 AI，
   所以位置和轨迹严格对齐。整个演出状态（进食计划、时间线）在 `W.snakes` 里，进快照可回档重放。
4. 教学 `tut[]` 除了 `when`（`move|log|kill|test|commit|nearCommit|zone|scout|bugsLeft|pr|dead|revert|tick`），
   还可以带 `wait:true` + `say:[{who:"deepseek"|"claude", text:"…"}]` 弹对话框；
   `when:"zone"` 用 `at:[x,y]` + `r`（切比雪夫半径）在特定位置引入台词，
   `when:"scout"` 等的是「本次进入这一步之后，console.log 的 5×5 里照出过隐藏地块」。
5. 跑 `python tools/validate_game.py`，必须"关卡校验通过"。
6. **双相位关卡（第 4、6 关）**：给关卡加 `phase2: { good, bad }`，每份都是关卡形状的数据
   （自带 `id`，校验器会当独立关卡逐一校验）。相位 1 的 PR 激活后被踩到 → **不通关**，`world.enterPhase2()`
   按 `flags.depsDone` 选 `good` / `bad` 原地重建世界（地图 / 虫群 / 光照 / 事件全换，击杀 / 熵 / 回档数 /
   图鉴 / commit 历史保留），并落一个 commit。整份世界仍可快照，回档到相位 1 的 commit 就回到相位 1。
   `good` 那份标 `autoKill: true`：虫巢与玩家隔离、由 `snakes` 清场，校验器据此跳过「虫必须玩家走得到」与测试配额检查。
7. **CI 免疫（第 5 关起）**：关卡标 `ciBugImmune: true` 后，CI 红光**只扫玩家、不杀虫** ——
   甲虫全部免疫，CI 从「能借刀杀虫」变成纯威胁。第 3 关仍保留 CI 杀虫（教学打法），第 5 / 6 关开启免疫。
8. **内存泄漏（`leak` / 地块 `m`）**：源摊开紫色圈并随时间长大（`rate/grow/cap`），站进去 **5 秒 OOM 暴毙**
   （头顶有倒计时；离开所有圈才回落）。源旁有个**躲避玩家的指针**（黑暗里不显示，照亮才看得见），碰到它进入 **8x8 排雷内部**：
   玩家操控的也是一枚鼠标指针（WASD/方向键每按一下挪一格；判定瞬间到位，画面用 `LEAK_PTR_TWEEN = 0.05` 秒缓入缓出补间追上去，先加速再减速）：
   首次进入先自由活动 2 秒，随后连续 8 轮停进
   越来越小的高亮安全区 —— `LG.LIMIT=[2, 2, 1.5×6]` 秒、`LG.SAFE=[4, 3, 2, 1, 1, 1, 1, 1]` 格见方
   （第 1 轮 4×4 / 2 秒，第 2 轮 3×3 / 2 秒，第 3 轮 2×2 / 1.5 秒；第 4 轮起固定 1×1 / 1.5 秒）。
   轮与轮之间不再有自由活动，过关立刻刷新下一处安全区；
   失败则甩回外圈、重置 OOM，并让该泄漏的指针先忽略玩家碰撞 2 秒（`leak.ptr.cool`，够时间离开再回来），
   同时在附近（安全距离 + 短暂无敌）召一只随机虫。内部状态在 `W.leakGame`，进快照可回档。
   **PR 门加锁**：`checkPr` 要求「没有会动的甲虫」（`blockingBugs` 只数 `kind !== "egg"` 的虫 —— **虫卵不拦 PR**，
   留作漏网之鱼等成就），且所有 `leaks[].on === false`（`leaksLeft` 为 0）；还有未解决的内存泄漏时不开门。
   `resolveLeak` 解掉之后会重新 `checkPr`；旧快照里若 `prReady` 为真但仍有活跃泄漏，`restore` 时会把它收回。
9. **蟒蛇导入模块（第 6 关的相位 2）**：`l6.phase2.good/bad` 各带 `snake: { dir, length, grow, stepEvery, startT, bugEvery }`。
   踩亮相位 1 的 PR 后进入新覆盖层（`W.snakeGame`，整个 tick 只推进它；`W.player` 同步到蛇头）：
   `@` 出发，自动沿 `dir` 前进，方向键 / WASD 排队转向（不能直接掉头，最多排两步）；
   `o` 是模块，蛇头踩到就导入、身体加长 `grow` 格并立即 `pushCommit(..., "auto")` 自动存档（写盘走原 `onCommit`）；
   `t` 是 TODO 障碍，`#` 是不可破坏墙，撞上、撞甲虫、撞自己身体都算失败：不弹死亡界面，先播失败演出 ——
   蛇闪红光约 0.6 秒并淡出消失，停 1 秒后镜头用 1 秒缓动移到回档蛇头所在的位置；镜头到位、蛇
   出现的同一刻才 `restore` 最近一次存档，然后**再停 1 秒**才恢复移动（把这段并入 `introT`，原
   `stepT` 照旧走，不改变回档点相对虫子的节奏；全程整局冻结）。开局也有整体等待：`introT = 120 - startT`，
   加上原有 `startT`，合计 2 秒后才迈第一步。全部模块导入后 `W.prReady = true`，蛇头进 `P` 才 `win(W)`。
   依赖通的 `good` 是 30×7 直线走廊（5 个模块排成一行，不操作也会自动走到头，但仍可接管转向）；
   依赖没通的 `bad` 是 100×80 的递归分隔薄墙迷宫：26 个大房间、门洞 2~5 格，房间由不可破坏的 `#` 墙
   构成（972 个），另有 681 个 `t` 可破坏障碍（约 41% 可破坏，障碍格约占全图 21%）。9 个模块各住在
   一间 5×5 小房间里，房间四周只有 1 格厚的红块墙（外圈 7×7），**完全封闭，必须用 H/J/K 打穿一个口
   才能进入**；其中 5 间各有一只甲虫。沿主路线的 21 间大房间里还铺了 41 道贯穿房间的 1 格厚红墙
   路障（共 465 块），拦路要打穿。共 17 只每 `bugEvery` tick 贪心追蛇头的甲虫，其余 12 只在支路大房间。
   镜头按“能看见的格子数”固定画格大小、
   平滑跟随蛇头并在边界处夹住（失败时按上面的 1 秒缓动移到回档点）；大地图右上角有 1px/格的小地图。视觉是极简平面：背景 `#151517`、
   普通障碍内部填灰色斜线、只在墙与非墙格交界处描白线；可破坏障碍红色方块、甲虫红色小虫剪影、
   模块黄色齿轮、PR 复用相位 1 的 octicon 符号；
   蛇身统一 `#306998`，无缝连成一条并带浅色描边，只有头 / 尾朝外的一侧圆角，眼睛白色。
   `bad` 额外允许 H / J / K 任意键朝「当前 / 已排队的转向」前方发射子弹（每 10 tick 一发，1 格 / 2 tick）：
   打掉 `t` 障碍或甲虫；甲虫主动走进蛇身（不是蛇头）会被顺手修复。`good` 的直线快线没有甲虫和障碍。
   `l6.rev` 已升到 10（4 → 5 → 6 → 7 → 8 → 9 → 10），旧 commit 快照和旧教学进度作废。注意这里的 `W.snakeGame` 是玩家操控的方格蟒蛇，
   和 `snakes`（第 4 关的「双蛇相扣」演出）是两套互不干涉的状态。

## 七、成就（每关独立，仅这一局有效）

通关弹窗（最后一关是全通弹窗）里显示本关成就：这一局拿到的亮起，没拿到的灰着。判定在
`ACHIEVE.forLevel(W)`，**不写 GSAVE**；计数来自 `W.runStats`（`deaths / leakFails / snakeFails / crawlerTriggers /
logUses / manualCommits / depsSolved / legacyTests / timerDefuses`），它在 `SNAP_SKIP` 里：回档不会洗掉「曾经做过」，重进关卡则归零。

| 成就 | 适用范围 | 条件 |
| --- | --- | --- |
| 漏网之鱼 | l2–l6 | 合并时 `W.bugs` 或隐藏的 `W.crawlers` 还有剩（l1 不可能达成，不列） |
| 完美收工 | 全部 | 合并时 `W.bugs` 和 `W.crawlers` 都清空 |
| 深藏不露 | l5 | `crawlerTriggers === 0`（从未触发爬墙虫）；l3 的爬墙虫在必经路上，不列 |
| 盲写宗师 | l2–l6 | 从未成功对祖传虫 / 祖传本体盖过测试（`legacyTests === 0`）；l1 教学强制按 K，不列 |
| 拆弹专家 | l4–l6 | 定时虫还没炸就被清掉、阻止了它分裂（`timerDefuses > 0`）；自己炸掉不算 |
| pip install -r | l4 / l6 | 依赖链全通（`flags.depsDone`）；l6 的那块 `d` 在 PR 房间左侧 |
| ModuleNotFoundError | l4 / l6 | 没通依赖且 `depsSolved === 0`（一个依赖都没踩通）；l6 绕开 `d` 即可 |
| Segmentation fault | l5 | 排雷曾经失败过（`leakFails > 0`） |
| 一网打尽 | 全部 | 没有手动落过 commit（`manualCommits === 0`；系统 init / 相位传送不算） |
| (no output) | 全部 | 没丢过 console.log 探针（`logUses === 0`） |
| 速通玩家 | 全部 | `deaths === 0 && leakFails === 0 && snakeFails === 0`（蛇模式导入失败也算） |

## 八、以后怎么接进视觉小说

`BUGFIX.mount(container)` 会自建 canvas 与输入接线，宿主只要给一个容器 div：

```js
const handle = BUGFIX.mount(document.getElementById("minigame-slot"));
// handle.state / handle.world / handle.ctl.openTitle()
```

还差的活（**尚未做**）：主线剧本里加一个 `minigame` 节点类型 —— 那要同步
`src/engine.js` 的 `applyNode()`、`tools/simulate_playthrough.py`、`tools/validate_script.py`
和 `STORY_GUIDE.md` 的节点表（见仓库根 `AGENTS.md` 第三节）。
另外小游戏目前自己 `requestAnimationFrame` 跑循环，嵌进主线时要考虑与引擎循环的暂停 / 恢复。

对话框头像用的是 `game/assets/avatars/` 的相对路径（相对 `game/index.html`）。
真正嵌进根目录 `index.html` 时，要么把这两张图一起放到根目录可访问的位置，要么在
`ui.js` 的 `TALKERS` 里把 `img` 改成宿主给的前缀 —— 现在是给「双击 game/index.html」准备的。

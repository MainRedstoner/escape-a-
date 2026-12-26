/* ============================================================
 * Escape A÷ · game/src/world.js —— 「修复屎山」的世界状态机
 *
 * 这一层是纯逻辑：不认识 canvas、不认识 DOM，只有 grid / bugs / lit / player / probes。
 * 这么切有两个好处：
 *   1. 整份状态可以 JSON 快照 —— commit 存档与回档就是 JSON.parse/stringify；
 *   2. 无头模拟（node 里跑 bot 通关）能直接调它，不用起浏览器。
 * 教学内容（tut 的台词 / 触发条件）也在这里推进，UI 只负责把 talkNow() 的话播出来。
 *
 * 逻辑按 tick 推进（STEP_HZ 次/秒）：世界是 60Hz 实时，玩家位置是连续坐标，
 * 虫子和机关仍以格为单位移动（按各自的秒数节奏）。同一个 commit 回档两次，
 * 世界状态仍然一致 —— 玩家在 tick 之间的输入才会改变结果。
 *
 * W 是纯数据；W.api 是给 bugs.js 用的窄接口（不进快照）。
 * ============================================================ */
"use strict";

window.WORLD = (() => {

  const STEP_HZ = 60;
  const DT = 1 / STEP_HZ;
  const S = STEP_HZ / 8;              // 旧 8Hz 时代的 tick 数 → 现在的 tick 数

  /* ---------------- 玩家物理 ----------------
   * 坐标单位是格：格 tx 占据 [tx, tx+1)，格中心是 tx+0.5。
   * 玩家 p.x / p.y 是**中心点**的连续坐标，渲染时直接乘 TS。
   * 判定箱是扁长方形，上下沿不对称、跟着重力翻：
   *   阴影/支撑侧 P_S=0.533 —— 判定箱下/上沿、物理碰撞沿、渲染阴影的下缘切线三者合一
   *   （1.44r，r=0.37）：贴墙 / 落地时箱子与阴影都停在方块表面上，谁也不渗进去。
   *   代价是角色浮离表面 0.137 格（脚不沾地，由影子接地）—— 渲染层的偏移原样没动。
   *   胸口侧 P_H=0.12 —— 头不参与判定（矮顶下能多升 0.31 格才磕到）。
   * 落位（出生 / 挤压 / 旧档迁移）用「格底 - P_S」，让箱子整个落在格内。 */
  const PW = 0.66, P_H = 0.12, P_S = 0.533;
  const BUG_HIT = 0.6;                // 甲虫致死盒边长（格中心内接盒）—— 致死判定不再拿整 1×1 格当碰撞体
  const JUMP_FLY_T = 6;               // 跳虫大跳飞行时长（tick）= 0.1 秒：不论多远都匀速直线准时到位；
                                      // 飞行只是动画，半路不撞人（isLethal 豁免），落定才恢复致死

  const GRAV = 40;                    // 格/秒²
  const RUN_SIDE = 5.0;               // 横版水平速度
  const RUN_TOP = 5.4;                // 俯视速度
  const ACC_SIDE = 55, AIR_ACC = 45;  // 横版地面 / 空中加速度
  const ACC_TOP = 70;                 // 俯视加速度（快响应，但仍是连续速度）
  const JUMP_H = 2.15;                // 起跳最高点（格）—— 刚好能上 2 格台阶，上不了 3 格
  const JUMP_V0 = Math.sqrt(2 * GRAV * JUMP_H);
  const COYOTE = 0.14;                // 土狼时间（离开平台边缘后还能补救）
  const JUMP_BUF = 0.14;              // 跳跃缓冲（落地前按也算数）
  const MAX_FALL = 16;                // 最大下落速度
  const EPS = 1e-4;

  /* ---------------- console.log 探针 ----------------
   * 旧版是「瞬间落到最远 6 格」的点状闪光；现在是一个真的飞出去的探针：
   * 沿面向直线飞 LOG_TRAVEL 秒，位移仍是最远 6 格里的最后一格（与旧版同一个扫描结果）。
   * 撞到实心地块直接停；到位或撞停都销毁，并在落点做三件事：
   *   · 把落点周围写进光照记忆（和玩家共用 cfg.mem 的记忆窗口，默认 20 秒）
   *   · 5×5（切比雪夫半径 2）看穿假地块
   *   · 把 LOG_STUN_R 内的虫晃停 6 秒（暂停活动，不是杀死）
   * 探针自己的光照也走 lightMap/lightT，所以回档会把它一起还原。 */
  const LOG_TRAVEL = 0.2;             // 飞行时长（秒）
  const LOG_RANGE = 6;                // 最大位移（格）—— 与旧版扫描距离一致
  const LOG_LIGHT_R = 2.6;            // 飞行途中 / 落点的照明半径（格）
  const LOG_REVEAL_R = 2;             // 5×5 探路（切比雪夫半径 2）
  const LOG_REVEAL_TICKS = Math.round(10 * STEP_HZ);
  const LOG_STUN_R = 3.9;             // 落点附近的虫被晃停（沿用旧版半径）
  const LOG_STUN_TICKS = Math.round(6 * STEP_HZ);

  let LEVELS = null;
  function bindLevels(ref) { LEVELS = ref; }

  /* ---------------- 内存泄漏 · 指针排雷（8x8 内部小游戏） ----------------
   * 外圈：泄漏源长大、站进去 5 秒 OOM；源旁有个躲避玩家的指针，碰到它进入内部。
   * 内部：8x8 矩阵操作指针。首次进入先自由活动 2 秒，随后连续 8 轮：
   * 安全区逐轮缩成 4×4 → 3×3 → 2×2 → 1×1，第 4 轮起固定 1×1；
   * 限时依次是 2 秒、2 秒，第 3 轮起每轮 1.5 秒。两轮之间不再给自由活动，过关立刻接下一轮。
   * 连续完成 LG.ROUNDS 轮解除泄漏；失败则退回外圈、重置 OOM，并让指针先忽略碰撞 2 秒再恢复。 */
  const LG = { SIZE: 8, ROUNDS: 8, FREE: 2,
               LIMIT: [2, 2, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5],
               SAFE: [4, 3, 2, 1, 1, 1, 1, 1] };
  const OOM_LIMIT = 5;   // 站在泄漏圈里多少秒 OOM（圈会涨大，留够跑出去的时间）
  const PTR_GRACE = 2;   // 排雷失败被甩出来后，指针忽略玩家碰撞的秒数（别当场又被吸回内部）

  /* ---------------- 第 6 关 · 相位 2：蟒蛇导入模块（方格迷宫） ----------------
   * W.snakeGame 非空时整局只推进这个模式（和 leakGame 一样冻结外圈）。
   * 蛇头每 stepEvery tick 前进一格；方向键/WASD 只排队转向（不能直接掉头）。
   * 模块 o = 导入点：身体 +growPer 格，并 pushCommit 一个 auto 存档；失败 restore 最近存档。
   * t = 可被 H/J/K 子弹打掉的 TODO 障碍；# = 不可破坏墙；甲虫每 bugEvery tick 追一次蛇头，
   * 撞蛇头失败重来，撞到蛇身（第 2 节起）反而被顺手修掉。P 在所有模块导入后才是出口。 */
  const SNAKE_DIRS = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
  const SNAKE_ORDER = ["up", "down", "left", "right"];
  const SNAKE_REVERSE = { up: "down", down: "up", left: "right", right: "left" };
  const SNAKE_SHOT_CD = 10;
  const SNAKE_BULLET_T = 2;
  const SNAKE_OPEN_WAIT_T = Math.round(2 * STEP_HZ);  // 相位 2 开局整体冻结 2 秒

  const keyOf = (L, x, y) => L + "," + x + "," + y;

  /* ================= 网格存取 ================= */
  function flat(rows) {
    const out = [];
    for (let y = 0; y < rows.length; y++) { const r = rows[y]; for (let x = 0; x < r.length; x++) out.push(r[x]); }
    return out;
  }
  function idx(W, L, x, y) { return L * W.w * W.h + y * W.w + x; }
  function inb(W, x, y) { return x >= 0 && y >= 0 && x < W.w && y < W.h; }
  function tileRaw(W, L, x, y) { return inb(W, x, y) ? W.layers[L][y * W.w + x] : "#"; }
  function setTileRaw(W, L, x, y, ch) { if (inb(W, x, y)) W.layers[L][y * W.w + x] = ch; }
  function tile(W, x, y) { return tileRaw(W, W.layer, x, y); }
  function setTile(W, x, y, ch) { setTileRaw(W, W.layer, x, y, ch); }
  /** 塌方：横版只是单纯移除碰撞（变空气），抽掉脚下支撑让人掉到下一层实地，
   *  掉下去落在下方实地上、不死 —— 不是「踩到即死」的坑；俯视仍变致命坑。 */
  function collapseAt(W, x, y) {
    if (W.mode === "side") {
      setTile(W, x, y, "_");
      const by = y + (W.gravity > 0 ? 1 : -1);
      if (inb(W, x, by) && solidAt(W, x, by)) setTile(W, x, by, "_");
    } else {
      setTile(W, x, y, "~");
    }
  }
  function dyn(W, x, y) {
    const k = keyOf(W.layer, x, y);
    if (!W.dyn[k]) W.dyn[k] = {};
    return W.dyn[k];
  }
  function findChar(rows, ch) {
    for (let y = 0; y < rows.length; y++) { const i = rows[y].indexOf(ch); if (i >= 0) return { x: i, y }; }
    return { x: 1, y: 1 };
  }
  function collect(rows, ch) {
    const out = [];
    for (let y = 0; y < rows.length; y++) for (let x = 0; x < rows[y].length; x++) if (rows[y][x] === ch) out.push({ x, y });
    return out;
  }

  /* ---------------- 玩家 AABB ---------------- */
  function syncCell(p) { p.cx = Math.floor(p.x); p.cy = Math.floor(p.y); }
  /** 判定箱上下沿（格）：跟着重力翻 —— 阴影/支撑侧永远是 P_S（阴影切线），胸口侧永远是 P_H */
  function yTop(W, p) { return p.y - (W.gravity > 0 ? P_H : P_S); }
  function yBot(W, p) { return p.y + (W.gravity > 0 ? P_S : P_H); }
  function boxOf(W, p) { return { l: p.x - PW / 2, r: p.x + PW / 2, t: yTop(W, p), b: yBot(W, p) }; }
  function cellX0(p) { return Math.floor(p.x - PW / 2 + EPS); }
  function cellX1(p) { return Math.floor(p.x + PW / 2 - EPS); }
  function cellY0(W, p) { return Math.floor(yTop(W, p) + EPS); }
  function cellY1(W, p) { return Math.floor(yBot(W, p) - EPS); }
  function onewayAt(W, x, y) { return tile(W, x, y) === "+"; }

  /* ================= 阻挡判定 ================= */
  function moverAt(W, x, y) { for (const m of W.movers) if (m.x === x && m.y === y) return m; return null; }
  function solidAt(W, x, y) {
    if (y >= W.h) return false;                 // 地图底下是空的：洞穿底界才掉得出去
    if (!inb(W, x, y)) return true;
    if (moverAt(W, x, y)) return true;
    const ch = tile(W, x, y);
    if (ch === "@") return false;                    // 起点只是地板上的记号，不是墙
    if (ch === "w") return false;                    // w 只是轨道，实体在 movers 里
    return !!TILES.def(ch).solid;
  }
  function isPitAt(W, x, y) {
    const ch = tile(W, x, y);
    if (ch === "&") return true;                      // 假地板下面是空的，只是玩家看不出来
    return !!TILES.def(ch).pit;
  }
  function supportAt(W, x, y) {
    if (!inb(W, x, y)) return true;
    if (moverAt(W, x, y)) return true;
    const ch = tile(W, x, y);
    const d = TILES.def(ch);
    if (d.air) return false;                    // 空气踩不住
    if (d.solid || d.oneway) return true;
    return !d.pit && ch !== "&";
  }
  /** 虫子眼中的真实世界：认得假墙假地板，掉不进坑 */
  function bugBlock(W, b, x, y) {
    if (!inb(W, x, y)) return true;
    if (moverAt(W, x, y)) return true;
    if (b.kind === "heisen") return false;            // 海森堡虫穿墙
    const ch = tile(W, x, y);
    if (ch === "w") return false;
    const d = TILES.def(ch);
    return !!d.solid || !!d.pit || ch === "&";
  }
  /** 虫的支撑面与玩家 groundCheck 同一把尺：实心墙 / 单杠 / 移动块才算地板。
   *  「.」这类装饰地板不算 —— 否则重力翻转后虫会落在装饰砖顶上，比玩家走的地面高一层，永远悬着。 */
  function bugSupport(W, x, y) {
    return solidAt(W, x, y) || tile(W, x, y) === "+";
  }
  /** 玩家看到的样子（没被看穿时，假墙假地板会伪装成正常地块） */
  function look(W, x, y) {
    const ch = tile(W, x, y);
    if (W.reveal[idx(W, W.layer, x, y)] > 0) return ch;
    return TILES.lookOf(ch);
  }

  /* ================= 照明 / 记忆 =================
   * 光照是一张「记忆图」：每格再细分 2×2 子格，每个子格一个 0..1 的值。
   * 玩家光圈每 tick 按距离写入（中心 1、边缘 0），同一子格取历史最大值；
   * 窗口 = cfg.mem 秒：超过窗口没再被照到的子格清零，地形回到黑色遮罩。
   * 「原地不动也一直亮」「走过的路保留最高亮度」「一分钟前的光照被清掉」
   * 都是这同一套逻辑自然推出来的，不另打补丁。 */
  const LIGHT_S = 2;               // 每格 2×2 子格，光圈中心不会卡在格子中心
  /** 某格中心到玩家中心的距离（玩家是连续坐标） */
  function cellDist(W, x, y) { return U.dist(x + 0.5, y + 0.5, W.player.x, W.player.y); }
  /** 进场光圈：黑暗关卡开局 2 秒内从 1.6 格张开到 cfg.r */
  function fogR(W) {
    const r = W.cfg.r;
    if (r <= 0) return r;
    const ramp = Math.round(2 * STEP_HZ);
    if (W.tick >= ramp) return r;
    const from = Math.min(1.6, r);
    return from + (r - from) * (W.tick / ramp);
  }
  function updateLight(W) {
    const gw = W.w * LIGHT_S, gh = W.h * LIGHT_S;
    const r = fogR(W);
    if (r <= 0) {                                        // 全图常亮（教学关）
      for (let i = 0; i < W.lightMap.length; i++) { W.lightMap[i] = 1; W.lightT[i] = W.tick; }
      for (let i = 0; i < W.seen.length; i++) { W.seen[i] = 1; W.lit[i] = W.tick; }
      return;
    }
    const px = W.player.x * LIGHT_S, py = W.player.y * LIGHT_S;
    const gr = r * LIGHT_S;
    const gx0 = Math.max(0, Math.floor(px - gr)), gx1 = Math.min(gw - 1, Math.ceil(px + gr));
    const gy0 = Math.max(0, Math.floor(py - gr)), gy1 = Math.min(gh - 1, Math.ceil(py + gr));
    for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) {
      const wx = (gx + 0.5) / LIGHT_S, wy = (gy + 0.5) / LIGHT_S;
      const d = U.dist(wx, wy, W.player.x, W.player.y);
      if (d > r) continue;
      const t = d / r;
      /* 中心 55% 半径保持全亮，最外 45% 快速降下去：手电筒式的光圈，
         既保住「保持最高亮度」，边缘又不糊成一整片 */
      const k = t < 0.55 ? 1 : (1 - t) / 0.45;
      const gi = gy * gw + gx;
      if (k > W.lightMap[gi]) W.lightMap[gi] = k;
      W.lightT[gi] = W.tick;
      const ci = idx(W, W.layer, Math.floor(wx), Math.floor(wy));
      W.seen[ci] = 1; W.lit[ci] = W.tick;
    }
    /* 灯 / commit / PR 的自发光：它们本来就在 tiles.js 里写了 lamp 半径，
       但以前只收集进 W.lamps 没真的画进光照图 —— 现在每 tick 盖一遍，
       时间戳跟着刷新，所以永远亮着，不会被 mem 窗口回收。 */
    for (const lp of (W.lamps || [])) stampLight(W, lp.x + 0.5, lp.y + 0.5, lp.r, 1);
    /* 内存泄漏是紫色光源：照亮的范围跟着圈一起长大，每 tick 刷新、不被记忆窗口回收 */
    for (const lk of (W.leaks || [])) if (lk.on) stampLight(W, lk.x + 0.5, lk.y + 0.5, lk.r, 1);

    /* 一分钟前的光照被清出窗口；窗口内的保留。
       过期不瞬间清零，而是约 1 秒淡出 —— 回收的那一下也要平滑 */
    if (W.cfg.mem > 0) {
      const win = W.cfg.mem * STEP_HZ;
      for (let gi = 0; gi < W.lightMap.length; gi++) {
        if (W.lightMap[gi] <= 0) continue;
        if (W.tick - W.lightT[gi] > win) {
          W.lightMap[gi] *= 0.94;
          if (W.lightMap[gi] < 0.01) W.lightMap[gi] = 0;
        }
      }
    }
  }
  /** 往光照记忆图里盖一圈光（探针用）。
   *  和 updateLight 的玩家光圈同一套子格坐标 / 同一套衰减曲线、同一个 lightT 时间戳，
   *  所以探针留下的光会被 updateLight 的 cfg.mem 窗口自然回收 —— 玩家亮 20 秒，它也亮 20 秒。 */
  function stampLight(W, wx, wy, r, strength) {
    if (!(r > 0)) return;
    const S = LIGHT_S, gw = W.w * S, gh = W.h * S;
    const px = wx * S, py = wy * S, gr = r * S;
    const gx0 = Math.max(0, Math.floor(px - gr)), gx1 = Math.min(gw - 1, Math.ceil(px + gr));
    const gy0 = Math.max(0, Math.floor(py - gr)), gy1 = Math.min(gh - 1, Math.ceil(py + gr));
    for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) {
      const sx = (gx + 0.5) / S, sy = (gy + 0.5) / S;
      const d = U.dist(sx, sy, wx, wy);
      if (d > r) continue;
      const t = d / r;
      const k = (t < 0.55 ? 1 : (1 - t) / 0.45) * (strength == null ? 1 : strength);
      const gi = gy * gw + gx;
      if (k > W.lightMap[gi]) W.lightMap[gi] = k;
      W.lightT[gi] = W.tick;
    }
  }

  /** 此刻是否在玩家光圈里（实时观测，记忆不算） */
  function observed(W, x, y) {
    const r = fogR(W);
    if (r <= 0) return true;
    return cellDist(W, x, y) <= r;
  }
  /** 渲染亮度：直接读光照记忆图（0 = 没去过 / 已过期，1 = 刚照到） */
  function brightness(W, x, y) {
    const gw = W.w * LIGHT_S;
    const gx = Math.min(gw - 1, Math.max(0, Math.floor((x + 0.5) * LIGHT_S)));
    const gy = Math.min(W.h * LIGHT_S - 1, Math.max(0, Math.floor((y + 0.5) * LIGHT_S)));
    return W.lightMap[gy * gw + gx] || 0;
  }
  /** 记忆还剩几秒（调试用） */
  function memLeft(W, x, y) {
    const i = idx(W, W.layer, x, y);
    if (!W.seen[i] || W.lit[i] < 0) return 0;
    return W.cfg.mem - (W.tick - W.lit[i]) * DT;
  }

  /* ================= 建关 ================= */
  function create(li, opts) {
    opts = opts || {};
    const base = LEVELS[li];
    if (!base) throw new Error("没有第 " + li + " 关");
    /* opts.phase：第 4 关的「第二相位」变体（good/bad），本身也是一份关卡形状的数据。
       身份（li/id/name）仍用本关，地图 / 虫群 / 事件 / 教学用变体。 */
    const lv = opts.phase || base;

    const layers = [flat(lv.rows)];
    const st = findChar(lv.rows, "@");

    const W = {
      li, id: base.id, name: base.name, phase: opts.phase ? 1 : 0, phaseKind: opts.phaseKind || null,
      mode: lv.mode || "top", modeBase: lv.mode || "top",
      w: lv.w || lv.rows[0].length, h: lv.h || lv.rows.length, layers, layer: 0,
      dyn: {},
      lit: new Array(layers.length * lv.w * lv.h).fill(-1),
      seen: new Array(layers.length * lv.w * lv.h).fill(0),
      reveal: new Array(layers.length * lv.w * lv.h).fill(0),
      flashes: [],
      probes: [],                // 飞行中的 console.log 探针（可快照）
      lastProbe: null,           // 最近一次落点，渲染 5×5 边界用
      player: { x: st.x + 0.5, y: st.y + 1 - P_S, cx: st.x, cy: st.y,
                vx: 0, vy: 0, dir: 1, lastDx: 1, lastDy: 0,
                grounded: false, coyote: 0, jumpBuf: 0, dropT: 0, landT: 0,
                cast: null, dead: false, inv: 0, stun: 0, logCd: 0 },
      bugs: [], ambushes: [], movers: [], bands: [], leaks: [], ghosts: [], trail: [], snakes: null, leakGame: null, snakeGame: null,
      tools: { test: (lv.tools && lv.tools.test) || 0 },
      commitLog: [], entropy: 0, reverted: 0, kills: 0, seenKinds: {},
      /* 本局统计：只给通关时的成就判定用。不进快照（回档不抹掉「曾经」），重进关卡重新归零。 */
      runStats: { deaths: 0, leakFails: 0, snakeFails: 0, ambushTriggers: 0, logUses: 0, manualCommits: 0, depsSolved: 0, legacyTests: 0, timerDefuses: 0 },
      tick: 0, seed: opts.seed || (1234 + li * 77), rng: U.rngNew(opts.seed || (1234 + li * 77)),
      fired: {}, notes: [], toasts: [], flags: {}, tutFlags: {}, tutStep: 0,
      tutArm: 0, talkStep: 0, talkLine: 0,
      dialogs: lv.dialogs || [], dialogDone: {}, curDialog: -1,
      cfg: { r: lv.fog ? lv.fog.r : 4, mem: lv.fog && lv.fog.mem != null ? lv.fog.mem : 60 },
      prReady: false, gravity: 1, jump: lv.jump || 2,
      pDeadly: lv.pDeadly !== false, maxBugs: lv.maxBugs || 40,
      idc: 1, lamps: [], lampCov: [], mapCommits: collect(lv.rows, "o"),
      lightS: LIGHT_S, lightMap: [], lightT: [],
      prs: collect(lv.rows, "P"), fakePrs: collect(lv.rows, "!"),
      deps: [], belts: [], events: lv.events || [], tut: lv.tut || [],
      mutatePts: lv.mutate || [], mutateWall: !!lv.mutateWall
    };
    W.lightMap = new Array(W.w * W.h * LIGHT_S * LIGHT_S).fill(0);
    W.lightT = new Array(W.w * W.h * LIGHT_S * LIGHT_S).fill(-1);

    /* 给 bugs.js 的窄接口：只暴露它需要的动作，闭包在 W 上，快照/回档后依然有效 */
    W.api = {
      /* 虫子只认识格子：给它一个中心格代理，免得 AI 拿浮点坐标去算邻格 */
      get player() { return { x: W.player.cx, y: W.player.cy }; },
      get gravity() { return W.gravity; },
      get mode() { return W.mode; },
      tile: (x, y) => tile(W, x, y),
      bugBlock: (b, x, y) => bugBlock(W, b, x, y),
      support: (x, y) => bugSupport(W, x, y),
      observed: (x, y) => observed(W, x, y),
      move: (b, dx, dy) => bugMove(W, b, dx, dy),
      place: (b, x, y) => { b.x = x; b.y = y; b.fly = JUMP_FLY_T; },   // 跳虫大跳：格子立刻到位，身体 0.1 秒直线飞过去（见滑行循环）
      remove: (b) => removeBug(W, b),
      spawn: (kind, x, y) => spawn(W, kind, x, y),
      explode: (x, y, r, why) => explode(W, x, y, r, why),
      toast: (text, tone) => toast(W, text, tone),
      note: text => note(W, text),
      sfx,
      rnd: () => U.rnd(W.rng),
      shuffle: arr => U.shuffle(W.rng, arr),
      nextId: () => W.idc++
    };

    /* 灯 / 依赖 / 传送带 的静态表 */
    for (let y = 0; y < W.h; y++) for (let x = 0; x < W.w; x++) {
      const ch = tileRaw(W, 0, x, y), d = TILES.def(ch);
      if (d.lamp) {
        W.lamps.push({ x, y, r: d.lamp });
        const cov = [];
        for (let yy = y - 4; yy <= y + 4; yy++) for (let xx = x - 4; xx <= x + 4; xx++)
          if (inb(W, xx, yy) && U.dist(xx, yy, x, y) <= d.lamp) cov.push(idx(W, 0, xx, yy));
        W.lampCov.push(cov);
      }
      if (ch === "d") W.deps.push({ x, y });
      if (ch === "b") W.belts.push({ x, y, dir: beltDirOf(lv, x, y) });
    }

    /* 依赖顺序：level.pads 给的是 W.deps 的下标序列 */
    W.depOrder = (lv.pads || W.deps.map((_, i) => i)).slice();
    W.depNext = 0;

    /* 虫子 */
    for (const s of (lv.bugs || [])) {
      const b = spawn(W, s.kind, s.at[0], s.at[1]);
      if (b) {
        if (s.dir === "v") { b.dx = 0; b.dy = 1; } else if (s.dir === "h") { b.dx = 1; b.dy = 0; }
        if (s.speed) b.cd = Math.round(s.speed * S);
        if (s.range) b.range = s.range;
      }
    }
    /* 天花板伏击：开局不建实体，只记下伏击点；玩家从下方经过才随机扑下一只虫。 */
    for (const a of (lv.ambush || [])) W.ambushes.push({ x: a.at[0], y: a.at[1], range: a.range || 4 });
    for (const m of (lv.movers || [])) {
      W.movers.push({ x: m.at[0], y: m.at[1], ox: m.at[0], oy: m.at[1],
                      axis: m.axis || "x", span: m.span || 3, step: m.step || 1,
                      cd: Math.round((m.delay || 0) * S), rate: Math.round((m.rate || 8) * S),
                      dir: m.dir === "n" || m.dir === "w" ? -1 : 1 });
    }
    for (const c of (lv.ci || [])) W.bands.push(mkBand(c));
    for (const l of (lv.leak || [])) W.leaks.push({ x: l.at[0], y: l.at[1], r: l.r0 || 0.5, rate: l.rate || 8, grow: l.grow || 1, cap: l.cap || null, ticks: 0, on: true,
      ptr: { x: l.at[0] + 0.5 + (l.r0 || 0.5) + 1.2, y: l.at[1] + 0.5, a: 0, cool: 0 } });
    for (const g of (lv.ghosts || [])) W.ghosts.push({ i: 0, x: g.at[0], y: g.at[1], lag: Math.round((g.lag || 5) * STEP_HZ), speed: g.speed || 1, on: !!lv.ghostTrail });
    if (lv.ghostTrail) W.flags.trailOn = true;

    if (lv.snake) W.snakeGame = initSnakeGame(W, lv.snake);

    /* 开局先落一个 init commit，否则第一次死亡无处可回 */
    pushCommit(W, "起点 · " + lv.name, true);
    updateLight(W);
    W.flags.started = true;
    return W;
  }

  /* CI 抖动：流水线不是常亮的，它每隔一会儿就要"重试"一次。
   * 亮 onT 个 tick、熄 offT 个 tick（缺省 10/6 是旧 8Hz 时代的数，换算后 = 亮 1.25 秒 / 熄 0.75 秒，
   * 一个周期正好 2 秒），熄的那几 tick 既不扫人也不扫虫，那是留给玩家穿过去的缝。
   * 全部由 bd.t 推出来，纯数据进快照，回档后节奏一模一样。
   * loop:true 的红光带走出边界后从另一侧折返，不会把 on 置 false —— 相位 3 靠它常驻 4 条 CI。 */
  function mkBand(c) {
    const axis = c.axis || (c.dir === "n" || c.dir === "s" ? "y" : "x");
    /* 关卡里的 onT/offT 是旧 8Hz tick 数（缺省 10/6 = 亮 1.25s / 熄 0.75s） */
    const onT = Math.round((c.onT || 10) * S), offT = Math.round((c.offT || 6) * S);
    return { axis, pos: axis === "y" ? c.at[1] : c.at[0], dir: (c.dir === "w" || c.dir === "n") ? -1 : 1,
             speed: c.speed || 0.5, thick: 0.5, on: true,
             onT, offT, cyc: onT + offT, t: 0, lit: true, justLit: false, loop: !!c.loop };
  }
  function beltDirOf(lv, x, y) {
    for (const b of (lv.belts || [])) if (b.at[0] === x && b.at[1] === y) return b.dir || "e";
    return "e";
  }
  const BELT_VEC = { e: [1, 0], w: [-1, 0], n: [0, -1], s: [0, 1] };

  /* ================= 虫群 ================= */
  function bugAt(W, x, y) { for (const b of W.bugs) if (b.x === x && b.y === y) return b; return null; }
  function nextIdFor(W) { return W.idc++; }

  function makeBug(W, kind, x, y) {
    const k = BUGS.get(kind);
    const b = {
      id: nextIdFor(W), kind, x, y, cd: kind === "egg" ? BUGS.KINDS.egg.hatch * STEP_HZ : Math.round((k.speed || 0) * S),
      hp: k.hp || 1, tested: false, frozen: 0, stun: 0,
      dx: k.chase ? 0 : (x % 2 ? 1 : -1), dy: 0,
      jumpCd: k.jump ? Math.round(k.jump * S) : null, fuse: k.fuse ? k.fuse * STEP_HZ : null,
      justJumped: 0, fly: 0, range: null, vy: 0,
      sx: x, sy: y, hx: x, hy: y      // 出生点：带 range 的巡逻虫围着它来回
    };
    if (kind === "heisen") { b.dx = 1; }
    return b;
  }

  function spawn(W, kind, x, y) {
    if (!inb(W, x, y)) return null;
    if (W.bugs.length >= W.maxBugs) return null;
    if (bugAt(W, x, y)) return null;
    const ch = tile(W, x, y), d = TILES.def(ch);
    if (kind !== "heisen" && (d.solid || d.pit || ch === "&")) return null;
    const b = makeBug(W, kind, x, y);
    W.bugs.push(b);
    W.seenKinds[kind] = (W.seenKinds[kind] || 0) + 1;
    if (W.seenKinds[kind] === 1) {
      const c = BUGS.codex(kind);
      note(W, "新种甲虫 · " + c.name + "：" + c.text);
      sfx("spawn");
    }
    if (W.prReady && kind !== "egg") toast(W, "PR 已经解锁了，但又有虫子爬出来：" + BUGS.get(kind).label, "warn");
    return b;
  }
  function removeBug(W, bug) {
    for (let i = 0; i < W.bugs.length; i++) if (W.bugs[i].id === bug.id) {
      if (bug.kind === "timer" && !bug.detonating) W.runStats.timerDefuses++;
      W.bugs.splice(i, 1); return;
    }
  }
  function bugMove(W, b, dx, dy) {
    if (!dx && !dy) return false;
    /* 横版里虫不能逆重力爬（复现虫原地弹跳、跳虫悬空都源于此）；海森堡虫是幽灵，豁免。
       往下走照旧放行 —— 那等于加速下落，掉落实体由 bugGravity 兜底。 */
    if (W.mode === "side" && dy === -W.gravity && b.kind !== "heisen") return false;
    const nx = b.x + dx, ny = b.y + dy;
    if (bugBlock(W, b, nx, ny)) return false;
    const other = bugAt(W, nx, ny);
    if (other) return false;
    b.x = nx; b.y = ny;
    if (b.kind === "heisen" && !b.dx && !b.dy) { b.dx = dx; b.dy = dy; }
    return true;
  }

  /** 定时虫爆炸：十字 r 格内全灭 */
  function explode(W, x, y, r, why) {
    sfx("boom");
    note(W, why || "爆炸");
    if (W.player.cx === x || W.player.cy === y) {
      const d = Math.abs(W.player.cx - x) + Math.abs(W.player.cy - y);
      if (d <= r) die(W, why || "定时虫在十字范围内炸了");
    }
    for (const b of W.bugs.slice()) {
      if (b.x !== x && b.y !== y) continue;
      if (Math.abs(b.x - x) + Math.abs(b.y - y) > r) continue;
      if (b.x === x && b.y === y) continue;
      removeBug(W, b);
      W.kills++;
    }
    removeBug(W, bugAt(W, x, y) || { id: -1 });
    /* 震塌附近的 TODO */
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (!inb(W, nx, ny)) continue;
      if (tile(W, nx, ny) === "t") setTile(W, nx, ny, "~");
    }
  }

  /* ================= 工具动作 ================= */
  /** 修理/盖测试的选靶：玩家判定箱中心到虫盒中心的连续距离，取 1.6 格内最近的一只。
   *  和 finishCast 的完成距离同一把尺 —— 对角贴着也能修，不会"看着近却修不了"；
   *  用连续坐标对滑行中的虫也算得准（身体在哪，就从哪算起）。 */
  function adjacentBug(W) {
    const p = W.player;
    const pcy = p.y + W.gravity * (P_S - P_H) / 2;      // 判定箱几何中心（箱体上下不对称）
    let best = null, bd = 1.6;
    for (const b of W.bugs) {
      const bx = b.sx != null ? b.sx : b.x, by = b.sy != null ? b.sy : b.y;
      const d = U.dist(p.x, pcy, bx + 0.5, by + 0.5);
      if (d <= bd) { bd = d; best = b; }
    }
    return best;
  }

  function act(W, name) {
    const p = W.player;
    if (p.dead || W.won) return;
    if (name === "commit") return doCommit(W);
    if (name === "log") return doLog(W);
    if (p.cast) { if (name === "fix" || name === "test") p.cast = null; return; }
    const pickTarget = verb => {
      const b = adjacentBug(W);
      if (!b) { toast(W, "离远了 —— 进 1.6 格内再 " + verb, "warn"); return null; }
      return b;
    };
    if (name === "fix") {
      const b = pickTarget("修"); if (!b) return;
      p.cast = { type: "fix", turns: 0.375, bug: b.id }; sfx("cast"); flag(W, "wantKill");
    } else if (name === "test") {
      if (W.tools.test <= 0) { toast(W, "测试配额用完了，剩下的祖传虫只能绕", "bad"); return; }
      const b = pickTarget("盖测试"); if (!b) return;
      p.cast = { type: "test", turns: 0.5, bug: b.id }; sfx("cast");
    }
  }

  function finishCast(W) {
    const c = W.player.cast; if (!c) return;
    W.player.cast = null;
    let bug = null;
    for (const b of W.bugs) if (b.id === c.bug) bug = b;
    if (!bug) { toast(W, "目标跑了", "warn"); return; }
    /* 边走边修：完成那一刻还贴着就行。距离 = 玩家判定箱中心 ↔ 虫盒中心 ——
     * 箱体上下不对称（阴影沿 P_S / 胸口沿 P_H），垂直中心在锚点下方 gravity×(P_S−P_H)/2 处 */
    const bx = bug.sx != null ? bug.sx : bug.x, by = bug.sy != null ? bug.sy : bug.y;
    const pcy = W.player.y + W.gravity * (P_S - P_H) / 2;
    if (U.dist(W.player.x, pcy, bx + 0.5, by + 0.5) > 1.6) { toast(W, "它跑开了，得重新贴上去", "warn"); return; }
    if (c.type === "test") {
      const kk = BUGS.get(bug.kind);
      /* 普通虫本来就不会「删了复发」，别把宝贵的配额浪费在它身上 ——
       * 否则教学关里手滑给游荡虫盖了测试，祖传虫就再也删不掉了。 */
      if (!kk.needsTest) {
        sfx("fail");
        toast(W, "「" + kk.label + "」不用盖测试 —— 配额留给祖传虫 / 本体", "warn");
        return;
      }
      W.tools.test--; bug.tested = true; W.runStats.legacyTests++; sfx("test");
      toast(W, "给「" + kk.label + "」盖了测试，现在删它不会复发", "good");
      flag(W, "test");
      return;
    }
    const seen = observed(W, bug.x, bug.y);
    const ok = BUGS.killable(bug, seen);
    if (!ok.ok) { sfx("fail"); toast(W, ok.why, "bad"); return; }
    killBug(W, bug);
  }

  function killBug(W, bug) {
    const k = BUGS.get(bug.kind);
    if (bug.kind === "boss") {
      /* 本体每次被修都会掉血并释放甲虫：盖过测试掉 1 管、只放 1 只；
         裸修只掉半管（三管血要修 6 次）并放 4 只。测试是一次性的 ——
         每次修完都清掉 tested，下一管血必须重新按 K。 */
      const wasTested = !!bug.tested;
      const want = wasTested ? 1 : 4;
      let released = 0;
      for (let tries = 0; tries < want * 24 && released < want; tries++) {
        const spot = randomTileNear(W, bug.x, bug.y, 6);
        if (spot && spawn(W, "walk", spot.x, spot.y)) released++;
      }
      bug.hp = Math.max(0, (bug.hp || 3) - (wasTested ? 1 : 0.5));
      bug.tested = false;
      bug.frozen = bug.hp > 0 ? Math.round(6 * S) : bug.frozen;
      sfx(bug.hp > 0 ? "alarm" : "fix");
      note(W, "祖传本体掉 1 管血（" + (wasTested ? "已测试" : "未测试") + "）→ 释放 " + released + " 只甲虫");
      if (bug.hp > 0) {
        toast(W, "祖传本体还剩 " + bug.hp + " 管血；" +
          (wasTested ? "盖过测试只放出 " + released + " 只甲虫" : "没盖测试只掉了半管血，放出了 " + released + " 只甲虫") +
          "。测试已失效，下次修要重新按 K", "warn");
        return;
      }
      removeBug(W, bug);
      W.kills++;
      note(W, "修掉一只「" + k.label + "」");
      flag(W, "kill");
      checkPr(W);
      return;
    }
    if (k.needsTest && !bug.tested) {
      /* 教学关兜底：不盖测试直接删只会挨一句提示，不会真的分裂 ——
         保住「先盖测试再删」这一课。通关本身不受教学进度限制（PR 激活即可踩）。 */
      if (LEVELS[W.li].requireTut && W.tutStep < W.tut.length) {
        bug.stun = Math.max(bug.stun, Math.round(1.5 * STEP_HZ));
        sfx("fail");
        toast(W, "教学：先按 K 给它盖测试 —— 裸删会当场裂成两只，这一步就过不去了", "warn");
        return;
      }
      removeBug(W, bug);
      let grew = 0;
      for (let tries = 0; tries < 14 && grew < 2; tries++) {
        const spot = randomTileNear(W, bug.x, bug.y, 5);
        if (spot && spawn(W, "walk", spot.x, spot.y)) grew++;
      }
      sfx("fail");
      toast(W, "改 1 行 · 炸 47 处：没盖测试就删「" + k.label + "」，长出 " + grew + " 只新虫", "bad");
      note(W, "未加测试的删除 → 复发 +" + grew);
      return;
    }
    removeBug(W, bug);
    W.kills++;
    sfx("fix");
    note(W, "修掉一只「" + k.label + "」");
    flag(W, "kill");
    checkPr(W);
  }
  /** 还没解决的内存泄漏数：只有 lk.on 变 false 才算解除。 */
  function leaksLeft(W) {
    let n = 0;
    for (const lk of (W.leaks || [])) if (lk.on) n++;
    return n;
  }
  /** PR 门只拦「活甲虫」：虫卵不算（留给漏网之鱼成就）。 */
  function blockingBugs(W) {
    let n = 0;
    for (const b of W.bugs) if (b.kind !== "egg") n++;
    return n;
  }
  function checkPr(W, quiet) {
    if (W.prReady || blockingBugs(W) > 0) return;
    const leaking = leaksLeft(W);
    if (leaking > 0) {
      if (!quiet) toast(W, "挡路的甲虫清完了，但还有 " + leaking + " 处内存泄漏没解决 —— PR 门还没开", "warn");
      return;
    }
    W.prReady = true; sfx("unlock");
    if (!quiet) toast(W, (W.bugs.length ? "只剩虫卵了 —— " : "甲虫清零、内存泄漏全部解除 —— ") +
      "PR 解锁，去踩亮着的 PR 门", "good");
    for (const pr of W.prs) note(W, "PR 门亮在 " + pr.x + "," + pr.y);
  }

  function randomTileNear(W, cx, cy, rad, min) {
    for (let tries = 0; tries < 26; tries++) {
      const x = cx + U.rint(W.rng, rad * 2 + 1) - rad, y = cy + U.rint(W.rng, rad * 2 + 1) - rad;
      if (!inb(W, x, y) || solidAt(W, x, y) || isPitAt(W, x, y)) continue;
      if (x === W.player.cx && y === W.player.cy) continue;
      if (min && U.dist(x, y, cx, cy) < min) continue;     // 摘到"附近"不该等于贴脸
      if (bugAt(W, x, y)) continue;
      return { x, y };
    }
    return null;
  }
  function randomDarkTile(W) {
    for (let tries = 0; tries < 44; tries++) {
      const x = U.rint(W.rng, W.w), y = U.rint(W.rng, W.h);
      if (solidAt(W, x, y) || isPitAt(W, x, y)) continue;
      if (x === W.player.cx && y === W.player.cy) continue;
      if (U.dist(x, y, W.player.cx, W.player.cy) < 2.5) continue;
      if (bugAt(W, x, y)) continue;
      return { x, y };
    }
    return null;
  }

  function doLog(W) {
    const p = W.player;
    if (p.logCd > 0) { toast(W, "日志还在刷，等一秒", "warn"); return; }
    let dx = p.dir, dy = 0;
    /* 俯视朝向是单轴单位向量（lastDx/lastDy 互斥，初值 (1,0)）——不能给 lastDx 补 || 1：
       朝上 / 朝下时 lastDx 正当为 0，补成 1 会把探针斜着丢出去。 */
    if (W.mode === "top") { dx = p.lastDx; dy = p.lastDy; }
    else if (p.lastDy === -1) { dx = 0; dy = -1; }
    /* 位移和旧版完全一致：从玩家中心朝面向扫，最远 LOG_RANGE 格，
       撞到实心就停在最后一格。区别只是现在真的飞过去，而不是瞬移闪光。 */
    let steps = 0;
    for (let i = 1; i <= LOG_RANGE; i++) {
      const nx = p.cx + dx * i, ny = p.cy + dy * i;
      if (!inb(W, nx, ny) || solidAt(W, nx, ny)) break;
      steps = i;
    }
    W.probes.push({
      x: p.x, y: p.y, ox: p.x, oy: p.y,
      dx, dy, dist: steps, speed: LOG_RANGE / LOG_TRAVEL,
      t: 0, lightR: LOG_LIGHT_R, seed: W.idc++
    });
    p.logCd = 1.375;
    W.runStats.logUses++;
    sfx("log");
    flag(W, "log");
    note(W, "console.log 丢出：恒速直线飞，位移 " + steps + " 格");
  }

  /** 飞行中的探针：恒速（满程 6 格 / 0.2 秒）直线推进，飞够位移就落地销毁 ——
   *  前方有墙时位移短、落地早，但速度不打折；撞到实心也立即落地。
   *  每 tick 在探针周围盖一圈光 —— 它走过的地方会按 cfg.mem 的记忆窗口留在 lightMap 里。 */
  function updateProbes(W) {
    if (!W.probes || !W.probes.length) return;
    for (let i = W.probes.length - 1; i >= 0; i--) {
      const q = W.probes[i];
      q.t += DT;
      if (q.dist > 0) {
        const step = q.speed * DT;
        const nx = q.x + q.dx * step, ny = q.y + q.dy * step;
        const cx = Math.floor(nx), cy = Math.floor(ny);
        if (!inb(W, cx, cy) || solidAt(W, cx, cy)) { detonateProbe(W, q); W.probes.splice(i, 1); continue; }
        q.x = nx; q.y = ny;
      }
      stampLight(W, q.x, q.y, q.lightR, 1);
      if (q.dist <= 0 || q.t * q.speed >= q.dist - 1e-6) {
        /* 收尾时对齐到「正好 dist 格」的位置：12 个 tick 的浮点累计不能歪 */
        q.x = q.ox + q.dx * q.dist;
        q.y = q.oy + q.dy * q.dist;
        detonateProbe(W, q);
        W.probes.splice(i, 1);
      }
    }
  }

  /** 探针落地：照明、5×5 看穿假地块、晃停范围内的虫。 */
  function detonateProbe(W, q) {
    const cx = Math.floor(q.x), cy = Math.floor(q.y);
    /* 落点再盖一圈更亮的光，然后交给 updateLight 一起按 cfg.mem 回收 */
    stampLight(W, q.x, q.y, q.lightR * 1.35, 1);
    W.flashes.push({ x: q.x, y: q.y, r: q.lightR * 1.5,
                     ticks: Math.round(0.4 * STEP_HZ), max: Math.round(0.4 * STEP_HZ), probe: true });
    W.lastProbe = { x: cx + 0.5, y: cy + 0.5, tick: W.tick, r: LOG_REVEAL_R };
    let hidden = 0;
    for (let dy = -LOG_REVEAL_R; dy <= LOG_REVEAL_R; dy++) for (let dx = -LOG_REVEAL_R; dx <= LOG_REVEAL_R; dx++) {
      const x = cx + dx, y = cy + dy;
      if (!inb(W, x, y)) continue;
      const i = idx(W, W.layer, x, y);
      W.reveal[i] = Math.max(W.reveal[i], LOG_REVEAL_TICKS);
      const ch = tile(W, x, y);
      if (isHiddenTrap(ch)) hidden++;
    }
    let stunned = 0;
    for (const b of W.bugs) {
      const bx = b.sx != null ? b.sx : b.x, by = b.sy != null ? b.sy : b.y;
      if (U.dist(bx + 0.5, by + 0.5, q.x, q.y) <= LOG_STUN_R) {
        b.stun = Math.max(b.stun, LOG_STUN_TICKS);
        stunned++;
      }
    }
    if (hidden) {
      W.tutFlags.ev_scout = W.tick;
      note(W, "console.log 照出 " + hidden + " 处「看着不一样」的地块");
    }
    note(W, "console.log 停在 " + cx + "," + cy + "：5×5 探路" + (stunned ? "，晃停 " + stunned + " 只虫 6 秒" : ""));
    sfx("tick");
  }

  /** 会被 console.log 照出原形的隐藏地块：假墙 / 假地板 / TODO 砖 / 脆板。
   *  这几个的 look 都是别人，正常走上去才会中招。 */
  function isHiddenTrap(ch) {
    return ch === "&" || ch === "\"" || ch === "t" || ch === "s";
  }

  /* ================= commit / 回档 ================= */
  const SNAP_V = 2;
  /* commitLog 里每个 entry 自己带 snap；trail 在 60Hz 下会涨到几万点。
   * 这两样都不进快照，否则快照会自我嵌套、把 localStorage 撑爆。 */
  const SNAP_SKIP = { api: 1, lampCov: 1, toasts: 1, tutStep: 1, tutFlags: 1, tutArm: 1,
                      talkStep: 1, talkLine: 1, curDialog: 1,
                      commitLog: 1, trail: 1, sv: 1, runStats: 1,
                      onCommit: 1, onDeath: 1, onWin: 1, onToast: 1, onTut: 1 };
  function snap(W) {
    const copy = { sv: SNAP_V };
    for (const k in W) {
      if (SNAP_SKIP[k]) continue;
      if (typeof W[k] === "function") continue;
      copy[k] = W[k];
    }
    copy.notes = W.notes.slice(-8);
    copy.toasts = [];
    return JSON.stringify(copy);
  }

  /** commit 指纹：挑出「会留在存档里的玩法状态」，判断脚下这个点还能不能落新 commit。
   *  活的 W 和 parse 出来的快照字段同名，同一个函数两边都能吃。
   *  故意不进指纹的：tick、光照记忆（lit/seen/reveal）、逐帧倒计时（cd/stun 等按秒取整，
   *  o2/scrambled/rush 这类只看正负）—— 否则站着不动指纹也一直在变，"没变化"永远判不出来。 */
  function commitSig(s) {
    const r2 = v => Math.round(v * 100) / 100;
    const sec = t => t > 0 ? Math.ceil(t / STEP_HZ) : 0;
    const dyn = {};
    for (const k in s.dyn) {
      const d = s.dyn[k];
      dyn[k] = [d.depHit ? 1 : 0, d.todoT != null ? 1 : 0, d.crumbleT != null ? 1 : 0];
    }
    const flags = {};
    for (const k in s.flags) {
      const v = s.flags[k];
      flags[k] = typeof v === "number" ? (v > 0 ? 1 : 0) : v;
    }
    return JSON.stringify({
      p: [r2(s.player.x), r2(s.player.y), s.player.dir, s.player.lastDx, s.player.lastDy, s.player.cast ? 1 : 0],
      tools: s.tools.test,
      bugs: (s.bugs || []).map(b => [b.kind, b.x, b.y, b.hp || 1, b.tested ? 1 : 0, b.fly ? 1 : 0,
                                     sec(b.cd), sec(b.stun), sec(b.frozen), sec(b.jumpCd), sec(b.fuse),
                                     r2(b.sx != null ? b.sx : b.x), r2(b.sy != null ? b.sy : b.y), r2(b.vy || 0)]),
      ambushes: (s.ambushes || []).map(a => [a.x, a.y, a.range]),
      layer: s.layer, mode: s.mode, gravity: s.gravity, layers: s.layers, dyn, flags,
      k: s.kills, e: s.entropy, rv: s.reverted, pr: s.prReady ? 1 : 0,
      depNext: s.depNext, idc: s.idc,
      leaks: (s.leaks || []).map(l => [l.x, l.y, l.r]),
      movers: (s.movers || []).map(m => [m.x, m.y])
    });
  }

  /** 旧 8Hz 快照 → 60Hz + 连续坐标。只在目标快照没有 sv 时跑一次。 */
  function retime(o) {
    const mul = S, sec = 1 / 8;          // 旧 tick 数 → 新 tick 数 / 秒
    const p = o.player;
    o.tick = (o.tick || 0) * mul;
    if (p) {
      p.x = (p.x || 0) + 0.5;
      p.y = (p.y || 0) + 1 - P_S;                   // 旧格坐标 → 连续坐标：让判定箱整个落在格内
      p.vx = 0; p.vy = 0; p.airUp = 0;
      p.grounded = false; p.coyote = 0; p.jumpBuf = 0; p.dropT = 0;
      p.logCd = (p.logCd || 0) * sec;
      p.inv = (p.inv || 0) * sec;
      p.stun = (p.stun || 0) * sec;
      if (p.cast) p.cast.turns = (p.cast.turns || 0) * sec;
      p.cx = Math.floor(p.x); p.cy = Math.floor(p.y);
    }
    if (o.lit) for (let i = 0; i < o.lit.length; i++) if (o.lit[i] > 0) o.lit[i] *= mul;
    if (o.reveal) for (let i = 0; i < o.reveal.length; i++) if (o.reveal[i] > 0) o.reveal[i] *= mul;
    if (o.dyn) for (const k in o.dyn) {
      const d = o.dyn[k];
      if (d.todoT != null) d.todoT *= mul;
      if (d.crumbleT != null) d.crumbleT *= mul;
    }
    if (o.bugs) for (const b of o.bugs) {
      b.cd = (b.cd || 0) * mul;
      if (b.jumpCd != null) b.jumpCd *= mul;
      if (b.fuse != null) b.fuse *= mul;
      b.frozen = (b.frozen || 0) * mul;
      b.stun = (b.stun || 0) * mul;
      b.justJumped = (b.justJumped || 0) * mul;
      b.sx = b.x; b.sy = b.y; b.vy = 0;
    }
    if (o.movers) for (const m of o.movers) {
      m.cd = (m.cd || 0) * mul;
      m.rate = (m.rate || 0) * mul;
      if (m.delay != null) m.delay *= mul;
    }
    if (o.bands) for (const bd of o.bands) {
      bd.t = (bd.t || 0) * mul;
      bd.onT = (bd.onT || 0) * mul;
      bd.offT = (bd.offT || 0) * mul;
      bd.cyc = (bd.cyc || 0) * mul;
    }
    if (o.leaks) for (const lk of o.leaks) lk.ticks = (lk.ticks || 0) * mul;
    if (o.flashes) for (const f of o.flashes) f.ticks = (f.ticks || 0) * mul;
    if (o.flags) {
      if (o.flags.scrambled) o.flags.scrambled *= mul;
      if (o.flags.o2) o.flags.o2 *= sec;
    }
    if (o.ghosts) for (const g of o.ghosts) {
      g.lag = (g.lag || 0) * mul; g.i = 0;
      g.x = (g.x || 0) + 0.5; g.y = (g.y || 0) + 0.5;
    }
    if (o.commitLog) for (const c of o.commitLog) {
      c.turn = (c.turn || 0) * mul;
      if (c.x != null) c.x += 0.5;
      if (c.y != null) c.y += 0.5;
      c.cx = Math.floor(c.x); c.cy = Math.floor(c.y);
    }
    o.trail = [];
    o.modeBase = o.modeBase || o.mode;
    o.sv = SNAP_V;
  }

  function restore(W, text) {
    const obj = JSON.parse(text);
    if (obj.sv !== SNAP_V) retime(obj);
    const keep = { api: W.api, lampCov: W.lampCov, toasts: W.toasts, commitLog: W.commitLog,
                   onCommit: W.onCommit, onDeath: W.onDeath, onWin: W.onWin, onToast: W.onToast,
                   onTut: W.onTut };
    for (const k in obj) W[k] = obj[k];
    for (const k in keep) if (keep[k] !== undefined) W[k] = keep[k];
    /* 旧快照没有探针 / 对话字段。dialogDone 随快照恢复：commit 之后才读过的对话
     * 属于「未保存」，回档后回到触发点会从头重播；正在播的那句不恢复（curDialog 归 -1）。 */
    W.probes = W.probes || [];
    W.ambushes = W.ambushes || [];
    W.lastProbe = W.lastProbe || null;
    W.dialogDone = W.dialogDone || {};
    W.phase = W.phase || 0;
    W.snakes = W.snakes || null;
    W.leakGame = W.leakGame || null;
    W.snakeGame = W.snakeGame || null;
    for (const lk of (W.leaks || [])) {
      if (!lk.ptr) lk.ptr = { x: lk.x + 0.5 + lk.r + 1.2, y: lk.y + 0.5, a: 0, cool: 0 };
      if (lk.ptr.cool == null) lk.ptr.cool = 0;
    }
    /* 旧快照可能按旧规则把 PR 点亮了：只要还有未解决的内存泄漏就收回 */
    if (W.prReady && leaksLeft(W) > 0) W.prReady = false;
    W.mutatePts = W.mutatePts || [];
    W.curDialog = -1; W.talkLine = 0; W.tutArm = 0;
    syncCell(W.player);
    W.trail = [];
    for (const g of W.ghosts) g.i = 0;
    U.Input.unscramble();
    U.Input.clear();
    return W;
  }

  function atCommitTile(W) {
    for (const c of W.mapCommits) if (c.x === W.player.cx && c.y === W.player.cy) return c;
    return null;
  }
  function doCommit(W) {
    if (!atCommitTile(W)) { toast(W, "这里没有 -o- ，先去找一个", "warn"); return; }
    const last = W.commitLog[W.commitLog.length - 1];
    /* 能不能重复落 commit 不看脚下的点，看状态：和上一个 commit 比有任何不同就直接落。
     * 直接比对 last.snap，不往存档里加新字段——旧档的 commit 照样能比。 */
    if (last && last.snap && commitSig(W) === commitSig(JSON.parse(last.snap))) {
      toast(W, "和上一个 commit 比什么都没变，不用重复提交", "warn");
      return;
    }
    pushCommit(W, "第 " + (W.li + 1) + " 关 · 已修 " + W.kills + " 只 · 剩 " + W.bugs.length + " 只");
    W.runStats.manualCommits++;
    sfx("commit");
    toast(W, "commit 落好：" + W.commitLog[W.commitLog.length - 1].hash, "good");
    flag(W, "commit");
  }
  function pushCommit(W, msg, isInit, tag) {
    const n = W.commitLog.length;
    const entry = { hash: U.shortHash(W.seed, n), msg, tag: tag || (isInit ? "init" : "manual"),
                    turn: W.tick, x: W.player.x, y: W.player.y,
                    cx: W.player.cx, cy: W.player.cy,
                    kills: W.kills, bugs: W.bugs.length, snap: snap(W) };
    W.commitLog.push(entry);
    if (W.commitLog.length > 16) W.commitLog.splice(1, 1);
    if (W.onCommit) W.onCommit(entry);
    return entry;
  }
  function revert(W, n) {
    const c = W.commitLog[n];
    if (!c) return false;
    if (c.stashed) { toast(W, "那个 commit 被 stash 掉了，回不去", "bad"); return false; }
    const keep = { commitLog: W.commitLog.slice(0, n + 1), api: W.api, lampCov: W.lampCov,
                   onCommit: W.onCommit, onDeath: W.onDeath, onWin: W.onWin, onToast: W.onToast };
    restore(W, c.snap);
    W.commitLog = keep.commitLog;
    for (const k in keep) if (k !== "commitLog") W[k] = keep[k];
    W.reverted++; W.entropy++;
    sfx("revert");
    toast(W, "回档到 " + c.hash + "（本关第 " + W.reverted + " 次）", "warn");
    note(W, "git reset --hard " + c.hash);
    mutate(W);
    fire(W, "onRevert");
    flag(W, "revert");
    updateLight(W);
    return true;
  }

  /** 回档不免费：熵攒够两层，屎山就长一层 */
  function mutate(W) {
    if (W.entropy % 2 !== 0) return;
    const pts = W.mutatePts || [];
    let made = null;
    if (pts.length) {
      for (let i = 0; i < 6 && !made; i++) {
        const m = pts[U.rint(W.rng, pts.length)];
        made = spawn(W, m.kind, m.at[0], m.at[1]);
      }
    }
    if (!made) { const spot = randomDarkTile(W); if (spot) made = spawn(W, W.entropy % 4 === 0 ? "chase" : "walk", spot.x, spot.y); }
    if (made) {
      made.dx = made.dx || 1;
      toast(W, "屎山又长了一层：回档的代价是多了一只「" + BUGS.get(made.kind).label + "」", "bad");
      note(W, "熵增 " + W.entropy + " → 长出 " + BUGS.get(made.kind).label);
    }
    if (W.mutateWall && W.entropy > 2 && U.rnd(W.rng) < 0.7) {
      for (let tries = 0; tries < 40; tries++) {
        const x = U.rint(W.rng, W.w), y = U.rint(W.rng, W.h);
        if (x === W.player.cx && y === W.player.cy) continue;
        if (tile(W, x, y) !== ".") continue;
        if (W.lit[idx(W, W.layer, x, y)] > W.tick - 3 * STEP_HZ) continue;   // 别当着玩家的面变
        setTile(W, x, y, "#");
        note(W, "一块地板悄悄变成了墙");
        break;
      }
    }
  }

  /* ================= 内存泄漏 · 指针排雷 ================= */
  /** 泄漏源旁的指针：绕源游走，玩家靠近就逃（比玩家慢，追得上）。碰到返回 true。 */
  function updateLeakPtr(W, lk) {
    const p = W.player, pt = lk.ptr;
    if (!pt) return false;
    pt.a += 0.7 * DT;
    const orb = lk.r + 1.2;
    let tx = lk.x + 0.5 + Math.cos(pt.a) * orb;
    let ty = lk.y + 0.5 + Math.sin(pt.a) * orb;
    const d = U.dist(p.x, p.y, pt.x, pt.y);
    if (d < 2 && d > 0.001) { tx = pt.x + (pt.x - p.x) / d * 1.6; ty = pt.y + (pt.y - p.y) / d * 1.6; }
    tx = U.clamp(tx, 0.5, W.w - 0.5); ty = U.clamp(ty, 0.5, W.h - 0.5);
    const k = Math.min(1, DT * 2.5);
    pt.x += (tx - pt.x) * k; pt.y += (ty - pt.y) * k;
    /* 刚失败被甩出来时，指针照常游走但暂时不与玩家相撞；2 秒后恢复进入 */
    if (pt.cool > 0) pt.cool = Math.max(0, pt.cool - DT);
    return !(pt.cool > 0) && U.dist(p.x, p.y, pt.x, pt.y) < 1.3;
  }
  function enterLeakGame(W, li) {
    W.leakGame = { li, round: 0, phase: "free", t: 0, ptr: { x: 3, y: 3 }, safe: null };
    W.flags.o2 = 0;
    sfx("glitch");
    toast(W, "碰到指针 —— 进入泄漏内部！先自由活动 " + LG.FREE + " 秒，再连续 " + LG.ROUNDS + " 轮停进越来越小的安全区", "tut");
    note(W, "进入内存泄漏内部");
  }
  function pickSafe(W, round) {
    const n = LG.SAFE[round] || 1;
    return { x: U.rint(W.rng, LG.SIZE - n + 1), y: U.rint(W.rng, LG.SIZE - n + 1), w: n, h: n };
  }
  function tickLeakGame(W) {
    const g = W.leakGame, I = U.Input;
    let dx = 0, dy = 0;
    if (I.hit("left")) dx = -1; else if (I.hit("right")) dx = 1;
    if (I.hit("up")) dy = -1; else if (I.hit("down")) dy = 1;
    if (dx || dy) {
      g.ptr.x = U.clamp(g.ptr.x + dx, 0, LG.SIZE - 1);
      g.ptr.y = U.clamp(g.ptr.y + dy, 0, LG.SIZE - 1);
      sfx("ui");
    }
    g.t += DT;
    if (g.phase === "free") {
      if (g.t >= LG.FREE - 1e-9) { g.phase = "safe"; g.t = 0; g.safe = pickSafe(W, 0); sfx("alarm"); }
    } else if (g.phase === "safe" && g.t >= LG.LIMIT[g.round] - 1e-9) {
      const s = g.safe;
      const ok = g.ptr.x >= s.x && g.ptr.x < s.x + s.w && g.ptr.y >= s.y && g.ptr.y < s.y + s.h;
      if (ok) {
        g.round++;
        if (g.round >= LG.ROUNDS) { resolveLeak(W); return; }
        /* 轮间不再给自由活动：立刻刷新下一处更小、限时更短的安全区 */
        g.t = 0; g.safe = pickSafe(W, g.round);
        sfx("uiOk");
        toast(W, "第 " + g.round + "/" + LG.ROUNDS + " 轮完成 —— 下一处 " + g.safe.w + "×" + g.safe.h + "、" + LG.LIMIT[g.round] + " 秒！", "good");
      } else { failLeakGame(W); return; }
    }
  }
  function failLeakGame(W) {
    const g = W.leakGame, lk = g ? W.leaks[g.li] : null;
    W.runStats.leakFails++;
    if (lk && lk.ptr) lk.ptr.cool = PTR_GRACE;        // 给玩家 2 秒离开，别马上又被指针吸进去
    W.leakGame = null; W.flags.o2 = 0;
    const p = W.player;
    p.inv = Math.max(p.inv, 1.2);                      // 出来别被贴脸秒
    const spot = randomTileNear(W, p.cx, p.cy, 6, 2.5) || randomDarkTile(W);
    const kinds = ["walk", "chase", "jumper", "timer", "heisen"];
    const kind = kinds[U.rint(W.rng, kinds.length)];
    if (spot) spawn(W, kind, spot.x, spot.y);
    sfx("fail");
    toast(W, "没停进安全区 —— 被甩出泄漏，OOM 重置，附近爬出一只「" + BUGS.get(kind).label + "」", "bad");
    note(W, "排雷失败，召出 " + kind);
  }
  function resolveLeak(W) {
    const g = W.leakGame, lk = W.leaks[g.li];
    W.leakGame = null; W.flags.o2 = 0;
    if (lk) { lk.on = false; setTile(W, lk.x, lk.y, "."); }
    sfx("unlock");
    toast(W, "连续 " + LG.ROUNDS + " 轮达标 —— 内存泄漏已解除！", "good");
    note(W, "解除内存泄漏");
    checkPr(W);       // 甲虫早已清零的话，解掉最后一处泄漏才轮到 PR 亮起
  }

  /* ================= 第 6 关 · 蟒蛇导入模块 ================= */
  /** 建 W 时给第 6 关相位 2 的变体装上蛇。body[0] 是头；初始身体朝 dir 的反方向排。 */
  function initSnakeGame(W, cfg) {
    cfg = cfg || {};
    const dir = SNAKE_DIRS[cfg.dir] ? cfg.dir : "right";
    const dv = SNAKE_DIRS[dir];
    let hx = -1, hy = -1;
    const modules = [];
    for (let y = 0; y < W.h; y++) for (let x = 0; x < W.w; x++) {
      const ch = tile(W, x, y);
      if (ch === "@") { hx = x; hy = y; }
      else if (ch === "o") modules.push({ x, y });
    }
    if (hx < 0) return null;
    const body = [];
    const len = Math.max(2, cfg.length || 3);
    for (let i = 0; i < len; i++) body.push({ x: hx - dv.x * i, y: hy - dv.y * i });
    const stepEvery = Math.max(2, cfg.stepEvery || 9);
    const bugEvery = Math.max(2, cfg.bugEvery || 30);
    const startT = Math.max(1, cfg.startT == null ? 24 : cfg.startT);
    return { body, dir, turns: [], grow: 0, growPer: Math.max(1, cfg.grow || 2),
             modules, imported: 0,
             stepEvery, stepT: startT,
             introT: Math.max(0, SNAKE_OPEN_WAIT_T - startT),
             bugEvery, bugT: bugEvery,
             bullets: [], bulletT: 0, shotCd: 0, t: 0 };
  }
  function snakeQueueTurn(g, name) {
    if (!SNAKE_DIRS[name]) return;
    const last = g.turns.length ? g.turns[g.turns.length - 1] : g.dir;
    if (name === last || name === SNAKE_REVERSE[last]) return;
    if (g.turns.length < 2) g.turns.push(name);
  }
  function snakeBodyIndex(g, x, y) {
    for (let i = 0; i < g.body.length; i++)
      if (g.body[i].x === x && g.body[i].y === y) return i;
    return -1;
  }
  /* 蛇模式失败演出：闪红光 0.6s 消失 → 停 1s → 镜头用 1s 缓动到回档位置，再 restore。 */
  const SNAKE_FAIL_FLASH_T = Math.round(0.6 * STEP_HZ);
  const SNAKE_FAIL_WAIT_T = STEP_HZ;
  const SNAKE_FAIL_PAN_T = STEP_HZ;
  const SNAKE_RESUME_WAIT_T = STEP_HZ;  // 镜头到位、蛇出现的同一刻再停 1s 才恢复移动

  /** 撞了就是「失败」：不弹死亡界面、不记死亡次数；先闪红光，动画走完再 restore 最近一次自动存档。 */
  function snakeFail(W, why) {
    W.runStats.snakeFails++;
    const g = W.snakeGame;
    if (g && g.fail) return;             // 演出中冻结，不再重复触发
    let c = null;
    for (let i = W.commitLog.length - 1; i >= 0; i--) {
      if (!W.commitLog[i].stashed) { c = W.commitLog[i]; break; }
    }
    if (c && c.snap) {
      sfx("fail");
      if (g) {
        let target = null;
        try {
          const o = JSON.parse(c.snap), b = o.snakeGame && o.snakeGame.body;
          if (b && b[0]) target = { x: b[0].x, y: b[0].y };
        } catch (e) {}
        g.fail = { why: why, snap: c.snap, hash: c.hash, t: 0,
                   flashT: SNAKE_FAIL_FLASH_T, waitT: SNAKE_FAIL_WAIT_T, panT: SNAKE_FAIL_PAN_T,
                   target: target || { x: g.body[0].x, y: g.body[0].y } };
        return;
      }
      restore(W, c.snap);
      toast(W, "导入失败：" + why + " —— 回到上一个自动存档（" + c.hash + "）", "bad");
      note(W, "蟒蛇导入失败：" + why);
    } else die(W, why);
  }
  function snakeImportModule(W, g, x, y) {
    setTile(W, x, y, ".");
    g.imported++;
    const total = g.modules.length;
    if (g.imported >= total) W.prReady = true;
    note(W, "导入模块 " + g.imported + "/" + total + "（身体 +" + g.growPer + " 格）");
    /* 先改完模块 / 长度 / prReady，再快照 —— 读档回来正好是「刚导入完」这一刻。 */
    pushCommit(W, "导入模块 " + g.imported + "/" + total + " · 自动存档", false, "auto");
    sfx("uiOk");
    toast(W, "导入模块 " + g.imported + "/" + total + " —— 身体 +" + g.growPer + " 格，已自动存档", "good");
    if (g.imported >= total) {
      sfx("unlock");
      toast(W, "全部模块已导入 —— PR 出口已亮，去踩 P 通关！", "good");
    }
    return true;
  }
  function snakeAdvance(W, g) {
    if (g.turns.length) g.dir = g.turns.shift();
    const d = SNAKE_DIRS[g.dir], h = g.body[0];
    const nx = h.x + d.x, ny = h.y + d.y;
    if (!inb(W, nx, ny)) { snakeFail(W, "撞出地图边界"); return false; }
    const ch = tile(W, nx, ny);
    if (ch === "#") { snakeFail(W, "撞上不可破坏障碍物"); return false; }
    if (ch === "t") { snakeFail(W, "撞上可破坏障碍物（先按 H/J/K 开火打掉）"); return false; }
    if (ch === "P") {
      if (!W.prReady) {
        snakeFail(W, "PR 门还没解锁 —— 还有 " + (g.modules.length - g.imported) + " 个模块没导入");
        return false;
      }
      win(W);
      return false;
    }
    const hitBug = bugAt(W, nx, ny);
    if (hitBug) { snakeFail(W, "蛇头撞上了「" + BUGS.get(hitBug.kind).label + "」"); return false; }
    const eating = ch === "o";
    if (eating) g.grow += g.growPer;
    const stays = g.grow > 0;
    const n = g.body.length;
    const end = stays ? n : n - 1;             // 不增长时尾巴这一格会腾出来
    for (let i = 0; i < end; i++) {
      if (g.body[i].x === nx && g.body[i].y === ny) { snakeFail(W, "咬到了自己的身体"); return false; }
    }
    g.body.unshift({ x: nx, y: ny });
    if (stays) g.grow--; else g.body.pop();
    const p = W.player;
    p.x = nx + 0.5; p.y = ny + 1 - P_S; p.cx = nx; p.cy = ny; p.vx = 0; p.vy = 0;
    if (eating) return snakeImportModule(W, g, nx, ny);
    return true;
  }
  function snakeShoot(W, g) {
    /* 刚排队、还没走出来的那一步转向，也算「蛇头前方」—— 不然按了下再按 H 会朝背后打。 */
    const d = SNAKE_DIRS[g.turns.length ? g.turns[0] : g.dir], h = g.body[0];
    g.bullets.push({ x: h.x, y: h.y, dx: d.x, dy: d.y });
    g.shotCd = SNAKE_SHOT_CD;
    sfx("cast");
  }
  function snakeMoveBullets(W, g) {
    for (let i = g.bullets.length - 1; i >= 0; i--) {
      const b = g.bullets[i];
      b.x += b.dx; b.y += b.dy;
      if (!inb(W, b.x, b.y)) { g.bullets.splice(i, 1); continue; }
      const bug = bugAt(W, b.x, b.y);
      if (bug) {
        removeBug(W, bug); W.kills++;
        sfx("fix"); note(W, "子弹修掉一只「" + BUGS.get(bug.kind).label + "」");
        g.bullets.splice(i, 1); continue;
      }
      const ch = tile(W, b.x, b.y);
      if (ch === "t") {
        setTile(W, b.x, b.y, ".");
        sfx("boom"); note(W, "子弹打掉一块可破坏障碍物");
        g.bullets.splice(i, 1); continue;
      }
      if (ch === "#" || ch === "o" || ch === "P") { g.bullets.splice(i, 1); continue; }
    }
  }
  /** 甲虫朝蛇头贪心走一格：踩到蛇头失败；踩到蛇身（不是头）就被修复。 */
  function snakeMoveBugs(W, g) {
    for (const b of W.bugs.slice()) {
      if (W.bugs.indexOf(b) < 0) continue;
      let bi = snakeBodyIndex(g, b.x, b.y);
      if (bi === 0) { snakeFail(W, "甲虫撞上了蛇头"); return false; }
      if (bi > 0) { removeBug(W, b); W.kills++; sfx("fix"); note(W, "甲虫撞上蛇身，被修复了"); continue; }
      const h = g.body[0];
      let pick = null, pd = 1e9;
      for (const nm of SNAKE_ORDER) {
        const d = SNAKE_DIRS[nm], nx = b.x + d.x, ny = b.y + d.y;
        if (!inb(W, nx, ny)) continue;
        const ch = tile(W, nx, ny);
        if (ch === "#" || ch === "t" || ch === "o" || ch === "P") continue;
        if (bugAt(W, nx, ny)) continue;
        const dd = Math.abs(nx - h.x) + Math.abs(ny - h.y);
        if (dd < pd) { pd = dd; pick = { x: nx, y: ny }; }
      }
      if (!pick) continue;
      bi = snakeBodyIndex(g, pick.x, pick.y);
      if (bi === 0) { snakeFail(W, "甲虫撞上了蛇头"); return false; }
      if (bi > 0) { removeBug(W, b); W.kills++; sfx("fix"); note(W, "甲虫撞上蛇身，被修复了"); continue; }
      b.x = pick.x; b.y = pick.y; b.sx = pick.x; b.sy = pick.y; b.hx = pick.x; b.hy = pick.y;
    }
    return true;
  }
  function tickSnakeGame(W) {
    const g = W.snakeGame, I = U.Input;
    if (!g) return;
    if (g.introT > 0) { g.introT--; return; }
    if (g.fail) {
      const f = g.fail;
      f.t++;
      if (f.t >= f.flashT + f.waitT + f.panT) {
        restore(W, f.snap);
        /* 到位这一 tick 蛇就出现；把暂停补到「到位满 1s」再恢复移动。原 stepT 照旧走，
           所以相对虫子的节奏和回档点一致，不会因为这段等待被改写。 */
        const g2 = W.snakeGame;
        if (g2) g2.introT = Math.max(0, SNAKE_RESUME_WAIT_T - (g2.stepT || 0));
        toast(W, "导入失败：" + f.why + " —— 回到上一个自动存档（" + f.hash + "）", "bad");
        note(W, "蟒蛇导入失败：" + f.why);
      }
      return;
    }
    g.t++;
    for (const nm of SNAKE_ORDER) if (I.hit(nm)) snakeQueueTurn(g, nm);
    if (g.shotCd > 0) g.shotCd--;
    if (!W.flags.depsDone && g.shotCd <= 0 &&
        (I.hit("fix") || I.hit("log") || I.hit("test"))) snakeShoot(W, g);
    g.bulletT++;
    if (g.bulletT >= SNAKE_BULLET_T) { g.bulletT = 0; snakeMoveBullets(W, g); }
    if (g.stepT > 0) g.stepT--;
    if (g.stepT <= 0) {
      g.stepT = g.stepEvery;
      if (!snakeAdvance(W, g)) return;
    }
    g.bugT--;
    if (g.bugT <= 0) {
      g.bugT = g.bugEvery;
      if (!snakeMoveBugs(W, g)) return;
    }
  }

  /* ================= 死亡 ================= */
  const DEATHS = [
    "Uncaught TypeError: player is not a function",
    "Segmentation fault (core dumped)",
    "Killed: 内存不够，先把你换了",
    "npm ERR! code ELIFECYCLE",
    "500 Internal Server Error（你不在错误处理路径上）",
    "FATAL: 这里原来有注释，但没人写得清楚",
    "panic: interface conversion: interface {} is nil, is 你"
  ];
  function die(W, why) {
    const p = W.player;
    if (p.dead || W.won) return;
    W.runStats.deaths++;
    p.dead = true; p.cast = null;
    W.dead_why = why || "撞上甲虫";
    W.dead_text = DEATHS[U.rint(W.rng, DEATHS.length)];
    sfx("death");
    flag(W, "dead");
    if (W.onDeath) W.onDeath(W.dead_why);
  }

  /* ================= 事件系统 ================= */
  function fire(W, type) {
    for (let i = 0; i < W.events.length; i++) {
      const e = W.events[i];
      if (e.when && e.when !== type) continue;
      /* persist 的事件即使回档也算放过：教学里那口必死的伏笔不该被重新武装 */
      if (e.persist ? W.tutFlags["fs" + i] : (W.fired[i] && !e.every)) continue;
      let hit = false;
      if (type === "tick" && e.at != null && W.tick >= Math.round(e.at * STEP_HZ)) hit = true;
      if (type === "onEnter" && e.onEnter && inRange(e.onEnter, W.player)) hit = true;
      if (type === "onKillKind" && e.onKillKind && W.flags["kind_" + e.onKillKind]) hit = true;
      if (type === "onRevert" && e.onRevert != null && W.reverted >= e.onRevert) hit = true;
      if (type === "onCommit" && e.onCommit != null && W.commitLog.length > e.onCommit) hit = true;
      if (type === "onBug" && e.onBug != null && W.bugs.length <= e.onBug) hit = true;
      if (type === "onPr" && e.onPr && W.prReady) hit = true;
      if (!hit) continue;
      if (e.every) {
        const period = Math.round(e.every * STEP_HZ);
        const base = Math.round((e.at || 0) * STEP_HZ);
        if (W.tick < base || (W.tick - base) % period !== 0) continue;
      } else if (e.persist) W.tutFlags["fs" + i] = 1;
      else W.fired[i] = true;
      runActs(W, e);
    }
  }
  function inRange(a, p) { const r = a[2] || 0; return Math.abs(p.cx - a[0]) <= r && Math.abs(p.cy - a[1]) <= r; }
  function runActs(W, e) {
    const list = e.acts || [e];               // 不带 acts 时，事件本身就是那条动作的参数
    for (const a of list) act1(W, a.act, a);
    if (e.msg) toast(W, e.msg, e.tone || "bad");
  }

  function act1(W, kind, a) {
    a = a || {};
    switch (kind) {
      case "msg": note(W, a.text || "……"); toast(W, a.text || "……", a.tone || "warn"); break;
      case "spawn": {
        let n = 0;
        for (let i = 0; i < (a.n || 1); i++) {
          const spot = a.at ? { x: a.at[0], y: a.at[1] } : randomDarkTile(W);
          if (!spot) continue;
          const b = spawn(W, a.kind || "walk", spot.x, spot.y);
          if (b) { if (a.dir === "v") { b.dx = 0; b.dy = 1; } n++; }
        }
        if (n) { sfx("spawn"); toast(W, a.text || "有东西爬出来了（+" + n + "）", "bad"); checkPr(W); }
        break;
      }
      case "scramble":
        U.Input.scramble(a.kind || "swap"); W.flags.scrambled = (a.turns || 8) * STEP_HZ;
        sfx("glitch"); toast(W, a.text || "键盘被 AI 改了 —— 方向键和 WASD 一起转了，看清了再走", "bad"); break;
      case "unscramble": U.Input.unscramble(); W.flags.scrambled = 0; break;
      case "fakePr": W.fakePrs.push({ x: a.at[0], y: a.at[1] }); setTile(W, a.at[0], a.at[1], "!"); toast(W, "远处亮起一个 PR 门（顺路得有点可疑）", "warn"); break;
      case "snakes": startSnakes(W, a); break;
      default: break;
    }
  }

  /** 把玩家从墙里挤出来：出生 / 异常落位时兜底 */
  function resolvePlayer(W) {
    const p = W.player;
    syncCell(p);
    const blocked = (x, y) => solidAt(W, x, y) || isPitAt(W, x, y) || !inb(W, x, y);
    if (!blocked(p.cx, p.cy)) { p.grounded = false; p.vy = 0; return true; }
    for (let r = 1; r < 8; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      if (blocked(p.cx + dx, p.cy + dy)) continue;
      p.x = p.cx + dx + 0.5; p.y = p.cy + dy + 1 - P_S;
      p.vx = 0; p.vy = 0; p.grounded = false;
      syncCell(p);
      return true;
    }
    die(W, "重构坐标系时你被挤进了实心代码里 —— 冲突未解决");
    return false;
  }

  /* ================= 玩家移动 =================
   * 连续物理：位置是格坐标里的浮点，碰撞是 AABB 对格子。
   * 俯视没有重力；横版按 W.gravity 积分，跳跃用固定 2 格高的初速。 */
  function approach(v, target, step) {
    if (v < target) return Math.min(target, v + step);
    if (v > target) return Math.max(target, v - step);
    return v;
  }

  function beltVec(W) {
    const p = W.player;
    for (const s of W.belts) if (s.x === p.cx && s.y === p.cy) return BELT_VEC[s.dir] || BELT_VEC.e;
    return null;
  }

  /** 水平移动 + AABB 碰撞 */
  function moveX(W, dx) {
    const p = W.player;
    if (!dx) return;
    p.x += dx;
    const y0 = cellY0(W, p), y1 = cellY1(W, p);
    if (dx > 0) {
      const tx = Math.floor(p.x + PW / 2 - EPS);
      for (let ty = y0; ty <= y1; ty++) {
        if (!solidAt(W, tx, ty)) continue;
        p.x = Math.min(p.x, tx - PW / 2 - EPS);
      }
    } else {
      const tx = Math.floor(p.x - PW / 2 + EPS);
      for (let ty = y0; ty <= y1; ty++) {
        if (!solidAt(W, tx, ty)) continue;
        p.x = Math.max(p.x, tx + 1 + PW / 2 + EPS);
      }
    }
    syncCell(p);
  }

  /** 垂直移动 + AABB 碰撞（单向平台不在这里挡，交给 groundCheck） */
  function moveY(W, dy) {
    const p = W.player;
    if (!dy) return;
    p.y += dy;
    const down = W.gravity > 0 ? 1 : -1;
    const bh = down > 0 ? P_S : P_H;      // 底侧半高：支撑沿（跟着重力翻）
    const th = down > 0 ? P_H : P_S;      // 顶侧半高
    const x0 = cellX0(p), x1 = cellX1(p);
    if (dy > 0) {
      const ty = Math.floor(p.y + bh - EPS);
      for (let tx = x0; tx <= x1; tx++) {
        if (!solidAt(W, tx, ty)) continue;
        p.y = Math.min(p.y, ty - bh - EPS);
        p.vy = Math.min(0, p.vy);
      }
    } else {
      const ty = Math.floor(p.y - th + EPS);
      for (let tx = x0; tx <= x1; tx++) {
        if (!solidAt(W, tx, ty)) continue;
        p.y = Math.max(p.y, ty + 1 + th + EPS);
        p.vy = Math.max(0, p.vy);
      }
    }
    syncCell(p);
  }

  /** 脚下的支撑：实体格和单向平台（只从脚那一侧踩得住） */
  function groundCheck(W) {
    const p = W.player;
    const down = W.gravity > 0 ? 1 : -1;
    p.grounded = false;
    if (p.dropT > 0) return;
    const tx = p.cx;
    const foot = p.y + down * P_S;                    // 支撑沿才是「脚」，决定站姿（渲染不动的前提）
    const ty = down > 0 ? Math.floor(foot + 0.02) : Math.floor(foot - 0.02);
    if (!inb(W, tx, ty)) return;
    const ch = tile(W, tx, ty);
    if (solidAt(W, tx, ty)) {
      p.y = down > 0 ? ty - P_S : ty + 1 + P_S;
      p.vy = 0; p.grounded = true; return;
    }
    if (ch === "+") {
      if (down > 0 && p.vy >= 0) { p.y = ty - P_S; p.vy = 0; p.grounded = true; }
      else if (down < 0 && p.vy <= 0) { p.y = ty + 1 + P_S; p.vy = 0; p.grounded = true; }
    }
  }

  function stepPlayer(W) {
    const p = W.player;
    if (p.dead || W.won) return;
    const I = U.Input;
    const top = W.mode === "top";
    const down = W.gravity > 0 ? 1 : -1;

    /* 施法不再锁脚：边走边修（finishCast 按连续距离判成败），跳 / 下穿 / 快落也一样放行。
     * 速度来自 moveVec：键盘是八向满速，摇杆是万向 + 油门（模长越小走得越慢）。
     * 对话框开着时整局禁操作：移动向量归零（动作键在 game.js 一并挡掉），读完才恢复。
     * 双蛇相扣演出也把脚定住：看完这 6 秒再走，演完不需要重新按键（moveVec 仍读着按住的方向）。 */
    const mv = (talkNow(W) || W.snakes) ? { x: 0, y: 0 } : I.moveVec();
    const ix = mv.x, iy = top ? mv.y : 0;
    const ax = Math.abs(ix), ay = Math.abs(iy);
    if (ax > 0.2) p.dir = ix > 0 ? 1 : -1;
    /* 朝向取主导轴（阈值防抖）：console.log 探针顺着它照，斜走时不会来回摆 */
    if (ax >= ay) { if (ax > 0.2) { p.lastDx = ix > 0 ? 1 : -1; p.lastDy = 0; } }
    else if (ay > 0.2) { p.lastDx = 0; p.lastDy = iy > 0 ? 1 : -1; }

    let tvx = ix * (top ? RUN_TOP : RUN_SIDE);
    let tvy = top ? iy * RUN_TOP : 0;
    const bv = beltVec(W);
    if (bv) { tvx += bv[0] * 3; if (top) tvy += bv[1] * 3; }

    if (top) {
      p.vx = approach(p.vx, tvx, ACC_TOP * DT);
      p.vy = approach(p.vy, tvy, ACC_TOP * DT);
      moveX(W, p.vx * DT);
      moveY(W, p.vy * DT);
      p.grounded = false;
      return;
    }

    /* 横版 */
    p.vx = approach(p.vx, tvx, (p.grounded ? ACC_SIDE : AIR_ACC) * DT);
    moveX(W, p.vx * DT);

    if (I.hit("up")) p.jumpBuf = JUMP_BUF;
    p.jumpBuf = Math.max(0, p.jumpBuf - DT);
    p.coyote = p.grounded ? COYOTE : Math.max(0, p.coyote - DT);
    if (p.jumpBuf > 0 && p.coyote > 0) {
      p.vy = -down * JUMP_V0;
      if (ix) p.vx = ix * RUN_SIDE;          // 起跳直接带走方向速度，2 格坑才有稳定余量
      p.grounded = false; p.coyote = 0; p.jumpBuf = 0;
      sfx("jump");
    }

    /* 按住 ↓：在单向平台上往下穿，空中则加速下落 */
    if (I.down("down")) {
      const fx = p.cx, fy = down > 0 ? Math.floor(p.y + P_S + 0.03) : Math.floor(p.y - P_S - 0.03);
      if (p.grounded && inb(W, fx, fy) && onewayAt(W, fx, fy)) {
        /* 要一口气穿过整格，不然 dropT 结束后会被同一块单杠吸回去 */
        p.dropT = 0.25; p.grounded = false; p.vy = down * 5;
      }
    }
    if (p.dropT > 0) p.dropT -= DT;

    p.vy += GRAV * down * DT;
    if (!p.grounded && I.down("down") && p.vy * down < 6) p.vy += GRAV * 0.9 * down * DT;
    if (down > 0) p.vy = Math.min(p.vy, MAX_FALL);
    else p.vy = Math.max(p.vy, -MAX_FALL);
    const wasG = p.grounded, fallVy = p.vy;
    moveY(W, p.vy * DT);
    groundCheck(W);
    if (!wasG && p.grounded && Math.abs(fallVy) > 2) sfx("land");
  }

  function jump(W) {
    const p = W.player;
    if (p.dead || W.won) return false;
    const down = W.gravity > 0 ? 1 : -1;
    if (W.mode === "top") { p.vy = -RUN_TOP; return true; }
    if (!p.grounded && p.coyote <= 0) return false;
    p.vy = -down * JUMP_V0;
    p.grounded = false; p.coyote = 0;
    sfx("jump");
    return true;
  }

  function onEnter(W) {
    flag(W, "move");
    enterTile(W);
    fire(W, "onEnter");
  }

  /** 进格效果：只在中心格变化或刚落地时调用（坑和尖刺由 hazardCheck 每 tick 判） */
  function enterTile(W) {
    const p = W.player, x = p.cx, y = p.cy;
    if (!inb(W, x, y)) return;
    const ch = tile(W, x, y), d = dyn(W, x, y);
    if (ch === "t" && d.todoT == null) { d.todoT = Math.round(2.5 * STEP_HZ); sfx("tick"); note(W, "踩上 TODO：2.5 秒后塌"); }
    if (ch === "s" && d.crumbleT == null) { d.crumbleT = Math.round(0.5 * STEP_HZ); sfx("tick"); }
    if (ch === "d") checkDep(W);
    if (ch === "!" ) { die(W, "404：那个 PR 门是画上去的"); return; }
    if (ch === "P") {
      /* 通关只看 PR 门是否激活（活甲虫清零、且没有未解决的内存泄漏；虫卵不拦），教学没走完也不拦 */
      if (W.prReady) {
        /* 第 4 关：PR 不是终点，是传送门 —— 依赖踩对进双蛇相扣奖励关，踩错进黑暗迷宫 */
        if (!W.phase && LEVELS[W.li].phase2) { enterPhase2(W); return; }
        win(W); return;
      }
      if (W.pDeadly) { die(W, "PR 没解锁就提交 —— CI 当场把你挂了"); return; }
      const leaking = leaksLeft(W);
      const active = blockingBugs(W);
      if (active === 0 && leaking > 0) toast(W, "PR 门还没解锁：还有 " + leaking + " 处内存泄漏没解决", "warn");
      else toast(W, "PR 门还没解锁：还剩 " + active + " 只甲虫" + (leaking ? "、" + leaking + " 处内存泄漏" : ""), "warn");
    }
    if (ch === "j") {
      const down = W.gravity > 0 ? 1 : -1;
      p.vy = -down * Math.sqrt(2 * GRAV * (W.jump + 2.2));   // 跳板比普通跳高 2 格多，够穿过单杠落上去
      p.grounded = false; p.coyote = 0; p.jumpBuf = 0;
      sfx("jump");
    }
    if (atCommitTile(W)) { flag(W, "nearCommit"); if (!W.tutFlags.sawCommit) { W.tutFlags.sawCommit = 1; note(W, "这里有个 -o- ：按 空格 落一个 commit"); } }
  }

  /** 坑 / 尖刺 / 假地板：俯视看中心格；横版坑只是「没有碰撞」——
   *  掉下去由正常物理落在下方实地（下层 / 底界），只有真的掉出地图才死；
   *  玻璃渣 / 假地板是「地面陷阱」：站在地面上（grounded）且身体格是它才死，跳过去安全。 */
  function hazardCheck(W) {
    const p = W.player;
    if (W.mode === "top") {
      const ch = tile(W, p.cx, p.cy);
      if (!isPitAt(W, p.cx, p.cy)) return false;
      die(W, ch === "&" ? "那是块假地板，下面是空的" : ch === "x" ? "踩在一地 undefined 上" : "掉进深坑（一个没人测过的接口）");
      return true;
    }
    /* 掉出地图才死（洞穿底界 / 重力翻转到顶界外） */
    if (p.y > W.h + 0.5 || p.y < -0.5) { die(W, "掉出屎山 —— 下面没有代码了"); return true; }
    const body = tile(W, p.cx, p.cy);
    if (p.grounded && (body === "x" || body === "&")) {
      die(W, body === "&" ? "那是块假地板，下面是空的" : "踩在一地 undefined 上");
      return true;
    }
    return false;
  }

  function checkDep(W) {
    const p = W.player, x = p.cx, y = p.cy;
    const mine = W.deps.findIndex(s => s.x === x && s.y === y);
    if (mine < 0) return;
    const d = dyn(W, x, y);
    if (d.depHit) return;
    d.depHit = 1;
    const want = W.depOrder[W.depNext];
    if (mine === want) {
      W.depNext++;
      W.runStats.depsSolved++;
      sfx("uiOk");
      toast(W, "依赖 " + W.depNext + "/" + W.depOrder.length + " 通了", "good");
      if (W.depNext >= W.depOrder.length) { W.flags.depsDone = true; sfx("unlock"); toast(W, "依赖链全打通了 —— 前面那段路现在能走了", "good"); }
    } else {
      sfx("alarm");
      toast(W, "依赖踩错了（应该先踩第 " + (want + 1) + " 块）—— 屎山震怒", "bad");
      if (LEVELS[W.li].depPunish !== false) for (let i = 0; i < 2; i++) { const s = randomDarkTile(W); if (s) spawn(W, "chase", s.x, s.y); }
    }
  }

  /* ================= 每 tick 推进 ================= */
  function tick(W) {
    if (W.won) return;
    if (W.player.dead) return;
    /* 在泄漏内部排雷时外圈整体冻结，只推进小游戏 */
    if (W.leakGame) { tickLeakGame(W); return; }
    /* 第 6 关相位 2：整局交给蟒蛇，外圈同样冻结 */
    if (W.snakeGame) { tickSnakeGame(W); return; }
    const p = W.player;
    syncCell(p);
    const ocx = p.cx, ocy = p.cy, wasGrounded = p.grounded;

    if (p.logCd > 0) p.logCd -= DT;
    if (p.inv > 0) p.inv -= DT;
    if (p.stun > 0) p.stun -= DT;
    if (W.flags.scrambled > 0) { W.flags.scrambled--; if (W.flags.scrambled <= 0) U.Input.unscramble(); }
    for (let i = W.flashes.length - 1; i >= 0; i--) { if (--W.flashes[i].ticks <= 0) W.flashes.splice(i, 1); }
    for (let i = 0; i < W.reveal.length; i++) if (W.reveal[i] > 0) W.reveal[i]--;

    if (p.cast) { p.cast.turns -= DT; if (p.cast.turns <= 0) finishCast(W); if (p.dead) return; }

    /* 玩家 */
    stepPlayer(W);
    syncCell(p);
    if (p.cx !== ocx || p.cy !== ocy) onEnter(W);
    else if (p.grounded && !wasGrounded) enterTile(W);
    if (p.dead) return;
    if (hazardCheck(W)) return;
    collide(W);
    if (p.dead) return;

    /* console.log 探针：先飞、先照明、先晃停，再让虫群按 stun 跳过这一 tick */
    updateProbes(W);
    updateSnakes(W);

    /* 虫群 */
    for (const b of W.bugs.slice()) {
      if (b.stun > 0) { b.stun--; continue; }
      if (b.frozen > 0) { b.frozen--; continue; }
      /* good 相位是「陈列室」：甲虫从头到尾都当展品定在原地（也保证双蛇的进食轨迹贴得住）；
         其它相位照旧。演出开始后也是同一句 continue。 */
      if (W.snakes || W.phaseKind === "good") continue;
      const k = BUGS.get(b.kind);
      try { k.ai ? k.ai.call(k, W.api, b) : null; } catch (e) { /* 单只虫抽风不该弄停世界 */ }
    }
    /* 甲虫的连续位置：每 tick 向格心匀速滑一段（渲染身体、致死判定、B 键红框共用它）。
     * 眩晕 / 冻结当场停住 —— 丢 console 定住虫，它滑到哪儿就停在哪儿（飞行中的跳虫也一样定在半路）；
     * rebase 在发生处直接 snap。
     * 跳虫大跳例外：格子瞬移到位，身体沿原处→落点匀速直线飞，固定 JUMP_FLY_T tick（0.1 秒）到位。
     * 飞行只是动画（isLethal 豁免，半路不撞人），落定才恢复致死。
     * fly 是剩余 tick 数：每 tick 走「剩余距离 / 剩余 tick」，速度恒定、准时收尾。
     * 横版竖直与玩家同套连续物理：重力积分 + 脚下支撑判定，崖边无支撑就下落，
     * 掉出边界摔死；水平仍是连续滑行。眩晕 / 冻结定在半路。
     * 步进节奏有 ±20% 抖动，滑行速度取标称值，前后差半格以内，肉眼无感。 */
    for (const b of W.bugs.slice()) {
      if (b.sx == null) { b.sx = b.x; b.sy = b.y; continue; }   // 旧档 / 回档过来的虫先落位
      if (b.stun > 0 || b.frozen > 0) continue;
      if (b.fly) {
        const dx = b.x - b.sx, dy = b.y - b.sy, dist = Math.hypot(dx, dy);
        if (b.fly <= 1 || dist === 0) { b.sx = b.x; b.sy = b.y; b.fly = 0; }   // 到位：snap 齐格心，结束飞行
        else {
          const step = dist / b.fly;
          b.sx += dx / dist * step; b.sy += dy / dist * step;
          b.fly--;
        }
        continue;
      }
      if (W.mode === "side") {
        const down = W.gravity > 0 ? 1 : -1;
        const exempt = b.kind === "egg" || b.kind === "heisen";
        if (!exempt) {
          /* 竖直与玩家同套：重力积分 + 支撑沿判定。身体中心 = sy+0.5，支撑沿 = 中心±半高，
             踩稳时身体贴住支撑面（不陷进地里）。崖边无支撑连续下落，出地图摔死。 */
          const half = BUG_HIT / 2;
          const fy = Math.floor(b.sy + 0.5 + down * half);
          if (bugSupport(W, b.x, fy) && (b.vy || 0) * down >= 0) {
            b.sy = down > 0 ? fy - 0.5 - half : fy + 0.5 + half;   // 身体贴住支撑面
            b.vy = 0;
          } else {
            b.vy = (b.vy || 0) + GRAV * down * DT;
            if (down > 0) b.vy = Math.min(b.vy, MAX_FALL); else b.vy = Math.max(b.vy, -MAX_FALL);
            b.sy += b.vy * DT;
          }
          b.y = Math.floor(b.sy);
          if (b.sy > W.h + 0.5 || b.sy < -0.5) {       // 掉出边界死亡（与玩家同）
            note(W, "「" + BUGS.get(b.kind).label + "」掉出屎山摔没了");
            removeBug(W, b); sfx("fall"); checkPr(W);
            continue;
          }
          /* 水平连续滑行（线性不瞬移）：下落时提速，尽快离开崖壁，别擦进墙里 */
          const glide = 1 / Math.max(1, (BUGS.get(b.kind).speed || 0) * S);
          const hs = b.vy !== 0 ? Math.max(glide, 0.2) : glide;
          if (b.sx < b.x) b.sx = Math.min(b.x, b.sx + hs);
          else if (b.sx > b.x) b.sx = Math.max(b.x, b.sx - hs);
          continue;
        }
      }
      const glide = 1 / Math.max(1, (BUGS.get(b.kind).speed || 0) * S);
      if (b.sx < b.x) b.sx = Math.min(b.x, b.sx + glide);
      else if (b.sx > b.x) b.sx = Math.max(b.x, b.sx - glide);
      if (b.sy < b.y) b.sy = Math.min(b.y, b.sy + glide);
      else if (b.sy > b.y) b.sy = Math.max(b.y, b.sy - glide);
    }
    triggerAmbush(W);

    /* 移动代码块：默认隐形，console.log 扫到才显形（render.drawMovers 按 reveal 画）。
     * 不提前警告；真压死了往日志记一条，说明是哪块压的。 */
    for (const m of W.movers) {
      let nx = m.x, ny = m.y;
      if (m.axis === "x") nx += m.dir * m.step; else ny += m.dir * m.step;
      const bounce = Math.abs((m.axis === "x" ? nx : ny) - (m.axis === "x" ? m.ox : m.oy)) >= m.span;
      if (m.cd-- > 0) continue;
      m.cd = m.rate;
      if (bounce) { m.dir = -m.dir; continue; }
      if (boxHitsCell(W, p, m.x, m.y) || boxHitsCell(W, p, nx, ny)) {
        note(W, "移动代码块（" + m.x + "," + m.y + " → " + nx + "," + ny + "）把你压成了二维数组");
        die(W, "被移动的代码块压成了二维数组");
        return;
      }
      m.x = nx; m.y = ny;
    }

    /* CI 红光带：亮着扫平一切，熄灯的几 tick 是缝。loop 的带子越界后从另一侧折返，永远在场。 */
    for (const bd of W.bands) {
      if (!bd.on) continue;
      const was = bd.lit;
      const axisLen = bd.axis === "x" ? W.w : W.h;
      bd.pos += bd.dir * bd.speed * DT;
      if (bd.loop) {
        if (bd.pos < 0) bd.pos += axisLen;
        else if (bd.pos >= axisLen) bd.pos -= axisLen;
      } else if (bd.pos < -3 || bd.pos > axisLen + 3) { bd.on = false; continue; }
      bd.t++;
      bd.lit = (bd.t % bd.cyc) < bd.onT;
      bd.justLit = !was && bd.lit;
      if (!bd.lit) continue;
      const pc = (bd.axis === "x" ? p.x : p.y) - 0.5;          // 玩家中心格坐标 → 格索引空间
      if (Math.abs(pc - bd.pos) < bd.thick) {
        die(W, bd.justLit ? "CI 重试成功，红光亮起来的时候你正好站在光里" : "被 CI 的红光扫到了");
        return;
      }
      /* 第 5 关起甲虫免疫 CI（关卡标 ciBugImmune）：红光只威胁玩家，不再借刀杀虫 */
      if (!LEVELS[W.li].ciBugImmune)
        for (const b of W.bugs.slice()) if (Math.abs((bd.axis === "x" ? b.x : b.y) - bd.pos) < bd.thick) sweepBug(W, b);
    }

    /* 内存泄漏：长大 + 躲避指针 + 触碰进入；OOM 计时全局只算一份
       （站在任一圈里就累加，离开所有圈才回落 —— 以前按圈回落会被另一圈抽干） */
    let inLeak = false;
    for (let li2 = 0; li2 < W.leaks.length; li2++) {
      const lk = W.leaks[li2];
      if (!lk.on) continue;
      if (++lk.ticks % Math.round(lk.rate * STEP_HZ) === 0 && (lk.cap == null || lk.r < lk.cap)) lk.r += lk.grow;
      if (U.dist(p.x, p.y, lk.x + 0.5, lk.y + 0.5) <= lk.r + PW / 2) inLeak = true;
      if (updateLeakPtr(W, lk)) { enterLeakGame(W, li2); return; }
    }
    if (inLeak) {
      const was = W.flags.o2 || 0;
      W.flags.o2 = was + DT;
      if (Math.floor(was) !== Math.floor(W.flags.o2)) sfx("tick");
      if (W.flags.o2 > OOM_LIMIT) { die(W, "在泄漏区里待太久，OOM"); return; }
    } else if (W.flags.o2) W.flags.o2 = Math.max(0, W.flags.o2 - 2 * DT);

    /* 历史幽灵：循环重放玩家 lag 秒前走过的路 */
    if (W.flags.trailOn) {
      W.trail.push({ x: p.x, y: p.y });
      if (W.trail.length > 12000) W.trail.splice(0, 4000);
      for (const g of W.ghosts) {
        if (!g.on || W.trail.length < g.lag + 2) continue;
        g.i++;
        const start = W.trail.length - g.lag;
        const span = g.lag;
        const at = start + (g.i % Math.max(1, span));
        const pt = W.trail[U.clamp(at, 0, W.trail.length - 1)];
        if (pt) {
          g.x = pt.x; g.y = pt.y;
          if (U.dist(g.x, g.y, p.x, p.y) < 0.6) { die(W, "被「几秒前的自己」撞上了 —— 你死于历史重演"); return; }
        }
      }
    }

    /* 塌陷计时 */
    for (const k in W.dyn) {
      const parts = k.split(","), L = +parts[0], x = +parts[1], y = +parts[2];
      const dd = W.dyn[k];
      if (L !== W.layer) continue;
      /* 塌了就把洞真正打开（横版抽掉脚下支撑）；站在上面的人失去支撑，
         由物理掉进无底洞、出地图才死，不再「塌完反而无害」。 */
      if (dd.todoT != null && --dd.todoT <= 0 && W.layers[L][y * W.w + x] === "t") {
        collapseAt(W, x, y); sfx("boom");
      }
      if (dd.crumbleT != null && --dd.crumbleT <= 0 && W.layers[L][y * W.w + x] === "s") {
        collapseAt(W, x, y); sfx("boom");
      }
    }

    updateLight(W);
    W.tick++;
    fire(W, "tick");
    runDialogs(W);
    runTut(W);
  }

  /** 判定箱（锚点 x,y）与格子 (cx,cy) 是否重叠 */
  function boxHitsCellAt(W, x, y, cx, cy) {
    const bh = W.gravity > 0 ? P_S : P_H, th = W.gravity > 0 ? P_H : P_S;
    return x + PW / 2 > cx && x - PW / 2 < cx + 1 && y + bh > cy && y - th < cy + 1;
  }
  function boxHitsCell(W, p, x, y) {
    return boxHitsCellAt(W, p.x, p.y, x, y);
  }
  /** 判定箱（锚点 x,y）与甲虫致死盒是否重叠，(cx,cy) 是盒中心的连续坐标。
   *  致死盒是 BUG_HIT×BUG_HIT 的方盒，对着甲虫椭圆身体画（render.js 的 size=TS*0.32，不出腿），
   *  B 键调试画的就是它。以前拿整格当碰撞体，而玩家箱底 P_S=0.533 已过半格 ——
   *  站在甲虫正上方一格的格中心，箱底就压进甲虫格 0.033 格，「贴上去按 H」的机会都没有。 */
  function boxHitsBugXY(W, x, y, cx, cy) {
    const bh = W.gravity > 0 ? P_S : P_H, th = W.gravity > 0 ? P_H : P_S;
    const h = BUG_HIT / 2;
    return x + PW / 2 > cx - h && x - PW / 2 < cx + h && y + bh > cy - h && y - th < cy + h;
  }

  function sweepBug(W, b) {
    if (BUGS.get(b.kind).needsTest && !b.tested) {
      removeBug(W, b);
      for (let i = 0; i < 2; i++) { const s = randomTileNear(W, b.x, b.y, 3); if (s) spawn(W, "walk", s.x, s.y); }
      note(W, "CI 扫过一只祖传虫，它当场裂成两半");
      return;
    }
    removeBug(W, b);
    W.kills++;
    note(W, "CI 顺手刷掉一只「" + BUGS.get(b.kind).label + "」");
    checkPr(W);
  }

  /** 天花板伏击：开局不建实体，只记进 W.ambushes。玩家从下方经过才生成一只**随机**甲虫扑下来；
   *  未触发时不在 W.bugs 里，CI 红光扫不到（天然免疫）。 */
  function triggerAmbush(W) {
    if (W.mode !== "side") return;
    const px = W.player.x, py = W.player.y;
    for (let i = W.ambushes.length - 1; i >= 0; i--) {
      const a = W.ambushes[i];
      const dx = Math.abs(px - (a.x + 0.5));
      const dy = (py - (a.y + 0.5)) * W.gravity;      // >0 = 玩家在陷阱下方
      /* dy>-1：玩家跳坑腾空到洞口同高也算「经过下方」，否则低矮天花板的陷阱跳过去永远不触发 */
      if (dx > 0.85 || dy <= -1 || dy > a.range) continue;
      W.ambushes.splice(i, 1);
      W.runStats.ambushTriggers++;
      const pool = ["walk", "chase", "jumper"];
      const kind = pool[U.rint(W.rng, pool.length)];
      spawn(W, kind, a.x, a.y);
      sfx("alarm"); toast(W, "头顶的方块里扑出一只「" + BUGS.get(kind).label + "」", "bad");
    }
  }

  function collide(W) {
    const p = W.player;
    if (p.inv > 0) return;
    for (const b of W.bugs) {
      if (!BUGS.isLethal(b)) continue;
      /* 判定 = 判定箱碰到甲虫致死盒。盒子中心跟着甲虫的连续位置 sx/sy 走，
       * 和画出来的身体、B 键红框同一几何 —— 身体滑到哪儿，判定就在哪儿。
       * 连续位置下不存在"同 tick 互相穿过"：穿越必然在多个 tick 里产生真实重叠，
       * 旧的对穿兜底（按格子算）反而会在玩家跨站两格交界时提前误杀，已删。 */
      const bx = b.sx != null ? b.sx : b.x, by = b.sy != null ? b.sy : b.y;
      if (boxHitsBugXY(W, p.x, p.y, bx + 0.5, by + 0.5)) { die(W, "被「" + BUGS.get(b.kind).label + "」撞了个正着"); return; }
    }
  }

  function win(W) {
    if (W.won) return;
    /* 第 6 关相位 2（good / bad 都一样）的 P 不是终点，是通往相位 3 的门。 */
    if (W.phase === 1 && LEVELS[W.li].phase3) { enterPhase3(W); return; }
    W.won = true;
    sfx("pr");
    if (W.onWin) W.onWin();
  }

  /* ================= 第 4 / 6 关 · 第二相位 =================
   * PR 门把玩家传送到一张新图：l4 按依赖链踩通（depsDone）→ 奖励关（双蛇相扣）/ 黑暗迷宫；
   * l6 同样按依赖通没通分支：good 是自动直行的蟒蛇模块快线，bad 是蟒蛇模块迷宫。
   * 跨相位保留击杀 / 熵 / 回档数 / 图鉴 / commit 历史 / RNG，地图 / 虫群 / 光照 / 事件 /
   * 教学全换成新相位的。整份世界仍可 JSON 快照，回档照常。 */
  /** 跨相位保留的本局运行状态；其余字段一律换成新相位建出来的。 */
  const PHASE_KEEP = { li: 1, id: 1, name: 1, kills: 1, entropy: 1, reverted: 1, seenKinds: 1, runStats: 1,
                       commitLog: 1, tick: 1, seed: 1, rng: 1, idc: 1,
                       api: 1, onCommit: 1, onDeath: 1, onWin: 1, onToast: 1, onTut: 1, onPhase: 1 };
  function enterPhase2(W) {
    const p2 = LEVELS[W.li].phase2;
    const good = !!W.flags.depsDone;
    const variant = good ? p2.good : p2.bad;
    const fresh = create(W.li, { phase: variant, phaseKind: good ? "good" : "bad" });
    const depsDone = W.flags.depsDone;
    for (const k in fresh) {
      if (PHASE_KEEP[k] || typeof fresh[k] === "function") continue;
      W[k] = fresh[k];
    }
    W.phase = 1;
    W.flags.depsDone = depsDone;   // 记录「是怎么进来的」，快照 / 回档都带着
    W.fired = {};                  // 新相位的事件重新武装
    U.Input.unscramble(); U.Input.clear();   // 新相位不继承相位 1 还没散掉的键位打乱
    updateLight(W);
    const snake = !!variant.snake;
    if (snake) {
      pushCommit(W, good ? "自动存档 · 依赖通了，模块直线快线" : "自动存档 · 依赖没通，打开模块迷宫", false, "auto");
    } else {
      pushCommit(W, good ? "分支合并 · 依赖全通，双蛇相扣" : "分支合并 · 依赖没通，掉进黑暗迷宫", false, "auto");
    }
    if (W.onPhase) W.onPhase(W.phaseKind);
    if (snake) {
      toast(W, good
        ? "依赖全通 —— 前方一条直道：模块排成直线，不转向也会自动走到头；方向键／WASD 随时可以接管"
        : "依赖没通 —— 模块迷宫：方向键／WASD 转向，H/J/K 朝蛇头前方开火；甲虫撞上蛇身会被顺手修复",
        good ? "good" : "bad");
    } else {
      toast(W, good ? "依赖链全通 —— PR 把你送上一座干净的桥" : "依赖没踩通 —— PR 把你甩进了一座黑暗迷宫", good ? "good" : "bad");
    }
  }

  /** 第 6 关 · 相位 3（终审）：相位 2 的 good / bad 走到 P 后都进到这里。
   *  与 enterPhase2 一样只保留本局运行状态，换掉地图 / 虫群 / 机关 / 光照 / 事件 / 教学。
   *  phaseKind 设成 final，不能沿用 good —— 否则 tick 里的「good 陈列室」会把相位 3 的甲虫永远冻住。 */
  function enterPhase3(W) {
    const p3 = LEVELS[W.li].phase3;
    if (!p3) return false;
    const fresh = create(W.li, { phase: p3, phaseKind: "final" });
    const depsDone = !!W.flags.depsDone;
    for (const k in fresh) {
      if (PHASE_KEEP[k] || typeof fresh[k] === "function") continue;
      W[k] = fresh[k];
    }
    W.phase = 2;
    W.phaseKind = "final";
    W.flags.depsDone = depsDone;   // 记着走的是 good 还是 bad 分支；成就判定要用
    W.fired = {};
    U.Input.unscramble(); U.Input.clear();
    updateLight(W);
    pushCommit(W, "自动存档 · 相位 3 · 终审时刻", false, "auto");
    if (W.onPhase) W.onPhase(W.phaseKind);
    toast(W, "相位 3 · 终审：横版终局 —— 4 条 CI 永不停歇，祖传本体、天花板伏击和内存泄漏都在这关等着", "bad");
    return true;
  }

  /* ================= 第 4 关 · 双蛇相扣 =================
   * 原创的双蛇演出：蓝蛇从左下、金蛇从右上扫出来，一路把陈列室里的甲虫卷走，
   * 最后折成蓝上金下、互相勾住的方形双蛇扣（自绘的圆角骨架，不读任何官方图标路径）。
   * 这里只放轨迹几何、进食计划和时间线；具体怎么画在 render.js（共用 snakeShape 采样）。
   * 动画状态全部是纯数据，进快照 / 回档后从原地接着演。 */

  /** 把一条直角折线磨成圆角：每条边 / 拐角都写成一段三阶贝塞尔。坐标是格。 */
  function roundedCubics(pts, r) {
    const out = [];
    const line = (a, b) => {
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-5) return;
      out.push([a, [a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3],
                   [a[0] + (b[0] - a[0]) * 2 / 3, a[1] + (b[1] - a[1]) * 2 / 3], b]);
    };
    let cur = pts[0];
    for (let i = 1; i < pts.length - 1; i++) {
      const prev = pts[i - 1], q = pts[i], next = pts[i + 1];
      const li = Math.hypot(q[0] - prev[0], q[1] - prev[1]) || 1;
      const lo = Math.hypot(next[0] - q[0], next[1] - q[1]) || 1;
      const dx = (q[0] - prev[0]) / li, dy = (q[1] - prev[1]) / li;
      const ex = (next[0] - q[0]) / lo, ey = (next[1] - q[1]) / lo;
      const rr = Math.min(r, li / 2, lo / 2), k = 0.5522847498 * rr;
      const A = [q[0] - dx * rr, q[1] - dy * rr], B = [q[0] + ex * rr, q[1] + ey * rr];
      line(cur, A);
      out.push([A, [A[0] + dx * k, A[1] + dy * k],
                   [B[0] - ex * k, B[1] - ey * k], B]);
      cur = B;
    }
    line(cur, pts[pts.length - 1]);
    return out;
  }

  /** 自己搭的两条蛇相扣骨架（纯折线 + 圆角，不读任何现成图标路径）：
   *  蓝蛇从底部竖上来 → 中间向右拐 → 右上折 → 顶上向左收头；
   *  金蛇是它绕中心转 180°。先是一段从侧边扫进来的进场大弧，再是这套方形双蛇骨架。
   *  k=0 蓝蛇从左下进场，k=1 金蛇从右上进场。坐标是格。 */
  function snakeCubics(s, k) {
    const S = s.size, cx = s.cx, cy = s.cy, sc = S / 32;
    const at = (u, v) => [cx + (u - 32) * sc, cy + (v - 32) * sc];
    let pts = [[20, 39.78], [20, 27.8], [35.7, 27.8], [35.7, 20.1], [28.2, 20.1]].map(p => at(p[0], p[1]));
    if (k) pts = pts.map(p => [2 * cx - p[0], 2 * cy - p[1]]);
    const logo = roundedCubics(pts, S * 0.09);
    /* 进场大弧：贴着下 / 上半区扫进来，尾巴落在自己那一竖的末端上 */
    const app = [[cx - S * 2.4667, cy + S * 0.0333], [cx - S * 1.5833, cy + S * 0.4833],
                 [cx - S * 0.375, cy + S * 0.4833], pts[0]];
    if (k) for (let i = 0; i < 3; i++) app[i] = [2 * cx - app[i][0], 2 * cy - app[i][1]];
    return [app, ...logo];
  }

  /** 把两条轨迹按弧长等距采样。返回 paths[0/1]（{x,y,tx,ty} 数组）、ds、total、
   *  approach（进场段长度）和 half（最后那套双蛇相扣骨架的长度）。render.js 只读这份几何。 */
  function snakeShape(s) {
    const curves = [snakeCubics(s, 0), snakeCubics(s, 1)];
    const rawAll = [];
    let total = 0, approach = 0;
    for (let k = 0; k < 2; k++) {
      const raw = [];
      let acc = 0, px = 0, py = 0, has = false;
      for (let ci = 0; ci < curves[k].length; ci++) {
        const c = curves[k][ci], steps = ci === 0 ? 40 : 68;
        for (let j = ci === 0 ? 0 : 1; j <= steps; j++) {
          const t = j / steps, u = 1 - t;
          const x = u * u * u * c[0][0] + 3 * u * u * t * c[1][0] + 3 * u * t * t * c[2][0] + t * t * t * c[3][0];
          const y = u * u * u * c[0][1] + 3 * u * u * t * c[1][1] + 3 * u * t * t * c[2][1] + t * t * t * c[3][1];
          if (has) acc += Math.hypot(x - px, y - py);
          has = true; px = x; py = y;
          raw.push({ x, y, l: acc });
        }
        if (ci === 0) approach = acc;
      }
      total = acc; rawAll.push(raw);
    }
    const n = Math.max(96, Math.ceil(total / 0.11));
    const ds = total / (n - 1);
    const paths = [];
    for (let k = 0; k < 2; k++) {
      const raw = rawAll[k], arr = [];
      let idx = 0;
      for (let i = 0; i < n; i++) {
        const target = i * ds;
        while (idx < raw.length - 2 && raw[idx + 1].l < target) idx++;
        const a = raw[idx], b = raw[idx + 1] || a;
        const span = (b.l - a.l) || 1;
        const f = U.clamp((target - a.l) / span, 0, 1);
        arr.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f,
                   tx: 1, ty: 0 });
      }
      for (let i = 0; i < n; i++) {
        const a = arr[Math.max(0, i - 1)], b = arr[Math.min(n - 1, i + 1)];
        const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
        arr[i].tx = dx / len; arr[i].ty = dy / len;
      }
      paths.push(arr);
    }
    return { paths, n, ds, total, approach, half: total - approach };
  }

  /** s.t → 蛇头走完全程的进度 0..1。起步与收束都用缓入缓出，冲进环里时最快。 */
  function snakeProgress(s) {
    const k = U.clamp(s.t / Math.max(1, s.travel), 0, 1);
    return k * k * (3 - 2 * k);
  }

  /** 给这一场演出排「进食时刻」：取每只虫到两条轨迹上最近的点，
   *  蛇头走到那个弧长时正好把它卷走。再拉开最小间距，免得同一 tick 连吞好几只。 */
  function snakePlan(W, s) {
    const sh = snakeShape(s), plan = [];
    for (const b of W.bugs) {
      const bx = (b.sx != null ? b.sx : b.x) + 0.5;
      const by = (b.sy != null ? b.sy : b.y) + 0.5;
      let bd = Infinity, bp = 1, bk = 0;
      for (let k = 0; k < 2; k++) {
        const arr = sh.paths[k];
        for (let i = 0; i < arr.length; i++) {
          const dx = arr[i].x - bx, dy = arr[i].y - by, d2 = dx * dx + dy * dy;
          if (d2 < bd) { bd = d2; bp = i / (sh.n - 1); bk = k; }
        }
      }
      plan.push({ id: b.id, p: bp, by: bk });
    }
    plan.sort((a, b) => a.p - b.p);
    const gap = 0.028, hi = 0.955;
    for (let i = plan.length - 1; i >= 0; i--) plan[i].p = Math.min(plan[i].p, hi - (plan.length - 1 - i) * gap);
    for (let i = 0, prev = 0; i < plan.length; i++) { plan[i].p = Math.max(plan[i].p, prev + gap); prev = plan[i].p; }
    return plan;
  }

  /** 奖励关的双蛇清场：走到中间屏幕触发。蛇边游边吃，最后双蛇相扣成形时清场。 */
  function startSnakes(W, a) {
    if (W.snakes || !W.bugs.length) return;
    a = a || {};
    const s = {
      t: 0,
      travel: Math.round(3.0 * STEP_HZ),     // 蛇头从边缘游完整条双蛇相扣骨架：约 3 秒
      killAt: Math.round(3.0 * STEP_HZ),     // 双蛇扣成形 / 清场的一刻
      dur: Math.round(5.4 * STEP_HZ),        // 成形后停在原地发光，之后开始淡出
      fade: Math.round(0.9 * STEP_HZ),       // 淡出时长
      cx: a.at ? a.at[0] : W.w / 2,
      cy: a.at ? a.at[1] : W.h * 0.3,
      size: a.size || Math.min(6, W.h * 0.42),
      done: false, burst: false,
      plan: [], eaten: 0,
      popN: 0, popX: 0, popY: 0, popBy: 0, popKind: ""
    };
    s.plan = snakePlan(W, s);
    W.snakes = s;
    sfx("snake");
    toast(W, "屏幕亮了！一蓝一金两条蛇从两侧游了出来 —— 看它们把陈列室一卷而空！", "good");
    note(W, "双蛇相扣 · 开演");
  }

  function updateSnakes(W) {
    const s = W.snakes;
    if (!s) return;
    s.t++;
    /* 照亮舞台和上方陈列室，让整场演出都看得见（光照走记忆窗口，散场自然暗回去） */
    stampLight(W, s.cx, s.cy, 7, 1);
    stampLight(W, W.w / 2, 2.5, 15, 1);      // 整个陈列室（含两端的甲虫）一起亮起来
    if (!s.done) {
      const p = snakeProgress(s);
      /* 一轮最多卷走一只：每只都有自己的一口，进度条和计数也跟着一格一格掉 */
      for (let i = 0; i < s.plan.length; i++) {
        const it = s.plan[i];
        if (it.eaten || it.p > p) continue;
        it.eaten = true;
        let b = null;
        for (const q of W.bugs) if (q.id === it.id) { b = q; break; }
        if (!b) continue;
        s.popN++; s.popX = (b.sx != null ? b.sx : b.x) + 0.5;
        s.popY = (b.sy != null ? b.sy : b.y) + 0.5; s.popBy = it.by; s.popKind = b.kind;
        removeBug(W, b); W.kills++; s.eaten++;
        break;
      }
    }
    if (!s.done && s.t >= s.killAt) {
      s.done = true; s.burst = true;         // burst 交给渲染层炸特效
      let n = 0;
      for (const b of W.bugs.slice()) {
        stampLight(W, b.x + 0.5, b.y + 0.5, 2, 1);
        removeBug(W, b); W.kills++; n++;
      }
      s.eaten += n;
      checkPr(W, true);
      sfx("boom");
      toast(W, "两条蛇首尾相扣，拼成了方形双蛇徽 —— 把甲虫全卷走了（" + s.eaten + " 只），PR 解锁！", "good");
      note(W, "双蛇相扣 · 清场 " + s.eaten + " 只");
      /* 万一玩家已经站在 PR 上等着：解锁当场就结算，不用退一步再踩 */
      if (W.prReady && tile(W, W.player.cx, W.player.cy) === "P") win(W);
    }
    if (s.t >= s.dur + s.fade) W.snakes = null;   // 收尾后清掉
  }

  /* ================= 教学 / 对话 =================
   * 教学目标（tut）与对话（dialogs）解耦：
   *   · tut 只管玩法进度（修虫 / 盖测试 / commit / 探路…），存在 tutFlags / tutStep，
   *     不进快照 —— 回档不该把「你已经学会的东西」也退回。
   *   · dialogs 管台词播放：按位置触发（开局 / 走到某格），模态挡操作；
   *     读完整段记进 dialogDone，**进 commit 快照**。回档后 commit 之后才读过的
   *     对话属于「未保存」，回到触发点从第一句重播（回到开局就从开场第一句播起）。 */
  function flag(W, name) {
    const f = W.tutFlags;
    f["ev_" + name] = W.tick;
    f["cnt_" + name] = (f["cnt_" + name] || 0) + 1;
  }
  function tutDone(W, st) {
    const f = W.tutFlags;
    switch (st.when) {
      case "start": return true;
      case "move": return (f.cnt_move || 0) >= (st.n || 1);
      case "nearCommit": return !!f.ev_nearCommit;
      case "commit": return (f.cnt_commit || 0) >= (st.n || 1);
      /* log 也认「进入这一步之后」：在上一段对白里提前乱按 J 不算，
         否则第一发探针可能落在虫群外，后面「被晃停的虫」这一课就演不出来了。 */
      case "log": return (f.cnt_log || 0) >= (st.n || 1) && (f.ev_log || 0) >= (W.tutArm || 0);
      case "kill": return (f.cnt_kill || 0) >= (st.n || 1);
      case "test": return !!f.ev_test;
      case "revert": return W.reverted >= (st.n || 1);
      case "dead": return !!f.ev_dead;
      case "tick": return W.tick >= Math.round((st.n || 0) * STEP_HZ);
      case "bugsLeft": return W.bugs.length <= (st.n == null ? 0 : st.n);
      case "pr": return W.prReady;
      /* 走进某个格子附近：at:[x,y] + r（切比雪夫半径）。教学关用它卡住「该丢 log 了」的时机。 */
      case "zone": {
        const a = st.at || [0, 0], r = st.r == null ? 0 : st.r;
        return Math.abs(W.player.cx - a[0]) <= r && Math.abs(W.player.cy - a[1]) <= r;
      }
      /* 第一次把 console.log 丢到隐藏陷阱附近（doLog 落点 5×5 里有 & / " / t / s）。
         只认「进入当前步骤之后」的探路，避免开场随手丢一条就算数。 */
      case "scout": return !!f.ev_scout && (!W.tutArm || f.ev_scout >= W.tutArm);
      default: return true;
    }
  }
  /** 教学推进时把进度交给宿主存档（续关不重来） */
  function syncTut(W) { if (W.onTut) W.onTut(W.tutStep, W.tutFlags); }
  /** 进入某一步：记下这一步是第几 tick 开始的（scout / log 判定要用）。
   *  台词进度归对话系统管，这里不碰 talkLine，免得教学自动推进打断正在播的对白。 */
  function enterTutStep(W) {
    W.tutArm = W.tick;
  }
  function advanceTut(W) {
    W.tutStep++;
    W.tutFlags.tutAck = 1;
    enterTutStep(W);
    sfx("uiOk");
    syncTut(W);
  }
  function runTut(W) {
    if (W.tutStep >= W.tut.length) return;
    const st = W.tut[W.tutStep];
    if (st.wait) return;                      // 等玩家按空格确认（UI 调 tutAck / talkNext）
    if (tutDone(W, st)) { W.tutStep++; enterTutStep(W); syncTut(W); }
  }
  function tutAck(W) {
    if (W.tutStep >= W.tut.length) return;
    const st = W.tut[W.tutStep];
    if (!st.wait) return;
    if (st.say && st.say.length && W.talkLine < st.say.length) { talkNext(W); return; }
    advanceTut(W);
  }
  function tutNow(W) { return W.tutStep < W.tut.length ? W.tut[W.tutStep] : null; }

  /* ---------------- 位置触发的对话 ----------------
   * 对话与教学目标（tut）解耦：每段对话由 levels.js 的 dialogs[] 声明触发点
   * （when:"start" 开局，或 at:[x,y] 走到该格），走到就从头播、模态挡操作。
   * 读完整段记进 dialogDone —— 它**进 commit 快照**：回档到某个 commit 后，
   * 该 commit 之后才读过的对话属于「未保存」，回到触发点会从第一句重播。 */
  function dialogTriggered(W, d) {
    if (d.when === "start") return true;
    const a = d.at || [0, 0];
    return W.player.cx === a[0] && W.player.cy === a[1];
  }
  function runDialogs(W) {
    if (W.curDialog >= 0 || W.player.dead || W.won) return;
    for (let i = 0; i < W.dialogs.length; i++) {
      const d = W.dialogs[i];
      if (W.dialogDone[d.seg]) continue;
      if (dialogTriggered(W, d)) { W.curDialog = i; W.talkLine = 0; return; }
    }
  }
  /** 当前正在显示的那句台词；没有对话时返回 null。 */
  function talkNow(W) {
    if (!W || W.curDialog < 0) return null;
    const d = W.dialogs[W.curDialog];
    if (!d || !d.say || !d.say.length) return null;
    if (W.talkLine >= d.say.length) return null;
    const line = d.say[W.talkLine];
    if (!line || !line.text) return null;
    return { who: line.who || "deepseek", text: line.text,
             i: W.talkLine, n: d.say.length, step: W.curDialog, wait: true };
  }
  /** 空格 / 点击：翻下一句；读完最后一句把整段记为已读并收起对话框。 */
  function talkNext(W) {
    if (!W) return false;
    const cur = talkNow(W);
    if (!cur) return false;
    const d = W.dialogs[W.curDialog];
    if (W.talkLine < d.say.length - 1) {
      W.talkLine++;
      sfx("ui");
      return true;
    }
    W.dialogDone[d.seg] = true;
    W.curDialog = -1;
    W.talkLine = 0;
    sfx("uiOk");
    return true;
  }

  /* ================= 杂项 ================= */
  function toast(W, text, tone) {
    W.toasts.push({ text, tone: tone || "warn", ticks: Math.round(4.5 * STEP_HZ) });
    if (W.toasts.length > 6) W.toasts.shift();
    if (tone !== "tut") sfx("tip");
    if (W.onToast) W.onToast(text, tone);
  }
  function note(W, text) {
    W.notes.push({ t: Math.round(W.tick * DT), text });
    if (W.notes.length > 80) W.notes.shift();
  }
  function sfx(cue) { if (window.GSFX) GSFX.play(cue); }

  return {
    STEP_HZ, DT, BUG_HIT, OOM_LIMIT, LG, SNAKE_DIRS, bindLevels, create, tick, act, tutAck, tutNow,
    talkNow, talkNext,
    revert, snap, restore, pushCommit, doCommit, atCommitTile,
    tile, look, setTile, dyn, observed, brightness, memLeft, fogR, updateLight, solidAt, bugBlock, isPitAt, supportAt,
    spawn, removeBug, killBug, bugAt, adjacentBug, explode, die, inb, idx, keyOf,
    stepPlayer, resolvePlayer, doLog, mutate, act1, fire, checkPr, jump, enterPhase2, enterPhase3,
    snakeShape, snakeProgress,
    bugs: () => BUGS, level: W => LEVELS[W.li], levels: () => LEVELS
  };
})();

/* ============================================================
 * Escape A÷ · game/src/render.js —— Canvas 2D 渲染层
 *
 * 世界、地形、虫、光、后期全部是代码画的；只有对话框里的两张像素头像用的是
 * game/assets/avatars/ 下的本地 PNG（从 dsh-tui 的立绘缩下来的），其余零素材。
 * 只用世界状态做输入，不改状态。
 * 逻辑 60 tick/秒：玩家直接画连续坐标；虫子画世界推进的连续位置 sx/sy（身体、致死判定、B 键
 * 红框同源 —— 身体滑到哪儿判定就在哪儿），机关和 CI 用指数平滑插值，避免格子跳变。
 * 横版额外画视差背景、平台高光、坑的深度渐变和落地尘土；俯视保持原来的黑底。
 * 亮度 = WORLD.brightness()：1 实时观测 · 0.68 记忆窗口内（不衰减）· 0.05 黑色遮罩。
 * ============================================================ */
"use strict";

window.RENDER = (() => {

  let cv = null, ctx = null, dpr = 1;
  let TS = 40;                       // tile 像素
  let view = { w: 0, h: 0 };
  const cam = { x: 0, y: 0, init: false };
  const memo = {};                   // 渲染用的平滑位置缓存（不进快照）
  let fx = { shake: 0, red: 0, white: 0, glitch: 0 };
  let time = 0;
  /* 横版视觉：背景缓存、落地尘土、跑动相位（全是渲染层状态，不进快照） */
  let bgCache = null, bgSeed = -1;
  const parts = [];
  let runPhase = 0, landK = 0, prevGrounded = true;
  let showBox = false;               // 调试：显示玩家判定箱（仅 ?box=1 时，B 键可切）
  const PW = 0.66, P_H = 0.12, P_S = 0.533;   // 和 world.js 的判定箱保持一致（宽 / 胸口沿 / 阴影-支撑沿）

  function attach(canvas) {
    cv = canvas; ctx = cv.getContext("2d");
    resize();
    window.addEventListener("resize", resize);
  }
  function resize() {
    if (!cv) return;
    const box = cv.parentNode ? cv.parentNode.getBoundingClientRect() : { width: 960, height: 600 };
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(320, Math.floor(box.width)), h = Math.max(240, Math.floor(box.height));
    cv.width = Math.floor(w * dpr); cv.height = Math.floor(h * dpr);
    cv.style.width = w + "px"; cv.style.height = h + "px";
    view = { w, h };
  }
  /* 系统开了「减少动效」就不震屏、不闪屏；扫描线由 game.css 的媒体查询一起关掉 */
  const REDUCED = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  function kick(power) { if (REDUCED) return; fx.shake = Math.max(fx.shake, power); }
  function flash(kind, power) { if (REDUCED) return; fx[kind] = Math.max(fx[kind], power); }

  /* ---------------- 主入口 ---------------- */
  function draw(W, dt) {
    if (!ctx) return;
    time += dt;
    updateParticles(dt);
    landK = Math.max(0, landK - dt * 7);
    /* 地块尺寸：竖屏地图比屏幕矮时放大铺满高度，桌面宽屏按宽度定。 */
    const fitH = W.h ? Math.ceil(view.h / W.h) : 0;
    TS = U.clamp(Math.max(Math.floor(view.w / 24), fitH), 26, 56);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, view.w, view.h);
    ctx.fillStyle = "#05070a";
    ctx.fillRect(0, 0, view.w, view.h);

    const cols = Math.ceil(view.w / TS) + 2, rowsN = Math.ceil(view.h / TS) + 2;
    /* 触屏：玩家锁画面中心，相机纯跟随、不夹地图边界（地图边缘露黑边可接受）。
     * 中心竖直方向夹进「自由带」（扣掉顶部面板 / 底部控件），退化小屏也不钻进去。
     * 桌面没有触屏层，safe=null，仍夹地图边界、横版留垂直死区。 */
    const safe = window.GTOUCH && window.GTOUCH.safeCenter ? window.GTOUCH.safeCenter() : null;
    const cx = view.w / 2;
    const cy = safe ? U.clamp(view.h / 2, safe.top + TS * 0.5, safe.bottom - TS * 0.5) : view.h / 2;
    /* 横版给一点水平前瞻，跑起来不至于贴着屏幕中央 */
    const lead = W.mode === "side" ? U.clamp(W.player.vx * 0.18, -1.6, 1.6) : 0;
    const targetX = (W.player.x + lead) * TS - cx;
    let targetY = W.player.y * TS - cy;
    /* 桌面横版垂直留死区，避免跳跃时相机抖；触屏锁中心不留死区 */
    if (W.mode === "side" && cam.init && !safe) {
      const dy = W.player.y * TS - (cam.y + cy);
      if (Math.abs(dy) > TS * 1.3) targetY = W.player.y * TS - cy - Math.sign(dy) * TS * 1.3;
      else targetY = cam.y;
    }
    const maxX = Math.max(0, W.w * TS - view.w), maxY = Math.max(0, W.h * TS - view.h);
    let tx, ty;
    if (safe) {
      /* 不夹地图边界：玩家始终在画面中心，边缘露黑边；平滑由下面 cam 的指数插值负责 */
      tx = targetX; ty = targetY;
    } else {
      tx = U.clamp(targetX, 0, maxX); ty = U.clamp(targetY, 0, maxY);
    }
    /* 双蛇相扣演出期间把相机锁到徽心，保证整场游动与成形都在画面里。
     * 缩完镜头后地图可能比屏幕小，这时让它居中，不要贴着左上角。 */
    if (W.snakes) {
      tx = U.clamp(W.snakes.cx * TS - cx, 0, maxX);
      ty = U.clamp(W.snakes.cy * TS - cy, 0, maxY);
      if (W.w * TS < view.w) tx = (W.w * TS - view.w) / 2;
      if (W.h * TS < view.h) ty = (W.h * TS - view.h) / 2;
    }
    if (!cam.init) { cam.x = tx; cam.y = ty; cam.init = true; }
    const k = Math.min(1, dt * 7);
    cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k;
    const sh = fx.shake > 0.01 ? fx.shake : 0;
    fx.shake *= Math.pow(0.001, dt); fx.red *= Math.pow(0.2, dt);
    fx.white *= Math.pow(0.05, dt); fx.glitch *= Math.pow(0.02, dt);
    const ox = -cam.x + (sh ? (Math.random() - 0.5) * 18 * sh : 0);
    const oy = -cam.y + (sh ? (Math.random() - 0.5) * 18 * sh : 0);
    const oxR = Math.round(ox), oyR = Math.round(oy);

    ctx.save();
    ctx.translate(oxR, oyR);

    drawBackdrop(W);
    const x0 = Math.floor(cam.x / TS) - 1, y0 = Math.floor(cam.y / TS) - 1;
    drawTiles(W, x0, y0, cols, rowsN);
    drawHazardsBack(W, x0, y0, cols, rowsN);
    drawEntities(W);               // 无条件渲染所有甲虫，但会被后面的黑暗遮罩挡住
    drawLeakPtrs(W);               // 泄漏指针：放在遮罩前，黑暗里自然看不见
    drawParticles();
    ctx.restore();

    drawFog(W, oxR, oyR);          // 整屏黑暗遮罩：光圈在这里擦出来，才不会一格一格的

    /* 黑暗之后的一层，从下往上：CI 红光 → 探针 / 落点 → commit / PR 信标 → 玩家。
     * 玩家画在 commit 图标之后（上层）：站在 -o- 上时，图标不该压在身上。
     * 同时玩家处在自己的光圈中心，永远可见，不需要被黑暗再盖一次。 */
    ctx.save();
    ctx.translate(oxR, oyR);
    drawHazardsFront(W, dt);       // CI 红光：在黑暗之上
    drawLeakGlow(W);               // 内存泄漏：紫色光源，黑暗里也发光
    drawProbes(W);                 // console.log：飞行体 + 落点 5×5 边界 + 爆点
    drawOverlayMarks(W);           // commit / PR：穿黑暗可见
    drawHeisen(W);                 // 海森堡虫：黑暗里显形 / 被观测卡住时实画
    drawSnakes(W);                 // 双蛇相扣：奖励关的演出，穿黑暗可见
    drawPlayer(W, dt);             // 玩家在最上层（判定框 / 施法环也跟着在最上层）
    drawOOM(W);                    // 站在泄漏里时头顶的 OOM 倒计时
    ctx.restore();

    drawScreenFx(W);
    drawLeakGame(W, dt);           // 8x8 指针排雷内部（屏幕空间覆盖层）
    drawSnakeGame(W, dt);          // 第 6 关相位 2：蟒蛇导入模块（屏幕空间覆盖层）
  }

  /* ---------------- 横版背景 ----------------
   * 三层视差：远端代码山剪影（离屏缓存）+ 中景机架 + 近景飘落的日志行。
   * 俯视模式不画，保持原来的黑底。 */
  function makeBackdrop(seed) {
    const c = document.createElement("canvas");
    c.width = 1024; c.height = 512;
    const g = c.getContext("2d");
    const sky = g.createLinearGradient(0, 0, 0, 512);
    sky.addColorStop(0, "#0a111c");
    sky.addColorStop(0.55, "#0c1320");
    sky.addColorStop(1, "#05080e");
    g.fillStyle = sky; g.fillRect(0, 0, 1024, 512);

    /* 远山：两排锯齿，越远越暗 */
    for (let layer = 0; layer < 2; layer++) {
      const base = 360 + layer * 58, amp = 70 + layer * 34;
      g.beginPath(); g.moveTo(0, 512);
      for (let x = 0; x <= 1024; x += 16) {
        const n = U.hash2(x / 16, layer, seed);
        const y = base - n * amp - Math.sin(x * 0.012 + layer * 2) * 18;
        g.lineTo(x, y);
      }
      g.lineTo(1024, 512); g.closePath();
      g.fillStyle = layer === 0 ? "rgba(36,54,68,.62)" : "rgba(20,34,46,.92)";
      g.fill();
      /* 山脊上零零星星的窗口灯 */
      if (layer === 1) {
        for (let x = 8; x < 1024; x += 22) {
          const n = U.hash2(x, 9, seed);
          if (n > 0.86) {
            g.fillStyle = "rgba(120,230,170," + (0.18 + n * 0.25) + ")";
            g.fillRect(x, base - amp * U.hash2(x, 4, seed) - 30, 2, 3);
          }
        }
      }
    }
    /* 中景：竖着的机架 / 塔吊轮廓 */
    g.fillStyle = "rgba(10,16,22,.9)";
    for (let i = 0; i < 18; i++) {
      const x = U.hash2(i, 21, seed) * 1024;
      const w = 8 + U.hash2(i, 22, seed) * 22;
      const h = 90 + U.hash2(i, 23, seed) * 180;
      g.fillRect(x, 512 - h, w, h);
      g.fillStyle = "rgba(80,220,150,.10)";
      for (let j = 0; j < 4; j++) g.fillRect(x + 2, 512 - h + 8 + j * 14, w - 4, 2);
      g.fillStyle = "rgba(10,16,22,.9)";
    }
    /* 代码雨：细竖线 */
    for (let i = 0; i < 70; i++) {
      const x = U.hash2(i, 31, seed) * 1024;
      const y = U.hash2(i, 32, seed) * 420;
      const h = 10 + U.hash2(i, 33, seed) * 42;
      g.fillStyle = "rgba(90,220,160," + (0.05 + U.hash2(i, 34, seed) * 0.12) + ")";
      g.fillRect(x, y, 1, h);
    }
    return c;
  }

  function drawBackdrop(W) {
    if (W.mode !== "side") return;
    if (!bgCache || bgSeed !== W.seed) { bgCache = makeBackdrop(W.seed); bgSeed = W.seed; }
    const bw = bgCache.width;
    const off = -((cam.x * 0.12) % bw);
    const bh = Math.max(bgCache.height, view.h);
    const oy = -((cam.y * 0.05) % Math.max(1, bh - view.h)) * 0.4;
    ctx.globalAlpha = 0.9;
    for (let x = off - bw; x < view.w + bw; x += bw) ctx.drawImage(bgCache, x, oy, bw, bh);
    ctx.globalAlpha = 1;
    /* 近景飘落的日志行 */
    ctx.fillStyle = "rgba(120,235,180,.07)";
    for (let i = 0; i < 18; i++) {
      const sp = 10 + U.hash2(i, 41, W.seed) * 26;
      const x = (U.hash2(i, 42, W.seed) * view.w + time * sp * 0.7) % view.w;
      const y = (U.hash2(i, 43, W.seed) * view.h + time * sp) % view.h;
      ctx.fillRect(x, y, 1, 4 + U.hash2(i, 44, W.seed) * 8);
    }
  }

  /* ---------------- 落地尘土 ---------------- */
  function spawnDust(px, py) {
    for (let i = 0; i < 8; i++) {
      parts.push({
        x: px / TS + (Math.random() - 0.5) * 0.28,
        y: py / TS,
        vx: (Math.random() - 0.5) * 2.6,
        vy: -Math.random() * 1.5,
        life: 0.32 + Math.random() * 0.16,
        max: 0.48,
        s: 1.4 + Math.random() * 2.2
      });
    }
  }
  function updateParticles(dt) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const q = parts[i];
      q.life -= dt;
      if (q.life <= 0) { parts.splice(i, 1); continue; }
      q.x += q.vx * dt; q.y += q.vy * dt;
      q.vy += 4 * dt; q.vx *= 0.96;
    }
  }
  function drawParticles() {
    for (const q of parts) {
      const a = Math.max(0, q.life / q.max);
      ctx.globalAlpha = a * (q.round ? 0.9 : 0.45);
      ctx.fillStyle = q.c || "#8b7a5a";
      if (q.shape === "diamond") {
        ctx.save(); ctx.translate(q.x * TS, q.y * TS); ctx.rotate(q.rot || 0);
        ctx.fillRect(-q.s, -q.s * 0.62, q.s * 2, q.s * 1.24); ctx.restore();
      } else if (q.round) { ctx.beginPath(); ctx.arc(q.x * TS, q.y * TS, q.s, 0, Math.PI * 2); ctx.fill(); }
      else ctx.fillRect(q.x * TS, q.y * TS, q.s, q.s);
    }
    ctx.globalAlpha = 1;
  }

  /* ---------------- 地块 ----------------
   * 地形一律按本色画满，黑暗交给后面的整屏遮罩（drawFog）——
   * 逐格 alpha 会把光圈切成方块，灯一照就是一块一块的亮斑。 */
  function drawTiles(W, x0, y0, cols, rowsN) {
    for (let j = 0; j < rowsN; j++) for (let i = 0; i < cols; i++) {
      const x = x0 + i, y = y0 + j;
      if (!WORLD.inb(W, x, y)) { continue; }
      const raw = WORLD.tile(W, x, y);
      const rev = W.reveal[WORLD.idx(W, W.layer, x, y)] > 0;
      const shown = WORLD.look(W, x, y);
      if (shown === "_") continue;                 // 空气：什么都不画
      ctx.globalAlpha = 1;
      /* 横版是另一套地形画法：平面模式的「一格地砖」在这里是贴在玩家身上的，
         所以地面只画脚下的一条岩层切面，墙画成带层理的岩壁。两套绝不共用。 */
      if (W.mode === "side") paintTileSide(W, x, y, shown);
      else paintTile(W, x, y, shown, true);
      /* 被探针看穿的地块：画一圈红虚线，说明「真相和刚才看到的不一样」。
       * 注意不能拿 raw !== shown 判断 —— look() 在 reveal>0 时已经返回 raw 了，
       * 那样永远画不出来（以前的红虚线就是被这个条件吃掉的）。 */
      if (rev && TILES.lookOf(raw) !== raw) trickTile(W, x, y, raw, W.mode === "side");
    }
  }

  function paintTile(W, x, y, ch, live) {
    const px = x * TS, py = y * TS;
    const n = U.hash2(x, y, W.seed);
    switch (ch) {
      case "#": case "\"": case "w": {
        const base = 22 + Math.floor(n * 10);
        ctx.fillStyle = "rgb(" + (base + 11) + "," + (base + 7) + "," + (base + 2) + ")";
        ctx.fillRect(px, py, TS, TS);
        ctx.fillStyle = "rgba(0,0,0,.45)";
        ctx.fillRect(px, py + TS * 0.46, TS, 2);
        ctx.fillRect(px + TS * (n > 0.5 ? 0.3 : 0.62), py, 2, TS * 0.46);
        ctx.fillStyle = "rgba(150,180,140,.18)";
        for (let l = 0; l < 3; l++) {
          const ly = py + 4 + l * (TS - 8) / 3;
          ctx.fillRect(px + 3, ly, (TS - 8) * (0.35 + U.hash2(x, y * 3 + l, W.seed) * 0.6), 1.6);
        }
        /* 平台顶面高光 / 底部投影：横版里能一眼看出哪块能站 */
        if (!WORLD.solidAt(W, x, y - 1)) {
          ctx.fillStyle = "rgba(185,215,170,.22)";
          ctx.fillRect(px, py, TS, 2);
          ctx.fillStyle = "rgba(120,150,110,.10)";
          ctx.fillRect(px, py + 2, TS, 2);
        }
        if (!WORLD.solidAt(W, x, y + 1)) {
          ctx.fillStyle = "rgba(0,0,0,.42)";
          ctx.fillRect(px, py + TS - 3, TS, 3);
          ctx.fillStyle = "rgba(0,0,0,.18)";
          ctx.fillRect(px, py + TS - 7, TS, 4);
        }
        if (ch === "w") { ctx.strokeStyle = "rgba(255,220,120,.5)"; ctx.lineWidth = 2; ctx.strokeRect(px + 2, py + 2, TS - 4, TS - 4); }
        break;
      }
      case "~": case "&": {
        ctx.fillStyle = "#020306"; ctx.fillRect(px, py, TS, TS);
        const abyss = ctx.createLinearGradient(0, py, 0, py + TS);
        abyss.addColorStop(0, "rgba(80,40,110,.28)");
        abyss.addColorStop(0.5, "rgba(30,16,48,.10)");
        abyss.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = abyss; ctx.fillRect(px, py, TS, TS);
        ctx.strokeStyle = "rgba(100,78,58,.6)"; ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, py + 3); ctx.lineTo(px + TS * 0.4, py); ctx.lineTo(px + TS, py + 4);
        ctx.stroke();
        ctx.fillStyle = "rgba(150,100,200,.10)";
        ctx.fillRect(px + TS * 0.2, py + TS * 0.55, TS * 0.6, 2);
        break;
      }
      case "+": {
        ctx.fillStyle = "#05070a"; ctx.fillRect(px, py, TS, TS);
        const gy = py + TS * 0.12, gh = Math.max(4, TS * 0.16);
        ctx.fillStyle = "#241f14";
        ctx.fillRect(px + 2, gy + gh, 3, TS * 0.72);
        ctx.fillRect(px + TS - 5, gy + gh, 3, TS * 0.72);
        ctx.fillStyle = "#4a4030"; ctx.fillRect(px, gy, TS, gh);
        ctx.fillStyle = "rgba(255,230,150,.4)"; ctx.fillRect(px, gy, TS, 2);
        ctx.fillStyle = "rgba(0,0,0,.4)"; ctx.fillRect(px, gy + gh - 2, TS, 2);
        break;
      }
      case "x": {
        floor(W, x, px, py, n);
        ctx.save();
        ctx.fillStyle = "#9fd8ff"; ctx.globalAlpha *= 0.75;
        for (let i2 = 0; i2 < 5; i2++) {
          const gx = px + TS * U.hash2(x + i2, y, 7), gy = py + TS * U.hash2(x, y + i2, 11);
          ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(gx + 5, gy + 3); ctx.lineTo(gx + 2, gy + 7); ctx.closePath(); ctx.fill();
        }
        ctx.restore();
        break;
      }
      case "l": {
        floor(W, x, px, py, n);
        ctx.fillStyle = "#10161c"; ctx.fillRect(px + TS * 0.15, py + TS * 0.1, TS * 0.7, TS * 0.6);
        const glow = 0.55 + 0.35 * Math.sin(time * 2 + x);
        ctx.fillStyle = "rgba(120,255,170," + glow + ")";
        ctx.fillRect(px + TS * 0.19, py + TS * 0.14, TS * 0.62, TS * 0.52);
        ctx.fillStyle = "rgba(0,40,20,.8)";
        for (let l = 0; l < 4; l++) ctx.fillRect(px + TS * 0.23, py + TS * (0.2 + l * 0.11), TS * 0.5 * U.hash2(x, y + l, 3), 2);
        ctx.fillStyle = "#10161c"; ctx.fillRect(px + TS * 0.4, py + TS * 0.7, TS * 0.2, TS * 0.2);
        break;
      }
      case "t": {
        floor(W, x, px, py, n);
        const d = W.dyn[WORLD.keyOf(W.layer, x, y)];
        ctx.strokeStyle = "rgba(255,180,60,.85)"; ctx.lineWidth = 2;
        ctx.strokeRect(px + 2, py + 2, TS - 4, TS - 4);
        ctx.fillStyle = "rgba(255,180,60,.9)"; ctx.font = Math.floor(TS * 0.3) + "px monospace";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("TODO", px + TS / 2, py + TS / 2);
        if (d && d.todoT != null) {
          ctx.fillStyle = "rgba(255,60,40,.9)";
          ctx.fillRect(px + 3, py + TS - 6, (TS - 6) * (1 - d.todoT / (2.5 * WORLD.STEP_HZ)), 3);
        }
        break;
      }
      case "s": {
        floor(W, x, px, py, n);
        ctx.strokeStyle = "rgba(220,220,220,.5)"; ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(px + 4, py + TS * 0.3); ctx.lineTo(px + TS * 0.5, py + TS * 0.55); ctx.lineTo(px + TS - 5, py + TS * 0.35);
        ctx.moveTo(px + TS * 0.45, py + 4); ctx.lineTo(px + TS * 0.5, py + TS * 0.55); ctx.lineTo(px + TS * 0.35, py + TS - 4);
        ctx.stroke();
        break;
      }
      case "d": {
        floor(W, x, px, py, n);
        const no = W.deps.findIndex(s => s.x === x && s.y === y) + 1;
        const done = W.dyn[WORLD.keyOf(W.layer, x, y)] && W.dyn[WORLD.keyOf(W.layer, x, y)].depHit;
        ctx.strokeStyle = done ? "rgba(120,255,160,.9)" : "rgba(140,190,255,.8)";
        ctx.lineWidth = 2; ctx.beginPath();
        ctx.arc(px + TS / 2, py + TS / 2, TS * 0.3, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = done ? "#8effb6" : "#9cc8ff"; ctx.font = "bold " + Math.floor(TS * 0.36) + "px monospace";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("" + no, px + TS / 2, py + TS / 2 + 1);
        break;
      }
      case "b": {
        floor(W, x, px, py, n);
        let dir = "e";
        for (const s of W.belts) if (s.x === x && s.y === y) dir = s.dir;
        ctx.fillStyle = "rgba(255,210,90,.75)";
        const cx2 = px + TS / 2, cy2 = py + TS / 2, a = { e: 0, s: Math.PI / 2, w: Math.PI, n: -Math.PI / 2 }[dir];
        ctx.save(); ctx.translate(cx2, cy2); ctx.rotate(a);
        ctx.beginPath(); ctx.moveTo(-TS * 0.22, -TS * 0.16); ctx.lineTo(TS * 0.2, 0); ctx.lineTo(-TS * 0.22, TS * 0.16); ctx.closePath(); ctx.fill();
        ctx.restore();
        break;
      }
      case "j": {
        floor(W, x, px, py, n);
        ctx.fillStyle = "rgba(120,255,220,.8)";
        ctx.fillRect(px + 4, py + TS - 8, TS - 8, 4);
        ctx.beginPath(); ctx.moveTo(px + TS / 2 - 7, py + TS - 14); ctx.lineTo(px + TS / 2, py + TS * 0.35); ctx.lineTo(px + TS / 2 + 7, py + TS - 14); ctx.closePath(); ctx.fill();
        break;
      }
      case "m": {
        floor(W, x, px, py, n);
        ctx.fillStyle = "rgba(190,110,255,.85)";
        ctx.beginPath(); ctx.arc(px + TS / 2, py + TS / 2, TS * 0.22, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case "g": case "C": {
        floor(W, x, px, py, n);
        ctx.strokeStyle = ch === "g" ? "rgba(160,200,255,.8)" : "rgba(255,90,70,.85)";
        ctx.lineWidth = 2; ctx.strokeRect(px + 6, py + 6, TS - 12, TS - 12);
        break;
      }
      case "o": {
        floor(W, x, px, py, n);
        break;
      }
      case "!": {
        /* 假 PR：由 prMark 画成和 PR 一模一样 */
        floor(W, x, px, py, n);
        break;
      }
      default:
        floor(W, x, px, py, n);
    }
  }

  /* ================= 横版地形（和俯视完全两套） =================
   * 俯视的「一格地砖」在横版里会直接糊在玩家身上：横版的地面其实是脚下那条岩层切面，
   * 墙是带层理、断口和露头高光的岩壁。这里全部重画，不共用 floor() 的配色与形状。
   * 地形仍然按本色画满，黑暗交给后面的整屏遮罩。 */

  /** 脚下那条岩层切面：贴在格子**底部**，不是一格实心砖 */
  function sideStrip(px, py, n, accent) {
    const h = Math.max(3, Math.round(TS * 0.10));
    const top = py + TS - h;
    ctx.fillStyle = "#08110e";
    ctx.fillRect(px, top, TS, h);
    ctx.fillStyle = "rgba(124,243,176,.16)";
    ctx.fillRect(px, top, TS, 1.5);
    ctx.fillStyle = "rgba(0,0,0,.4)";
    ctx.fillRect(px, py + TS - 2, TS, 2);
    /* 支撑梁 / 垂下来的线：让地面有厚度，而不是贴图 */
    if (n > 0.70) {
      ctx.fillStyle = "rgba(96,150,128,.14)";
      ctx.fillRect(px + TS * (0.18 + n * 0.32), top + 2, 2, h + 1);
    }
    if (n < 0.18) {
      ctx.fillStyle = "rgba(255,198,110,.12)";
      ctx.fillRect(px + TS * 0.5, top - 2, TS * 0.28, 1.5);
    }
    if (accent) {
      ctx.fillStyle = accent;
      ctx.fillRect(px, top, TS, 1.5);
    }
  }

  /** 岩壁：层理 + 露头高光 + 断口，只有露出来的面才亮 */
  function sideRock(W, x, y, px, py, n) {
    const up = WORLD.solidAt(W, x, y - 1);
    const lf = WORLD.solidAt(W, x - 1, y);
    const rt = WORLD.solidAt(W, x + 1, y);
    const dn = WORLD.solidAt(W, x, y + 1);
    const enclosed = up && lf && rt && dn;
    const g = 11 + Math.floor(n * 9);
    ctx.fillStyle = "rgb(" + Math.max(0, g - 2) + "," + (g + 6) + "," + (g + 3) + ")";
    ctx.fillRect(px, py, TS, TS);
    if (enclosed) {
      /* 被四面岩层包住的填充块：低对比，别抢走廊的视觉 */
      if (n > 0.86) {
        ctx.fillStyle = "rgba(120,220,170,.04)";
        ctx.fillRect(px + TS * 0.2, py + TS * 0.4, TS * 0.4, 1);
      }
      return;
    }
    /* 沉积层理：三条不等宽的横纹 */
    for (let k = 0; k < 3; k++) {
      const yy = py + TS * (0.18 + k * 0.27) + (n - 0.5) * 5;
      const ww = TS * (0.35 + U.hash2(x, y * 7 + k, W.seed) * 0.6);
      ctx.fillStyle = "rgba(" + (32 + k * 12) + "," + (66 + k * 14) + "," + (56 + k * 10) + ",.26)";
      ctx.fillRect(px + TS - ww - 2, yy, ww, 1.3);
    }
    /* 零星的数据碎屑（琥珀 / 青绿） */
    for (let k = 0; k < 2; k++) {
      const hx = U.hash2(x * 3 + k, y, W.seed), hy = U.hash2(x, y * 5 + k, W.seed + 3);
      ctx.fillStyle = k ? "rgba(124,243,176,.20)" : "rgba(255,188,96,.18)";
      ctx.fillRect(px + 3 + hx * (TS - 8), py + 3 + hy * (TS - 8), 2, 2);
    }
    if (!up) {                                  // 露头：平台顶面
      ctx.fillStyle = "rgba(124,243,176,.34)";
      ctx.fillRect(px, py, TS, 2);
      ctx.fillStyle = "rgba(180,255,220,.10)";
      ctx.fillRect(px, py + 2, TS, 2);
      if (n > 0.58) {                           // 岩缝里的一撮 // 草
        ctx.fillStyle = "rgba(124,243,176,.22)";
        ctx.fillRect(px + TS * (0.2 + n * 0.5), py - 2, 1.5, 3);
      }
    }
    if (!lf) { ctx.fillStyle = "rgba(0,0,0,.34)"; ctx.fillRect(px, py, 2, TS); }
    if (!rt) { ctx.fillStyle = "rgba(0,0,0,.24)"; ctx.fillRect(px + TS - 2, py, 2, TS); }
    if (!dn) { ctx.fillStyle = "rgba(0,0,0,.5)"; ctx.fillRect(px, py + TS - 3, TS, 3); }
    if (n > 0.78) {                             // 断口
      ctx.strokeStyle = "rgba(0,0,0,.4)"; ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px + TS * 0.62, py + 4);
      ctx.lineTo(px + TS * 0.55, py + TS * 0.4);
      ctx.lineTo(px + TS * 0.7, py + TS * 0.7);
      ctx.stroke();
    }
  }

  /** 单向平台：一根架在顶部的金属梁 + 吊索 */
  function sideOneway(W, x, y, px, py) {
    const h = Math.max(4, TS * 0.14);
    ctx.fillStyle = "#0a120f";
    ctx.fillRect(px, py, TS, TS);
    ctx.fillStyle = "rgba(36,52,44,.7)";
    ctx.fillRect(px, py, TS, h);
    ctx.fillStyle = "rgba(190,230,200,.38)";
    ctx.fillRect(px, py, TS, 2);
    ctx.fillStyle = "rgba(0,0,0,.4)";
    ctx.fillRect(px, py + h - 2, TS, 2);
    ctx.strokeStyle = "rgba(120,150,130,.35)"; ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px + TS * 0.2, py + h); ctx.lineTo(px + TS * 0.28, py + TS * 0.8);
    ctx.moveTo(px + TS * 0.8, py + h); ctx.lineTo(px + TS * 0.72, py + TS * 0.8);
    ctx.stroke();
    if (WORLD.solidAt(W, x, y - 1)) {
      ctx.strokeStyle = "rgba(120,150,130,.25)";
      ctx.beginPath();
      ctx.moveTo(px + TS * 0.25, py); ctx.lineTo(px + TS * 0.25, py - TS * 0.4);
      ctx.moveTo(px + TS * 0.75, py); ctx.lineTo(px + TS * 0.75, py - TS * 0.4);
      ctx.stroke();
    }
  }

  function sideLamp(px, py, n) {
    const cx = px + TS * 0.5, cy = py + TS * 0.42;
    ctx.strokeStyle = "rgba(90,120,100,.5)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx, py + 2); ctx.lineTo(cx, cy - TS * 0.14); ctx.stroke();
    ctx.fillStyle = "#101a15";
    ctx.fillRect(cx - TS * 0.18, cy - TS * 0.12, TS * 0.36, TS * 0.3);
    const glow = 0.55 + 0.3 * Math.sin(time * 2 + n * 7);
    ctx.fillStyle = "rgba(120,255,170," + glow + ")";
    ctx.fillRect(cx - TS * 0.13, cy - TS * 0.08, TS * 0.26, TS * 0.22);
    ctx.fillStyle = "rgba(0,40,20,.8)";
    for (let l = 0; l < 3; l++) ctx.fillRect(cx - TS * 0.1, cy - TS * 0.04 + l * 4, TS * (0.08 + n * 0.12), 1.5);
  }

  function sideTodo(W, x, y, px, py, n) {
    const d = W.dyn[WORLD.keyOf(W.layer, x, y)];
    ctx.strokeStyle = "rgba(255,180,60,.85)"; ctx.lineWidth = 2;
    ctx.strokeRect(px + 2, py + TS * 0.28, TS - 4, TS * 0.5);
    if (d && d.todoT != null) {
      ctx.fillStyle = "rgba(255,70,50,.9)";
      ctx.fillRect(px + 3, py + TS * 0.78, (TS - 6) * (1 - d.todoT / (2.5 * WORLD.STEP_HZ)), 3);
    }
  }

  function sideCrumble(px, py) {
    ctx.strokeStyle = "rgba(220,220,220,.55)"; ctx.lineWidth = 1.4;
    const py2 = py + TS * 0.3;
    ctx.beginPath();
    ctx.moveTo(px + 4, py2); ctx.lineTo(px + TS * 0.45, py2 + TS * 0.2);
    ctx.lineTo(px + TS - 5, py2 + TS * 0.06);
    ctx.moveTo(px + TS * 0.4, py2 - 2); ctx.lineTo(px + TS * 0.47, py2 + TS * 0.28);
    ctx.lineTo(px + TS * 0.34, py2 + TS * 0.42);
    ctx.stroke();
  }

  /** 横版地块总入口。ch = 「玩家看到的地块字符」（假墙 / 假地板 / TODO 未探明时都是伪装） */
  function paintTileSide(W, x, y, ch) {
    const px = x * TS, py = y * TS;
    const n = U.hash2(x, y, W.seed);
    switch (ch) {
      case "#": case "w": {
        if (ch === "w") {
          /* 移动代码块的轨道：不是墙，实体在 world.movers 里 */
          sideStrip(px, py, n);
          ctx.fillStyle = "rgba(255,212,121,.5)";
          ctx.fillRect(px, py + TS * 0.42, TS, 2);
          ctx.fillStyle = "rgba(255,212,121,.18)";
          for (let k = 0; k < 3; k++) ctx.fillRect(px + TS * (0.15 + k * 0.3), py + TS * 0.36, 4, 1);
          break;
        }
        sideRock(W, x, y, px, py, n);
        break;
      }
      case "\"": sideRock(W, x, y, px, py, n); break;
      case ".": {
        sideStrip(px, py, n);
        if (n > 0.8) {
          ctx.fillStyle = "rgba(120,160,120,.16)";
          ctx.font = Math.floor(TS * 0.22) + "px monospace";
          ctx.textAlign = "left"; ctx.textBaseline = "top";
          ctx.fillText("//", px + TS * 0.3, py + TS * 0.2);
        }
        break;
      }
      case "_": break;
      /* 深坑 / 假地板（横版）= 空白：地板缺口就是「没有地板」，留空让岩层切面自然断开，
         玩家直直掉下去、出地图才死；断口阴影由相邻岩石的 sideRock 自动画。 */
      case "~": case "&": break;
      case "+": sideOneway(W, x, y, px, py); break;
      case "l": sideStrip(px, py, n); sideLamp(px, py, n); break;
      case "@": {
        sideStrip(px, py, n, "rgba(124,243,176,.55)");
        ctx.fillStyle = "rgba(124,243,176,.35)";
        ctx.font = "bold " + Math.floor(TS * 0.24) + "px monospace";
        ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        ctx.fillText(">_", px + TS / 2, py + TS - 6);
        break;
      }
      case "o": {
        sideStrip(px, py, n, "rgba(124,243,176,.5)");
        ctx.strokeStyle = "rgba(124,243,176,.55)"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(px + TS / 2, py + TS - 8, TS * 0.16, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      case "P": case "!": sideStrip(px, py, n); break;
      case "x": {
        /* 玻璃渣 = 坐在地板线上的一排朝上尖刺：横版是「踩上去扎死」，不是「掉进去」 */
        sideStrip(px, py, n);
        const h = Math.max(3, Math.round(TS * 0.10)), base = py + TS - h;
        ctx.fillStyle = "rgba(159,216,255,.8)";
        for (let i2 = 0; i2 < 4; i2++) {
          const sx = px + TS * (0.10 + i2 * 0.22), sw = TS * 0.16;
          ctx.beginPath();
          ctx.moveTo(sx, base);
          ctx.lineTo(sx + sw / 2, base - TS * (0.26 + 0.08 * U.hash2(x + i2, y, 7)));
          ctx.lineTo(sx + sw, base);
          ctx.closePath(); ctx.fill();
        }
        break;
      }
      case "t": sideStrip(px, py, n); sideTodo(W, x, y, px, py, n); break;
      case "s": sideStrip(px, py, n); sideCrumble(px, py); break;
      case "d": {
        sideStrip(px, py, n);
        const no = W.deps.findIndex(s => s.x === x && s.y === y) + 1;
        const done = W.dyn[WORLD.keyOf(W.layer, x, y)] && W.dyn[WORLD.keyOf(W.layer, x, y)].depHit;
        ctx.strokeStyle = done ? "rgba(120,255,160,.9)" : "rgba(140,190,255,.8)";
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(px + TS / 2, py + TS * 0.62, TS * 0.2, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = done ? "#8effb6" : "#9cc8ff";
        ctx.font = "bold " + Math.floor(TS * 0.24) + "px monospace";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("" + no, px + TS / 2, py + TS * 0.62);
        break;
      }
      case "b": {
        sideStrip(px, py, n);
        let dir = "e";
        for (const s of W.belts) if (s.x === x && s.y === y) dir = s.dir;
        const a = { e: 0, s: Math.PI / 2, w: Math.PI, n: -Math.PI / 2 }[dir];
        ctx.save(); ctx.translate(px + TS / 2, py + TS * 0.55); ctx.rotate(a);
        ctx.fillStyle = "rgba(255,210,90,.7)";
        ctx.beginPath(); ctx.moveTo(-TS * 0.18, -TS * 0.12); ctx.lineTo(TS * 0.16, 0); ctx.lineTo(-TS * 0.18, TS * 0.12); ctx.closePath(); ctx.fill();
        ctx.restore();
        break;
      }
      case "j": {
        sideStrip(px, py, n);
        ctx.strokeStyle = "rgba(120,255,220,.8)"; ctx.lineWidth = 2;
        ctx.beginPath();
        for (let k = 0; k < 3; k++) { ctx.moveTo(px + TS * 0.3, py + TS * (0.72 - k * 0.08)); ctx.lineTo(px + TS * 0.7, py + TS * (0.7 - k * 0.08)); }
        ctx.stroke();
        ctx.fillStyle = "rgba(120,255,220,.8)";
        ctx.fillRect(px + TS * 0.26, py + TS * 0.5, TS * 0.48, 3);
        break;
      }
      case "m": {
        sideStrip(px, py, n);
        const g = ctx.createRadialGradient(px + TS / 2, py + TS * 0.82, 1, px + TS / 2, py + TS * 0.82, TS * 0.4);
        g.addColorStop(0, "rgba(190,110,255,.55)"); g.addColorStop(1, "rgba(120,40,180,0)");
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.ellipse(px + TS / 2, py + TS * 0.82, TS * 0.4, TS * 0.12, 0, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case "g": case "C": {
        sideStrip(px, py, n, ch === "C" ? "rgba(255,90,70,.7)" : "rgba(160,200,255,.6)");
        break;
      }
      default: sideStrip(px, py, n);
    }
  }

  function floor(W, x, px, py, n) {
    const g = 22 + Math.floor(n * 8);
    ctx.fillStyle = "rgb(" + (g + 4) + "," + (g + 2) + "," + g + ")";
    ctx.fillRect(px, py, TS, TS);
    ctx.fillStyle = "rgba(255,255,255,.022)";
    ctx.fillRect(px, py, TS, 1);
    ctx.fillStyle = "rgba(0,0,0,.28)";
    ctx.fillRect(px, py + TS - 1, TS, 1);
    if (n > 0.82) {
      ctx.fillStyle = "rgba(150,120,90,.18)";
      ctx.fillRect(px + TS * 0.2, py + TS * 0.4, TS * 0.5, 2);
    }
    if (n < 0.12) {
      ctx.fillStyle = "rgba(120,160,120,.14)";
      ctx.font = Math.floor(TS * 0.3) + "px monospace";
      ctx.textAlign = "left";
      ctx.fillText("//", px + TS * 0.25, py + TS * 0.6);
    }
  }

  function trickTile(W, x, y, raw, side) {
    const px = x * TS, py = y * TS;
    ctx.strokeStyle = "rgba(255,80,80,.9)"; ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(px + 2, py + 2, TS - 4, TS - 4);
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(255,120,120,.95)"; ctx.font = "bold " + Math.floor(TS * 0.3) + "px monospace";
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    const label = { "&": "空", "\"": "通", "t": "TODO", "s": "脆", "d": "序", "b": "带", "j": "跳", "m": "漏", "!": "假 PR", "g": "桩", "C": "CI" }[raw] || raw;
    ctx.fillText(label, px + TS / 2, side ? py + TS * 0.06 : py + 2);
  }

  function commitMark(W, x, y, b) {
    const px = x * TS, py = y * TS;
    const beacon = b < 1;
    const side = W.mode === "side";
    const cx = px + TS / 2;
    const cy = side ? py + TS - Math.max(5, TS * 0.1) : py + TS / 2;
    /* 横版：从脚下岩层升起来的一束光，和平面模式的圆点标记区分开 */
    if (side) {
      ctx.globalAlpha = beacon ? 0.12 + 0.05 * Math.sin(time * 3) : 0.22 + 0.06 * Math.sin(time * 3);
      const grd = ctx.createLinearGradient(0, cy - TS * 6, 0, cy);
      grd.addColorStop(0, "rgba(124,243,176,0)");
      grd.addColorStop(1, beacon ? "rgba(80,120,100,.55)" : "rgba(124,243,176,.6)");
      ctx.fillStyle = grd;
      ctx.fillRect(cx - TS * 0.38, cy - TS * 6, TS * 0.76, TS * 6);
    }
    ctx.globalAlpha = beacon ? 0.5 + 0.15 * Math.sin(time * 3) : 1;
    ctx.strokeStyle = beacon ? "#4a6b5a" : "#7cf3b0";
    ctx.fillStyle = beacon ? "#3d5a4c" : "#7cf3b0";
    ctx.lineWidth = Math.max(2, TS * 0.06);
    ctx.beginPath(); ctx.arc(cx, cy, TS * 0.15, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - TS * 0.4, cy); ctx.lineTo(cx - TS * 0.18, cy);
    ctx.moveTo(cx + TS * 0.18, cy); ctx.lineTo(cx + TS * 0.4, cy);
    ctx.stroke();
    if (!beacon) {
      ctx.font = "bold " + Math.floor(TS * 0.26) + "px monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "top";
      ctx.fillText("commit", cx, side ? cy - TS * 0.55 : py + TS * 0.66);
    }
    ctx.globalAlpha = 1;
  }

  function prMark(W, x, y, b) {
    const px = x * TS, py = y * TS;
    const isFake = WORLD.tile(W, x, y) === "!" && W.reveal[WORLD.idx(W, W.layer, x, y)] > 0;
    const open = W.prReady && !isFake;
    const side = W.mode === "side";
    const cx = px + TS / 2, base = py + TS;
    if (side) {
      /* 横版：一道立在地上的门框，底边贴着岩层 */
      ctx.save();
      ctx.globalAlpha = b >= 1 ? 1 : 0.55;
      ctx.strokeStyle = open ? "#63e08f" : (b >= 1 ? "#5a6673" : "#2b333c");
      ctx.fillStyle = open ? "rgba(99,224,143,.12)" : "rgba(90,102,115,.10)";
      ctx.lineWidth = Math.max(3, TS * 0.08);
      ctx.fillRect(px + TS * 0.12, py + TS * 0.18, TS * 0.76, TS * 0.82);
      ctx.beginPath();
      ctx.moveTo(px + TS * 0.12, base); ctx.lineTo(px + TS * 0.12, py + TS * 0.16);
      ctx.lineTo(px + TS * 0.88, py + TS * 0.16); ctx.lineTo(px + TS * 0.88, base);
      ctx.stroke();
      ctx.restore();
      const s = TS * 0.46 / 24;
      ctx.save();
      ctx.translate(cx - TS * 0.23, py + TS * 0.4);
      ctx.scale(s, s);
      ctx.globalAlpha = b >= 1 ? 1 : 0.55;
      if (open) {
        const pulse = 0.6 + 0.4 * Math.sin(time * 4);
        ctx.shadowColor = "rgba(90,220,140,.9)"; ctx.shadowBlur = 14 * pulse;
        ctx.fillStyle = "#63e08f";
      } else ctx.fillStyle = b >= 1 ? "#5a6673" : "#2b333c";
      for (const p of TILES.icon("pr")) ctx.fill(p);
      ctx.restore();
    } else {
      ctx.save();
      ctx.translate(px + TS * 0.12, py + TS * 0.12);
      const s = TS * 0.76 / 24;
      ctx.scale(s, s);
      ctx.globalAlpha = b >= 1 ? 1 : 0.55;
      if (open) {
        const pulse = 0.6 + 0.4 * Math.sin(time * 4);
        ctx.shadowColor = "rgba(90,220,140,.9)"; ctx.shadowBlur = 14 * pulse;
        ctx.fillStyle = "#63e08f";
      } else {
        ctx.fillStyle = b >= 1 ? "#5a6673" : "#2b333c";
      }
      for (const p of TILES.icon("pr")) ctx.fill(p);
      ctx.restore();
    }
    if (open) {
      ctx.globalAlpha = 0.18 + 0.1 * Math.sin(time * 3);
      const grd = ctx.createLinearGradient(px, py - TS * 6, px, py + TS);
      grd.addColorStop(0, "rgba(99,224,143,0)"); grd.addColorStop(1, "rgba(99,224,143,.7)");
      ctx.fillStyle = grd;
      ctx.fillRect(px + TS * 0.15, py - TS * 6, TS * 0.7, TS * 6);
      ctx.globalAlpha = 1;
    }
    if (b < 1) {
      ctx.globalAlpha = 0.8;
      ctx.font = "bold " + Math.floor(TS * 0.24) + "px monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "top";
      ctx.fillStyle = open ? "#63e08f" : "#5a6673";
      ctx.fillText(open ? "PR" : "PR?", cx, side ? py + TS * 0.02 : py + TS * 0.72);
      ctx.globalAlpha = 1;
    }
  }

  /* ---------------- 实体 ---------------- */
  function smooth(id, tx, ty, dt) {
    let m = memo[id];
    if (!m) { m = memo[id] = { x: tx, y: ty }; }
    const k2 = Math.min(1, dt * 14);
    m.x += (tx - m.x) * k2; m.y += (ty - m.y) * k2;
    return m;
  }

  /** 甲虫与移动代码块都画在黑暗遮罩**之下**（受光照/黑暗约束）。
   *  海森堡虫例外：它「只在黑暗里显形」，画在遮罩之上（drawHeisen）。 */
  function drawEntities(W) {
    for (const b of W.bugs) { if (BUGS.get(b.kind).invisible) continue; drawBug(W, b, 1); }
    drawMovers(W);
  }

  /** 海森堡虫：观测决定它存不存在。黑暗里半透明闪烁显形；被光照到（观测）当场卡住、
   *  卡住时实画（这才修得掉）；光照里没被卡住时反而看不见。画在黑暗遮罩之上。 */
  function drawHeisen(W) {
    for (const b of W.bugs) {
      if (!BUGS.get(b.kind).invisible) continue;
      /* 被观测（光照到）即实画：frozen 刷新有一 tick 间隙，用 observed 补齐，避免光圈里闪断 */
      if (b.frozen > 0 || WORLD.observed(W, b.x, b.y)) { drawBug(W, b, 1); continue; }
      if (WORLD.brightness(W, b.x, b.y) > 0) continue;   // 光里没被观测不显形
      drawBug(W, b, 0.55 + 0.25 * Math.sin(time * 9));
    }
  }

  /** 移动代码块默认隐藏：只有 console.log 探针扫到（reveal 窗口内）才画，
   *  且画在黑暗层之下 —— 没被探针照亮的地方仍被黑暗盖住。显形时连带下一格红色虚线预警。 */
  function drawMovers(W) {
    for (const m of W.movers) {
      if (!(W.reveal[WORLD.idx(W, W.layer, m.x, m.y)] > 0)) continue;
      drawMover(W, m);
    }
  }

  /** 移动块下一步要占的格（与 world.js 的移动 / 折返逻辑一致）；折返那 tick 返回 null。 */
  function moverNext(W, m) {
    let nx = m.x, ny = m.y;
    if (m.axis === "x") nx += m.dir * m.step; else ny += m.dir * m.step;
    if (Math.abs((m.axis === "x" ? nx : ny) - (m.axis === "x" ? m.ox : m.oy)) >= m.span) return null;
    return [nx, ny];
  }

  function drawMover(W, m) {
    const cx = (m.x + 0.5) * TS, cy = (m.y + 0.5) * TS;
    const half = TS * 0.42;
    /* 下一格预警：红色虚线框 + 方向箭头，提前告诉玩家这块要压去哪 */
    const nxt = moverNext(W, m);
    if (nxt) {
      const nx = (nxt[0] + 0.5) * TS, ny = (nxt[1] + 0.5) * TS;
      ctx.save();
      ctx.strokeStyle = "rgba(217,58,43,.75)";
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(nx - half, ny - half, half * 2, half * 2);
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(217,58,43,.85)";
      ctx.beginPath();
      const ax = m.axis === "x" ? m.dir : 0, ay = m.axis === "y" ? m.dir : 0;
      ctx.moveTo(nx + ax * half * 0.5, ny + ay * half * 0.5);
      ctx.lineTo(nx - ax * half * 0.2 - ay * half * 0.25, ny - ay * half * 0.2 - ax * half * 0.25);
      ctx.lineTo(nx - ax * half * 0.2 + ay * half * 0.25, ny - ay * half * 0.2 + ax * half * 0.25);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    /* 实体：一块带代码括号的金属 slab；仅在探针 reveal 窗口内被调用（见 drawMovers） */
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = "#3a4652";
    ctx.strokeStyle = "#7d8fa3";
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-half, -half, half * 2, half * 2, 4); else ctx.rect(-half, -half, half * 2, half * 2);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#cfe9ff";
    ctx.font = "bold " + Math.floor(TS * 0.34) + "px monospace";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("{ }", 0, 1);
    ctx.restore();
  }

  /** 甲虫画在哪：世界推进的连续位置 sx/sy（没有就退回格坐标），中心 = 格坐标 + 0.5 */
  function bugCX(b) { return ((b.sx != null ? b.sx : b.x) + 0.5) * TS; }
  function bugCY(b) { return ((b.sy != null ? b.sy : b.y) + 0.5) * TS; }

  function drawBug(W, b, alpha) {
    const px = bugCX(b), py = bugCY(b);
    const k = BUGS.get(b.kind);
    const size = TS * (b.kind === "boss" ? 0.46 : b.kind === "egg" ? 0.22 : 0.32);
    ctx.save();
    ctx.globalAlpha = alpha;
    const col = { docile: "#8f6a3a", walk: "#9c7b3f", chase: "#b0483f", legacy: "#6f5aa0",
                  breeder: "#3f8f6a", egg: "#cfd6dd", jumper: "#3fa0b0", heisen: "#c06ad0",
                  crawler: "#7a8f3f", timer: "#d9a13a", boss: "#5d3a2a" }[b.kind] || "#9c7b3f";
    const wig = Math.sin(time * 12 + b.id) * 0.12;
    ctx.translate(px, py);
    if ((b.dx || 0) < 0) ctx.scale(-1, 1);
    if (b.kind === "egg") {
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.ellipse(0, 0, size * 0.7, size, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,.5)"; ctx.lineWidth = 1.5;
      const left = Math.max(0, b.cd / (BUGS.KINDS.egg.hatch * WORLD.STEP_HZ));
      ctx.beginPath(); ctx.moveTo(-size * 0.4, -size * 0.2); ctx.lineTo(0, 0); ctx.lineTo(size * 0.3, -size * 0.4); ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,.5)";
      ctx.fillRect(-size, size + 3, size * 2 * left, 2);
    } else {
      /* 腿 */
      ctx.strokeStyle = "rgba(20,14,8,.9)"; ctx.lineWidth = Math.max(1.5, TS * 0.04);
      for (let i = -1; i <= 1; i++) {
        const ly = i * size * 0.5;
        ctx.beginPath();
        ctx.moveTo(-size * 0.2, ly); ctx.lineTo(-size * 1.05, ly + size * (0.5 + wig));
        ctx.moveTo(size * 0.2, ly); ctx.lineTo(size * 1.05, ly + size * (0.5 - wig));
        ctx.stroke();
      }
      /* 身体 */
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.ellipse(0, 0, size * 0.82, size, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "rgba(0,0,0,.35)";
      ctx.beginPath(); ctx.ellipse(0, 0, size * 0.2, size * 0.95, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,.22)";
      ctx.beginPath(); ctx.ellipse(-size * 0.35, -size * 0.3, size * 0.2, size * 0.14, -0.4, 0, Math.PI * 2); ctx.fill();
      /* 头 + 触须 */
      ctx.fillStyle = "#1b120a";
      ctx.beginPath(); ctx.arc(size * 0.02, -size * 0.95, size * 0.34, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#1b120a"; ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-size * 0.1, -size * 1.1); ctx.lineTo(-size * 0.5, -size * 1.6);
      ctx.moveTo(size * 0.1, -size * 1.1); ctx.lineTo(size * 0.5, -size * 1.6);
      ctx.stroke();
    }
    /* 状态标记 */
    if (b.tested) {
      ctx.strokeStyle = "#7cf3b0"; ctx.lineWidth = 2.5;
      ctx.strokeRect(-size * 1.15, -size * 1.15, size * 2.3, size * 2.3);
      ctx.fillStyle = "#7cf3b0"; ctx.font = "bold " + Math.floor(TS * 0.24) + "px monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "top";
      ctx.fillText("[K]", 0, size * 1.2);
    }
    if (b.stun > 0) {
      ctx.fillStyle = "#fff2a8";
      for (let i = 0; i < 3; i++) {
        const a = time * 6 + i * 2.1;
        ctx.beginPath(); ctx.arc(Math.cos(a) * size * 1.2, -size * 1.3 + Math.sin(a) * 3, 2.2, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (b.fuse != null && b.kind === "timer") {
      ctx.fillStyle = b.fuse < 5 * WORLD.STEP_HZ ? "#ff5a4a" : "#ffe08a";
      ctx.font = "bold " + Math.floor(TS * 0.34) + "px monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(Math.ceil(b.fuse / WORLD.STEP_HZ) + "", 0, -size * 1.5);
    }
    if (b.kind === "boss") {
      for (let i = 0; i < 3; i++) {
        const bx = -size + i * size * 0.8, by = -size * 1.7;
        ctx.fillStyle = "rgba(255,255,255,.18)";
        ctx.fillRect(bx, by, size * 0.6, 5);
        const part = Math.max(0, Math.min(1, b.hp - i));
        if (part > 0) {
          ctx.fillStyle = "#ff6a5a";
          ctx.fillRect(bx, by, size * 0.6 * part, 5);
        }
      }
    }
    ctx.restore();
  }

  function drawPlayer(W, dt) {
    const p = W.player;
    /* 玩家已经是连续坐标，不需要再插值 */
    const px = p.x * TS, py = p.y * TS;
    const down = W.gravity > 0 ? 1 : -1;
    const r = TS * 0.37;

    /* 落地反馈：压扁、尘土、轻震屏 */
    if (!prevGrounded && p.grounded) {
      landK = 1;
      spawnDust(px, py + down * P_S * TS);
      kick(2.2);
    }
    prevGrounded = p.grounded;

    const speed = Math.abs(p.vx);
    runPhase += (p.grounded ? Math.min(speed, 5.4) * 2.4 : 1.2) * dt * 3.2;

    const side = W.mode === "side";
    let sx = 1, sy = 1;
    if (side && !p.grounded) {
      const k = Math.min(1, Math.abs(p.vy) / 13);
      sy = 1 + k * 0.14; sx = 1 - k * 0.09;
    } else if (side && landK > 0) {
      sy = 1 - landK * 0.16; sx = 1 + landK * 0.2;
    }

    /* 影子：横版离地越高越小越淡；俯视没有高度，固定画在脚下 */
    const groundedLook = side ? p.grounded : true;
    const lift = side && !p.grounded ? Math.min(TS * 1.4, Math.abs(p.vy) * TS * 0.07) : 0;
    ctx.save();
    ctx.translate(px, py);
    ctx.globalAlpha = p.dead ? 0.2 : (groundedLook ? 0.42 : 0.24);
    ctx.fillStyle = "#000";
    ctx.beginPath();
    ctx.ellipse(0, down * (r * 1.16 + lift), r * (groundedLook ? 0.9 : 0.66), r * 0.28, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(px, py);
    if (p.dead) ctx.globalAlpha = 0.35;
    ctx.scale(sx, sy);
    if (W.mode === "side") ctx.rotate(p.dir * 0.03 + (p.grounded ? Math.sin(runPhase) * 0.02 : 0));

    /* 腿：跑动时前后摆 */
    const run = p.grounded && speed > 0.5;
    const swing = run ? Math.sin(runPhase) * 0.34 : 0;
    ctx.strokeStyle = "#173748"; ctx.lineWidth = Math.max(2, TS * 0.06); ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-r * 0.26, r * 0.7); ctx.lineTo(-r * 0.28 + swing * r, r * 1.07);
    ctx.moveTo(r * 0.26, r * 0.7); ctx.lineTo(r * 0.28 - swing * r, r * 1.07);
    ctx.stroke();
    ctx.lineCap = "butt";

    /* 身体：一件带兜帽的外套 + 一台抱在怀里的笔记本
     * 判定箱是压扁的长方形（重力侧 0.43 / 背重力侧 0.12），只罩到胸口 ——
     * 头是故意留在箱外的：矮顶下能多升一段才磕到，代价是磕到时头会插进天花板一点 */
    ctx.fillStyle = "#2f6f8f";
    ctx.beginPath();
    ctx.moveTo(-r * 0.85, r * 0.82); ctx.quadraticCurveTo(-r * 1.02, -r * 0.28, 0, -r * 0.82);
    ctx.quadraticCurveTo(r * 1.02, -r * 0.28, r * 0.85, r * 0.82); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.07)";
    ctx.beginPath(); ctx.moveTo(-r * 0.7, -r * 0.1); ctx.quadraticCurveTo(0, -r * 0.55, r * 0.7, -r * 0.1); ctx.closePath(); ctx.fill();
    /* 兜帽 + 脸 */
    ctx.fillStyle = "#1b3f52";
    ctx.beginPath(); ctx.arc(0, -r * 0.62, r * 0.54, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#f0d0a8";
    ctx.beginPath(); ctx.arc(p.dir * r * 0.13, -r * 0.58, r * 0.3, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#1a2028";
    ctx.fillRect(p.dir * r * 0.06 - 1, -r * 0.66, 2, 2);
    /* 笔记本屏幕 */
    ctx.fillStyle = "#0d1a12";
    ctx.fillRect(-r * 0.7, r * 0.1, r * 1.4, r * 0.72);
    ctx.fillStyle = "#7cf3b0";
    ctx.fillRect(-r * 0.55, r * 0.24, r * (0.5 + 0.4 * Math.abs(Math.sin(time * 4))), 2);
    ctx.fillRect(-r * 0.55, r * 0.44, r * 0.7, 2);
    ctx.restore();

    /* 头顶光标： blinked 表示「可以交互」 */
    if (!p.dead) {
      ctx.globalAlpha = 0.55 + 0.45 * Math.abs(Math.sin(time * 3));
      ctx.fillStyle = "#7cf3b0";
      ctx.fillRect(px - 3, py - r * 1.5, 6, 3);
      ctx.globalAlpha = 1;
    }
    /* 施法进度 */
    if (p.cast) {
      const total = p.cast.type === "test" ? 0.5 : 0.375;
      const k = 1 - p.cast.turns / total;
      ctx.strokeStyle = p.cast.type === "fix" ? "#7cf3b0" : "#63c8ff";
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(px, py, TS * 0.42, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2); ctx.stroke();
    }
    /* 光圈边缘交给 drawFog 的整屏遮罩处理，这里不再单独压一层 */

    /* 调试：判定箱（?box=1 启动才可用，B 键开关）。画在光圈之后，黑暗里也看得清。
     * 黄框 = 玩家判定箱，world.js 的 yTop/yBot（宽 PW，胸口侧 P_H，阴影/支撑侧 P_S）——
     * 箱下边、物理碰撞沿、阴影下缘切线三者合一，贴墙 / 落地时都停在方块表面上。
     * 红框 = 甲虫致死盒（0.6×0.6，中心跟甲虫的连续位置 sx/sy 走）——
     * 致死判定和它同一几何，B 所见 = 真实判定。 */
    if (showBox && !W.player.dead) {
      const bs = down > 0 ? P_S : P_H, th = down > 0 ? P_H : P_S;
      const bx = px - PW * TS / 2, by = py - th * TS, bw = PW * TS, bhpx = (P_H + P_S) * TS;
      ctx.save();
      ctx.fillStyle = "rgba(255,208,84,.10)";
      ctx.fillRect(bx, by, bw, bhpx);
      ctx.strokeStyle = "rgba(255,208,84,.95)"; ctx.lineWidth = 1.5;
      ctx.strokeRect(bx, by, bw, bhpx);
      const hs = WORLD.BUG_HIT * TS;
      ctx.fillStyle = "rgba(255,72,58,.10)";
      ctx.strokeStyle = "rgba(255,72,58,.9)";
      for (const b of W.bugs) {
        if (!BUGS.isLethal(b)) continue;
        const bcx = bugCX(b), bcy = bugCY(b);
        ctx.fillRect(bcx - hs / 2, bcy - hs / 2, hs, hs);
        ctx.strokeRect(bcx - hs / 2, bcy - hs / 2, hs, hs);
      }
      ctx.restore();
    }
  }

  /* ---------------- 危险源 ---------------- */
  function drawHazardsBack(W, x0, y0, cols, rowsN) {
  }
  /* 内存泄漏 = 紫色光源：加色发光画在黑暗之上，圈多大就亮多大；world 里同步 stampLight 照亮地形 */
  function drawLeakGlow(W) {
    for (const lk of W.leaks) {
      if (!lk.on) continue;
      const cx = (lk.x + 0.5) * TS, cy = (lk.y + 0.5) * TS, rr = Math.max(0.4, lk.r) * TS;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const g = ctx.createRadialGradient(cx, cy, rr * 0.1, cx, cy, rr);
      g.addColorStop(0, "rgba(190,110,255,.42)");
      g.addColorStop(0.6, "rgba(150,70,220,.22)");
      g.addColorStop(1, "rgba(120,40,180,0)");
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(cx, cy, rr, 0, Math.PI * 2); ctx.fill();
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "rgba(230,190,255,.6)"; ctx.font = Math.floor(TS * 0.26) + "px monospace";
      for (let i = 0; i < 5; i++) {
        const a = time * 0.6 + i * 1.4, d = ((time * 12 + i * 40) % rr);
        ctx.fillText("0x" + (1000 + i * 37).toString(16), cx + Math.cos(a) * (rr - d) - 10, cy + Math.sin(a) * (rr - d));
      }
      ctx.restore();
    }
  }

  function drawHazardsFront(W, dt) {
    for (let bi = 0; bi < W.bands.length; bi++) {
      const bd = W.bands[bi];
      if (!bd.on) continue;
      /* 判定只有 ±thick 格，这儿原来硬画 ±1 格 —— 看着宽、死得窄，时机根本读不准。
       * 现在"芯"和判定同宽，外面那圈只是无害的光晕；熄灭的几 tick 只剩一条虚线：
       * CI 抖动留给你的那道缝，画在它自己的位置上。 */
      const lit = bd.lit !== false;
      const core = bd.thick * TS, glow = TS;
      const c = (smooth("bd" + W.id + bi, bd.pos, 0, dt).x + 0.5) * TS;
      const a = (glow - core) / (2 * glow);
      const vert = bd.axis === "x";
      const g = vert ? ctx.createLinearGradient(c - glow, 0, c + glow, 0)
                     : ctx.createLinearGradient(0, c - glow, 0, c + glow);
      const solid = "rgba(255,60,50," + (lit ? 0.85 : 0.06) + ")";
      g.addColorStop(0, "rgba(255,40,40,0)");
      g.addColorStop(Math.max(0.02, a), solid);
      g.addColorStop(Math.min(0.98, 1 - a), solid);
      g.addColorStop(1, "rgba(255,40,40,0)");
      ctx.fillStyle = g;
      if (vert) ctx.fillRect(c - glow, cam.y - TS, glow * 2, view.h + TS * 2);
      else ctx.fillRect(cam.x - TS, c - glow, view.w + TS * 2, glow * 2);
      ctx.globalAlpha = 0.6;
      ctx.strokeStyle = lit ? "#ff6a52" : "#7cf3b0";
      ctx.lineWidth = 1;
      ctx.setLineDash(lit ? [] : [5, 5]);
      ctx.beginPath();
      if (lit) {                       // 两条实线之间就是会死人的宽度
        if (vert) {
          ctx.moveTo(c - core, cam.y - TS); ctx.lineTo(c - core, cam.y + view.h + TS);
          ctx.moveTo(c + core, cam.y - TS); ctx.lineTo(c + core, cam.y + view.h + TS);
        } else {
          ctx.moveTo(cam.x - TS, c - core); ctx.lineTo(cam.x + view.w + TS, c - core);
          ctx.moveTo(cam.x - TS, c + core); ctx.lineTo(cam.x + view.w + TS, c + core);
        }
      } else {                         // 熄了：只剩中线，踩过去不死人
        if (vert) { ctx.moveTo(c, cam.y - TS); ctx.lineTo(c, cam.y + view.h + TS); }
        else { ctx.moveTo(cam.x - TS, c); ctx.lineTo(cam.x + view.w + TS, c); }
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    for (let gi = 0; gi < W.ghosts.length; gi++) {
      const g = W.ghosts[gi];
      if (!g.on) continue;
      if (!WORLD.observed(W, g.x, g.y) && !W.seen[WORLD.idx(W, W.layer, g.x, g.y)]) continue;
      const m = smooth("gh" + gi, g.x, g.y, 1 / 60);
      const px = m.x * TS, py = m.y * TS;
      ctx.globalAlpha = 0.4 + 0.12 * Math.sin(time * 5);
      ctx.fillStyle = "#9ec8ff";
      ctx.beginPath();
      ctx.moveTo(px - TS * 0.25, py + TS * 0.3); ctx.quadraticCurveTo(px, py - TS * 0.45, px + TS * 0.25, py + TS * 0.3);
      ctx.closePath(); ctx.fill();
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = "#cfe6ff"; ctx.font = Math.floor(TS * 0.24) + "px monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      ctx.fillText("HEAD~", px, py - TS * 0.4);
      ctx.globalAlpha = 1;
    }
    /* 探针不再画扩散光环：它不再是光源，只保留「看穿假地块」的逻辑标记 */
  }

  /* ---------------- 光照遮罩 ----------------
   * 地形按本色全画，再盖一层由「光照记忆图」生成的黑色遮罩。
   * 光照图每个子格 1 像素（world.js 按 2×2 子格记录），放大时开插值，
   * 光圈边缘就是平滑渐变，不再是按格硬切的方块。 */
  let fogCv = null, fogCtx = null;
  function fogLayer(gw, gh) {
    if (!fogCv) { fogCv = document.createElement("canvas"); fogCtx = fogCv.getContext("2d"); }
    if (fogCv.width !== gw || fogCv.height !== gh) { fogCv.width = gw; fogCv.height = gh; }
    return fogCtx;
  }
  function drawFog(W, ox, oy) {
    if (!W.cfg.r || W.cfg.r <= 0) return;          // 全图常亮（fog.r=0）
    const S = W.lightS || 2;
    const gw = W.w * S, gh = W.h * S;
    const f = fogLayer(gw, gh);
    f.setTransform(1, 0, 0, 1, 0, 0);
    f.clearRect(0, 0, gw, gh);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const light = W.lightMap[gy * gw + gx] || 0;
        const a = 1 - light;                        // 光圈外全黑；只有记忆窗口内的光照透出来
        if (a <= 0.004) continue;
        f.fillStyle = "rgba(2,3,5," + a.toFixed(3) + ")";
        f.fillRect(gx, gy, 1, 1);
      }
    }
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(fogCv, 0, 0, gw, gh, ox, oy, W.w * TS, W.h * TS);
    ctx.restore();
  }

  /** 飞行中的 console.log + 落点爆点 + 最近一次探路的 5×5 边界。
   *  画在黑暗之后：探针自己就是光源，它的光已经写进 lightMap，这层负责让它本身看得见。 */
  function drawProbes(W) {
    const probes = W.probes || [];
    for (const q of probes) {
      const px = q.x * TS, py = q.y * TS;
      ctx.strokeStyle = "rgba(124,243,176,.26)";
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(q.ox * TS, q.oy * TS);
      ctx.lineTo(px, py);
      ctx.stroke();
      ctx.setLineDash([]);
      const halo = ctx.createRadialGradient(px, py, 1, px, py, TS * 0.9);
      halo.addColorStop(0, "rgba(124,243,176,.32)");
      halo.addColorStop(1, "rgba(124,243,176,0)");
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(px, py, TS * 0.9, 0, Math.PI * 2); ctx.fill();
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.atan2(q.dy, q.dx));
      ctx.fillStyle = "rgba(6,16,11,.92)";
      ctx.fillRect(-TS * 0.3, -TS * 0.12, TS * 0.6, TS * 0.24);
      ctx.strokeStyle = "rgba(124,243,176,.8)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-TS * 0.3, -TS * 0.12, TS * 0.6, TS * 0.24);
      ctx.fillStyle = "#b8ffd8";
      ctx.font = "bold " + Math.max(9, Math.floor(TS * 0.17)) + "px monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("log", 0, 1);
      ctx.restore();
    }
    /* 落地爆点：向外扩的绿色细环 */
    for (const f of W.flashes) {
      const max = f.max || Math.round(0.4 * WORLD.STEP_HZ);
      const k = Math.max(0, Math.min(1, f.ticks / max));
      const rr = f.r * TS * (1.25 - k * 0.35);
      ctx.globalAlpha = k * 0.55;
      ctx.strokeStyle = "#7cf3b0";
      ctx.lineWidth = Math.max(1.5, TS * 0.04);
      ctx.beginPath(); ctx.arc(f.x * TS, f.y * TS, rr, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    /* 5×5 探路范围：落地后两秒半的虚线框，把「一次只管 5×5」画给玩家看 */
    if (W.lastProbe) {
      const age = W.tick - W.lastProbe.tick;
      const dur = Math.round(2.5 * WORLD.STEP_HZ);
      if (age >= 0 && age < dur) {
        const k = 1 - age / dur;
        const size = 5 * TS;
        const x0 = (W.lastProbe.x - 2.5) * TS, y0 = (W.lastProbe.y - 2.5) * TS;
        ctx.globalAlpha = k * 0.6;
        ctx.strokeStyle = "#7cf3b0";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 5]);
        ctx.strokeRect(x0, y0, size, size);
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(124,243,176,.85)";
        ctx.font = "bold " + Math.max(10, Math.floor(TS * 0.2)) + "px monospace";
        ctx.textAlign = "left"; ctx.textBaseline = "bottom";
        ctx.fillText("5×5", x0 + 4, y0 - 4);
        ctx.globalAlpha = 1;
      }
    }
  }

  /** commit 点 / PR 门穿黑暗可见；假 PR 只在有光照的地方露头 */
  function drawOverlayMarks(W) {
    const lit = (x, y) => WORLD.brightness(W, x, y) > 0.02;
    for (const c of W.mapCommits) commitMark(W, c.x, c.y, lit(c.x, c.y) ? 1 : 0);
    for (const p of W.prs) prMark(W, p.x, p.y, lit(p.x, p.y) ? 1 : 0);
    for (const p of W.fakePrs) if (lit(p.x, p.y)) prMark(W, p.x, p.y, 1);
  }

  /** 海森堡虫的「黑暗显形」见 drawHeisen（画在黑暗遮罩之上） */

  function drawScreenFx(W) {
    /* 全屏暗角 */
    const g = ctx.createRadialGradient(view.w / 2, view.h / 2, Math.min(view.w, view.h) * 0.35,
                                       view.w / 2, view.h / 2, Math.max(view.w, view.h) * 0.75);
    g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, "rgba(0,0,0,.38)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, view.w, view.h);

    if (fx.red > 0.01) { ctx.fillStyle = "rgba(255,40,40," + (fx.red * 0.4) + ")"; ctx.fillRect(0, 0, view.w, view.h); }
    if (fx.white > 0.01) { ctx.fillStyle = "rgba(255,255,255," + (fx.white * 0.5) + ")"; ctx.fillRect(0, 0, view.w, view.h); }
    if (W.flags.scrambled > 0) {
      ctx.fillStyle = "rgba(120,255,200,.06)";
      for (let i = 0; i < 6; i++) ctx.fillRect(0, (time * 200 + i * 40) % view.h, view.w, 2);
      ctx.fillStyle = "#8effc8"; ctx.font = "bold 14px monospace"; ctx.textAlign = "left";
      ctx.fillText("键盘被改了：" + (W.flags.scrambled / WORLD.STEP_HZ).toFixed(1) + "s 后恢复", 12, 20);
    }

    if (W.player.dead) {
      ctx.fillStyle = "rgba(60,0,0,.45)"; ctx.fillRect(0, 0, view.w, view.h);
      ctx.fillStyle = "rgba(255,90,80,.85)";
      ctx.font = "bold " + Math.floor(view.h * 0.14) + "px monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const glitchOff = REDUCED ? 0 : Math.sin(time * 30) * 4;
      ctx.fillText("BUG", view.w / 2 + glitchOff, view.h / 2);
    }
  }

  /** 回标题时把画布擦干净，别让上一关的最后一帧留在标题卡后面 */
  function clear() {
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, view.w, view.h);
    ctx.fillStyle = "#05070a";
    ctx.fillRect(0, 0, view.w, view.h);
  }

  /* ---------------- 双蛇相扣（第 4 关奖励关） ----------------
   * 不是贴图、也不读官方图标路径：每一帧都由两条蛇自己的中轴线现算。
   * 蛇身是沿轨迹的变宽缎带，有鳞纹、高光和圆尾；头单独画，会看、会吐信。
   * 骨架是一套自绘的圆角折线——蓝蛇在上、金蛇在下，两条方形互扣成双蛇徽。
   * 轨迹（WORLD.snakeShape）和进食时刻（W.snakes.plan）来自 world.js，
   * 这里只把它演出来。只在 W.snakes 存活时画。 */
  const SERPENTS = [
    { name: "蓝", edge: "#061a2b", base: "#2189e6", light: "#64d2ff", dark: "#0e4b8a",
      mark: "#0a3560", gleam: "#c0f5ff", eye: "#ffd35c", pupil: "#0a1015",
      tongue: "#ff7b83", glow: "#58c8ff" },
    { name: "金", edge: "#291b06", base: "#f2a326", light: "#ffe889", dark: "#a25909",
      mark: "#8a4b06", gleam: "#fff6c0", eye: "#60dcff", pupil: "#11100a",
      tongue: "#ff7b83", glow: "#ffd45e" }
  ];
  const SNAKE_HALF = 0.094;        // 蛇身最大半宽 / size —— 双蛇徽骨架较方，身条要细一点才不显笨
  let snakeGeoRef = null, snakeGeo = null;
  let snakeBurstRef = null;
  let snakePopRef = null, snakePopSeen = 0;
  let snakeEmitRef = null, snakeEmitSeen = -1;

  function getSnakeGeo(s) {
    if (snakeGeoRef !== s) { snakeGeoRef = s; snakeGeo = WORLD.snakeShape(s); }
    return snakeGeo;
  }

  /** 由等距的轨迹点内插出弧长 sLen 处的位置与切向（格坐标）。 */
  function snakeGeoAt(g, k, sLen) {
    const f = U.clamp(sLen / g.ds, 0, g.n - 1);
    const i = Math.min(g.n - 2, Math.floor(f)), ft = f - i;
    const a = g.paths[k][i], b = g.paths[k][i + 1];
    return { x: a.x + (b.x - a.x) * ft, y: a.y + (b.y - a.y) * ft,
             tx: a.tx + (b.tx - a.tx) * ft, ty: a.ty + (b.ty - a.ty) * ft };
  }

  /** 沿轨迹取当前身体 [尾 → 头]。头部弧长 = p × 全弧长；
   *  身体最多占最后那套双蛇相扣骨架的长度（half），进场段随尾巴收进去后自然脱落。
   *  游动时叠一层会走的横向波，p→1 时收干净 —— 最后一帧就是严丝合缝的方形双蛇扣。 */
  function serpentBody(g, k, prog, T, size) {
    const total = g.total, half = g.half;
    const headS = prog * total;
    const tailS = Math.max(0, headS - half);
    const n = 132, arr = [];
    if (headS - tailS < 0.04) return arr;
    const maxHalf = size * SNAKE_HALF;  // 格；下面乘 T 换成像素
    const phase = k ? 1.7 : 0;
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const sLen = tailS + (headS - tailS) * u;
      const q = snakeGeoAt(g, k, sLen);
      let tl = Math.hypot(q.tx, q.ty) || 1, tx = q.tx / tl, ty = q.ty / tl;
      const wav = Math.pow(1 - prog, 1.35) * 0.20 * Math.min(1, u * 5);
      const off = wav * Math.sin(sLen * 2.15 - time * 8.3 + phase);
      let x = q.x - ty * off, y = q.y + tx * off;
      /* 尾巴是圆头：前半小段按半圆收口，不再拖成尖刺 */
      const cap = Math.min(1, u / 0.115);
      let w = maxHalf * Math.sqrt(1 - (1 - cap) * (1 - cap));
      const neck = U.clamp((u - 0.86) / 0.14, 0, 1);
      w *= 1 - 0.40 * neck * neck * (3 - 2 * neck);
      arr.push({ x: x * T, y: y * T, tx, ty, hw: Math.max(0.4, w * T) });
    }
    /* 波浪位移之后重新取切向，免得宽度带在弯处打褶 */
    for (let i = 0; i < n; i++) {
      const a = arr[Math.max(0, i - 1)], b = arr[Math.min(n - 1, i + 1)];
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
      arr[i].tx = dx / len; arr[i].ty = dy / len;
    }
    return arr;
  }

  /** 把一串中心点（含半宽 hw）围成一条变宽缎带；grow 用来画描边/阴影。 */
  function ribbonPath(pts, grow) {
    const path = new Path2D(), n = pts.length;
    for (let i = 0; i < n; i++) {
      const q = pts[i], w = Math.max(0.3, q.hw + grow);
      const x = q.x - q.ty * w, y = q.y + q.tx * w;
      if (i) path.lineTo(x, y); else path.moveTo(x, y);
    }
    for (let i = n - 1; i >= 0; i--) {
      const q = pts[i], w = Math.max(0.3, q.hw + grow);
      path.lineTo(q.x + q.ty * w, q.y - q.tx * w);
    }
    path.closePath();
    return path;
  }

  function paintSerpent(pts, pal, alpha, glowK, seed, midY, spanY) {
    const n = pts.length;
    if (n < 3) return;
    let maxHw = 0;
    for (const q of pts) maxHw = Math.max(maxHw, q.hw);
    const body = ribbonPath(pts, 0);
    ctx.save();
    ctx.globalAlpha = alpha;
    /* 地面投影：比蛇身向右下压一点，让它离开石板 */
    ctx.save(); ctx.translate(TS * 0.11, TS * 0.16);
    ctx.fillStyle = "rgba(0,0,0,.40)"; ctx.fill(ribbonPath(pts, 2));
    ctx.restore();
    /* 成形后的辉光：先描一层亮色再盖身子，轮廓外自带一圈光 */
    if (glowK > 0.01) {
      ctx.save(); ctx.globalAlpha = alpha * glowK * 0.50;
      ctx.strokeStyle = pal.glow; ctx.lineWidth = Math.max(2, TS * 0.11);
      ctx.shadowColor = pal.glow; ctx.shadowBlur = TS * 0.55;
      ctx.stroke(body); ctx.restore();
    }
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.strokeStyle = pal.edge; ctx.lineWidth = Math.max(3, TS * 0.075); ctx.stroke(body);
    /* 光从上方来：环的上面亮、下面暗，两条蛇用同一把竖直渐变才像一个整体 */
    const gr = ctx.createLinearGradient(0, midY - spanY, 0, midY + spanY);
    gr.addColorStop(0, pal.light); gr.addColorStop(0.32, pal.base);
    gr.addColorStop(0.74, pal.dark); gr.addColorStop(1, pal.edge);
    ctx.fillStyle = gr; ctx.fill(body);
    /* 下面全裁在蛇身里：背脊高光 + 会呼吸的菱形鳞纹 */
    ctx.save(); ctx.clip(body);
    ctx.globalAlpha = alpha * 0.15; ctx.strokeStyle = pal.gleam;
    ctx.lineWidth = maxHw * 0.34; ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.beginPath();
    for (let i = 0; i < n; i += 2) { const q = pts[i]; if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); }
    ctx.stroke();
    /* 蛇身粗了，鳞纹间距要跟着像素弧长走（以前是固定的 6 个采样点，放到粗身上会挤成一串） */
    let arc = 0;
    for (let i = 1; i < n; i++) arc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    const step = Math.max(4, Math.round((TS * 1.25) / (arc / Math.max(1, n - 1))));
    for (let i = Math.floor(step * 0.7); i < n - step; i += step) {
      const q = pts[i], l = q.hw * 0.78, ww = q.hw * 0.50;
      ctx.save(); ctx.translate(q.x, q.y); ctx.rotate(Math.atan2(q.ty, q.tx));
      ctx.beginPath(); ctx.moveTo(l, 0); ctx.lineTo(0, -ww); ctx.lineTo(-l, 0); ctx.lineTo(0, ww); ctx.closePath();
      ctx.globalAlpha = alpha * 0.46; ctx.fillStyle = pal.mark; ctx.fill();
      const glint = 0.5 + 0.5 * Math.sin(time * 3.8 + i * 0.7 + seed * 2.1);
      ctx.globalAlpha = alpha * (0.12 + 0.24 * glint);
      ctx.fillStyle = pal.gleam;
      ctx.beginPath(); ctx.moveTo(l * 0.42, 0); ctx.lineTo(0, -ww * 0.42); ctx.lineTo(-l * 0.42, 0); ctx.lineTo(0, ww * 0.42); ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    ctx.restore();
    /* 亮边收个口 */
    ctx.globalAlpha = alpha * (0.22 + 0.22 * glowK);
    ctx.strokeStyle = pal.gleam; ctx.lineWidth = Math.max(1.2, TS * 0.03); ctx.stroke(body);
    ctx.restore();
  }

  function paintSnakeHead(q, pal, alpha, glowK, tongueK, seed, maxH, T) {
    const hl = maxH * 1.36, hw = maxH * 1.04;
    const hp = new Path2D();
    hp.moveTo(-hl * 0.62, 0);
    hp.bezierCurveTo(-hl * 0.66, -hw * 0.55, -hl * 0.42, -hw, -hl * 0.06, -hw);
    hp.bezierCurveTo(hl * 0.28, -hw, hl * 0.58, -hw * 0.86, hl * 0.8, -hw * 0.5);
    hp.quadraticCurveTo(hl * 1.02, -hw * 0.22, hl * 1.02, 0);
    hp.quadraticCurveTo(hl * 1.02, hw * 0.22, hl * 0.8, hw * 0.5);
    hp.bezierCurveTo(hl * 0.58, hw * 0.86, hl * 0.28, hw, -hl * 0.06, hw);
    hp.bezierCurveTo(-hl * 0.42, hw, -hl * 0.66, hw * 0.55, -hl * 0.62, 0);
    hp.closePath();
    ctx.save();
    ctx.translate(q.x, q.y); ctx.rotate(Math.atan2(q.ty, q.tx));
    ctx.globalAlpha = alpha;
    if (glowK > 0.01) {
      ctx.save(); ctx.globalAlpha = alpha * glowK * 0.55;
      ctx.shadowColor = pal.glow; ctx.shadowBlur = T * 0.55;
      ctx.strokeStyle = pal.glow; ctx.lineWidth = Math.max(2, T * 0.09); ctx.stroke(hp);
      ctx.restore();
    }
    ctx.lineJoin = "round";
    ctx.strokeStyle = pal.edge; ctx.lineWidth = Math.max(3, T * 0.07); ctx.stroke(hp);
    const gr = ctx.createLinearGradient(0, -hw, 0, hw);
    gr.addColorStop(0, pal.light); gr.addColorStop(0.36, pal.base);
    gr.addColorStop(0.82, pal.dark); gr.addColorStop(1, pal.edge);
    ctx.fillStyle = gr; ctx.fill(hp);
    /* 额头鳞片 */
    ctx.globalAlpha = alpha * 0.55; ctx.fillStyle = pal.mark;
    ctx.beginPath(); ctx.moveTo(-hl * 0.28, 0); ctx.lineTo(-hl * 0.06, -hw * 0.28);
    ctx.lineTo(hl * 0.25, 0); ctx.lineTo(-hl * 0.06, hw * 0.28); ctx.closePath(); ctx.fill();
    /* 眼睛：外眶、虹膜、竖瞳、一点高光 */
    const ex = hl * 0.15, ey = hw * 0.54, er = hw * 0.25;
    for (const side of [-1, 1]) {
      const yy = side * ey;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = pal.edge;
      ctx.beginPath(); ctx.ellipse(ex, yy, er * 1.32, er * 1.4, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = pal.eye;
      ctx.beginPath(); ctx.ellipse(ex, yy, er, er * 1.08, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = pal.pupil;
      ctx.beginPath(); ctx.ellipse(ex + er * 0.08, yy, er * 0.27, er * 0.78, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,.9)";
      ctx.beginPath(); ctx.arc(ex - er * 0.3, yy - er * 0.4, er * 0.27, 0, Math.PI * 2); ctx.fill();
    }
    /* 鼻孔 */
    ctx.fillStyle = pal.pupil;
    for (const side of [-1, 1]) {
      ctx.beginPath(); ctx.ellipse(hl * 0.83, side * hw * 0.22,
        Math.max(0.9, hw * 0.055), Math.max(0.7, hw * 0.045), 0, 0, Math.PI * 2); ctx.fill();
    }
    /* 分叉信子 */
    if (tongueK > 0.03) {
      const len = hl * (0.25 + 0.62 * tongueK), bx = hl * 0.93, mid = bx + len * 0.6, ee = bx + len;
      ctx.strokeStyle = pal.tongue; ctx.lineWidth = Math.max(1.6, T * 0.045); ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(bx, 0); ctx.lineTo(mid, 0);
      ctx.moveTo(mid, 0); ctx.lineTo(ee, -hw * 0.19);
      ctx.moveTo(mid, 0); ctx.lineTo(ee, hw * 0.19);
      ctx.stroke(); ctx.lineCap = "butt";
    }
    ctx.restore();
  }

  function snakePopBurst(x, y, by) {
    const pal = SERPENTS[by || 0];
    for (let i = 0; i < 15; i++) {
      const a = Math.random() * Math.PI * 2, v = 1.1 + Math.random() * 3.1;
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.6,
                   life: 0.26 + Math.random() * 0.28, max: 0.54, s: 1.2 + Math.random() * 2.4,
                   c: i % 3 === 0 ? "#ffffff" : (i % 3 === 1 ? pal.light : pal.glow),
                   round: true, shape: i % 4 === 0 ? "diamond" : undefined, rot: Math.random() * Math.PI });
    }
  }

  function snakeBurst(W, s) {
    const cols = [SERPENTS[0].light, SERPENTS[0].base, SERPENTS[1].light, SERPENTS[1].base, "#ffffff"];
    const emit = (x, y, n, spd) => {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, v = spd * (0.3 + Math.random() * 0.7);
        parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1,
                     life: 0.5 + Math.random() * 0.7, max: 1.2, s: 1.5 + Math.random() * 3.5,
                     c: cols[i % cols.length], round: true,
                     shape: i % 3 === 0 ? "diamond" : undefined, rot: Math.random() * Math.PI });
      }
    };
    emit(s.cx, s.cy, 120, 9.5);       // 双蛇扣成形处的主爆
    for (let i = 0; i < 28; i++) {    // 沿方形徽的外缘飘一圈星屑
      const a = i / 28 * Math.PI * 2;
      parts.push({ x: s.cx + Math.cos(a) * s.size * 0.56, y: s.cy + Math.sin(a) * s.size * 0.56,
                   vx: Math.cos(a) * (0.8 + Math.random() * 1.4), vy: Math.sin(a) * (0.8 + Math.random() * 1.4) - 0.7,
                   life: 0.45 + Math.random() * 0.5, max: 0.95, s: 1.4 + Math.random() * 2.6,
                   c: i % 4 === 0 ? "#ffffff" : (i % 2 ? SERPENTS[0].light : SERPENTS[1].light),
                   round: true, shape: "diamond", rot: Math.random() * Math.PI });
    }
    flash("white", 0.55); kick(8);
  }

  function drawSnakeSparkles(g, s, t, alpha) {
    for (let k = 0; k < 2; k++) {
      const col = SERPENTS[k];
      for (let i = 0; i < 12; i++) {
        const ph = (i / 12 + t * 0.045 + k * 0.03) % 1;
        const idx = Math.min(g.n - 1, Math.floor((g.approach + ph * g.half) / g.ds));
        const q = g.paths[k][idx];
        const a = alpha * (0.35 + 0.35 * Math.sin(time * 4 + i * 1.7 + k));
        if (a <= 0.02) continue;
        const r = Math.max(1.1, TS * 0.03);
        ctx.save(); ctx.globalAlpha = a; ctx.translate(q.x * TS, q.y * TS);
        ctx.rotate(time * 0.8 + i);
        ctx.fillStyle = col.gleam;
        ctx.beginPath(); ctx.moveTo(r * 2, 0); ctx.lineTo(0, r * 0.8);
        ctx.lineTo(-r * 2, 0); ctx.lineTo(0, -r * 0.8); ctx.closePath(); ctx.fill();
        ctx.restore();
      }
    }
  }

  function drawSnakes(W) {
    const s = W.snakes;
    if (!s) return;
    const HZ = WORLD.STEP_HZ, t = s.t / HZ;
    const killT = s.killAt / HZ, fadeStart = s.dur / HZ;
    const alpha = U.clamp(1 - (t - fadeStart) / (Math.max(1, s.fade) / HZ), 0, 1);
    if (alpha <= 0) return;
    const prog = WORLD.snakeProgress(s);
    const g = getSnakeGeo(s);
    const cx = s.cx * TS, cy = s.cy * TS, maxH = s.size * TS * SNAKE_HALF;
    const doneK = t >= killT;
    const pulse = doneK ? 0.64 + 0.36 * Math.sin((t - killT) * 5.2) : 0;
    if (s.burst && snakeBurstRef !== s) { snakeBurstRef = s; snakeBurst(W, s); }
    if (snakePopRef !== s) { snakePopRef = s; snakePopSeen = s.popN || 0; }
    if ((s.popN || 0) > snakePopSeen) { snakePopSeen = s.popN; snakePopBurst(s.popX, s.popY, s.popBy || 0); }

    /* 舞台底光：成形前是冷蓝，成形后蓝金呼吸；不遮住地面，只托一层氛围 */
    ctx.save(); ctx.translate(cx, cy);
    const rr = s.size * TS * 1.16;
    const aura = ctx.createRadialGradient(0, 0, 0, 0, 0, rr);
    aura.addColorStop(0, doneK ? "rgba(120,210,255,.16)" : "rgba(76,150,235,.08)");
    aura.addColorStop(doneK ? 0.62 : 0.55, doneK ? "rgba(255,200,90,.07)" : "rgba(76,150,235,.02)");
    aura.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalAlpha = alpha; ctx.fillStyle = aura;
    ctx.beginPath(); ctx.arc(0, 0, rr, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    const bodies = [];
    for (let k = 0; k < 2; k++) bodies[k] = serpentBody(g, k, prog, TS, s.size);
    const order = [1, 0];             // 金在下、蓝在上，交叠处有层次
    for (const k of order) paintSerpent(bodies[k], SERPENTS[k], alpha, doneK ? pulse : prog * prog * 0.22, k, cy, s.size * TS * 0.58);
    for (const k of order) {
      const pts = bodies[k]; if (pts.length < 2) continue;
      const flick = 0.5 + 0.5 * Math.sin(time * 9.3 + k * 2.4);
      const tk = doneK ? Math.max(0, flick - 0.55) * 0.45 : Math.max(0, flick - 0.22);
      paintSnakeHead(pts[pts.length - 1], SERPENTS[k], alpha, doneK ? pulse : 0, tk, k, maxH, TS);
    }

    /* 游动时蛇头拖尾的小星屑（按 tick 去重，rAF 比 tick 密也不会喷成河） */
    if (snakeEmitRef !== s) { snakeEmitRef = s; snakeEmitSeen = -1; }
    if (!doneK && s.t !== snakeEmitSeen && s.t % 3 === 0) {
      snakeEmitSeen = s.t;
      for (let k = 0; k < 2; k++) {
        const pts = bodies[k]; if (pts.length < 2) continue;
        const h = pts[pts.length - 1], pal = SERPENTS[k];
        parts.push({ x: h.x / TS, y: h.y / TS, vx: -h.tx * (0.5 + Math.random() * 0.8) + (Math.random() - 0.5) * 0.5,
                     vy: -h.ty * (0.5 + Math.random() * 0.8) + (Math.random() - 0.5) * 0.5 - 0.3,
                     life: 0.24 + Math.random() * 0.26, max: 0.5, s: 1.2 + Math.random() * 1.8,
                     c: Math.random() < 0.35 ? "#ffffff" : pal.light, round: true,
                     shape: Math.random() < 0.25 ? "diamond" : undefined, rot: Math.random() * Math.PI });
      }
    }

    /* 成形一刻：三圈向外扩散的圆涟漪（两色 + 白芯） */
    if (doneK) {
      const age = t - killT;
      if (age < 1.15) {
        for (let j = 0; j < 3; j++) {
          const rk = (age - j * 0.07) / 1.0;
          if (rk <= 0 || rk >= 1) continue;
          ctx.save(); ctx.globalAlpha = Math.pow(1 - rk, 1.6) * alpha;
          ctx.strokeStyle = j === 0 ? "#f3fbff" : (j === 1 ? SERPENTS[0].glow : SERPENTS[1].glow);
          ctx.lineWidth = Math.max(1.2, TS * 0.075 * (1 - rk) + 1.2);
          ctx.beginPath(); ctx.arc(cx, cy, TS * (1.2 + rk * 14.5), 0, Math.PI * 2); ctx.stroke();
          ctx.restore();
        }
      }
      drawSnakeSparkles(g, s, t, alpha);
    }
  }

  /* ---------------- 内存泄漏：指针 / OOM / 8x8 排雷 ---------------- */
  const LEAK_PTR_TWEEN = 0.05;     // 指针移动动画时长（秒）；判定仍然是按键瞬间到位；补间先加速后减速
  let leakPtrAnim = null;          // 只给渲染用的视觉位置（不写进 W，不影响判定 / 快照）
  let snakeCam = null;             // 蛇模式跟随镜头（渲染状态；W 不变，不影响判定 / 快照）
  /** 鼠标指针轮廓：尖端在 (x,y)，尺寸 s（外圈指针用 TS，排雷里按格子缩放）。 */
  function tracePtr(x, y, s) {
    ctx.beginPath();
    ctx.moveTo(x, y); ctx.lineTo(x + s * 0.30, y + s * 0.30); ctx.lineTo(x + s * 0.13, y + s * 0.30);
    ctx.lineTo(x + s * 0.20, y + s * 0.44); ctx.lineTo(x + s * 0.13, y + s * 0.48);
    ctx.lineTo(x + s * 0.06, y + s * 0.34); ctx.lineTo(x, y + s * 0.40); ctx.closePath();
  }
  function drawLeakPtrs(W) {
    for (const lk of W.leaks) {
      if (!lk.on || !lk.ptr) continue;
      const x = lk.ptr.x * TS, y = lk.ptr.y * TS;
      ctx.save();
      ctx.shadowColor = "#c77dff"; ctx.shadowBlur = 10;
      ctx.fillStyle = "#e6c6ff";
      // 鼠标指针形状
      tracePtr(x, y, TS);
      ctx.fill();
      ctx.restore();
    }
  }
  function drawOOM(W) {
    const o2 = W.flags.o2 || 0;
    if (o2 <= 0 || W.leakGame) return;
    const p = W.player, left = Math.max(0, WORLD.OOM_LIMIT - o2);
    const x = p.x * TS, y = (p.y - 0.9) * TS;
    ctx.save();
    ctx.font = "bold " + Math.floor(TS * 0.4) + "px monospace";
    ctx.textAlign = "center"; ctx.textBaseline = "bottom";
    ctx.fillStyle = left < 1 ? "#ff5a5a" : "#ffb04a";
    ctx.fillText("OOM " + left.toFixed(1), x, y);
    ctx.restore();
  }
  function drawLeakGame(W, dt) {
    const g = W.leakGame;
    if (!g) { leakPtrAnim = null; return; }
    const LG = WORLD.LG, N = LG.SIZE;
    const cell = Math.floor(Math.min(view.w, view.h) / 11);
    const grid = cell * N;
    const ox = Math.floor((view.w - grid) / 2), oy = Math.floor((view.h - grid) / 2);
    ctx.save();
    ctx.fillStyle = "rgba(4,6,12,.72)"; ctx.fillRect(0, 0, view.w, view.h);
    ctx.fillStyle = "rgba(16,20,34,.95)"; ctx.fillRect(ox - 16, oy - 44, grid + 32, grid + 76);
    ctx.strokeStyle = "#c77dff"; ctx.lineWidth = 2; ctx.strokeRect(ox - 16, oy - 44, grid + 32, grid + 76);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = "#e6c6ff"; ctx.font = "bold " + Math.floor(cell * 0.42) + "px monospace";
    ctx.fillText("内存泄漏 · 排雷  轮 " + Math.min(g.round + 1, LG.ROUNDS) + "/" + LG.ROUNDS, view.w / 2, oy - 24);
    // 格子 + 安全区
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const px = ox + x * cell, py = oy + y * cell;
      const inSafe = g.safe && x >= g.safe.x && x < g.safe.x + g.safe.w && y >= g.safe.y && y < g.safe.y + g.safe.h;
      if (inSafe) { ctx.fillStyle = "rgba(90,220,140,.30)"; ctx.fillRect(px, py, cell, cell); }
      ctx.strokeStyle = inSafe ? "rgba(120,255,170,.8)" : "rgba(120,140,200,.25)";
      ctx.lineWidth = 1; ctx.strokeRect(px + 0.5, py + 0.5, cell - 1, cell - 1);
    }
    // 玩家操作的指针：和外圈泄漏旁那只是同一种鼠标箭头，换青蓝色。
    // 判定用的 g.ptr 已经是新格，这里只做 0.05 秒缓入缓出补间（先加速、靠近目标再减速）；
    // 连续按则从当前视觉位置续接。
    if (!leakPtrAnim || leakPtrAnim.g !== g) {
      leakPtrAnim = { g, x: g.ptr.x, y: g.ptr.y, sx: g.ptr.x, sy: g.ptr.y,
                      tx: g.ptr.x, ty: g.ptr.y, elapsed: LEAK_PTR_TWEEN };
    }
    const pa = leakPtrAnim;
    if (pa.tx !== g.ptr.x || pa.ty !== g.ptr.y) {
      pa.sx = pa.x; pa.sy = pa.y;
      pa.tx = g.ptr.x; pa.ty = g.ptr.y;
      pa.elapsed = 0;
    }
    if (pa.elapsed < LEAK_PTR_TWEEN) {
      pa.elapsed = Math.min(LEAK_PTR_TWEEN, pa.elapsed + Math.max(0, dt || 0));
      const k = pa.elapsed / LEAK_PTR_TWEEN;
      const e = k * k * (3 - 2 * k);      // smoothstep：起步加速，靠近目标再减速
      pa.x = pa.sx + (pa.tx - pa.sx) * e;
      pa.y = pa.sy + (pa.ty - pa.sy) * e;
    }
    const px = ox + pa.x * cell, py = oy + pa.y * cell;
    const ps = cell * 1.5;
    const cxp = px + cell * 0.5 - ps * 0.15, cyp = py + cell * 0.5 - ps * 0.24;
    ctx.save();
    ctx.shadowColor = "#7fd4ff"; ctx.shadowBlur = 10;
    ctx.fillStyle = "#7fd4ff"; tracePtr(cxp, cyp, ps); ctx.fill();
    ctx.shadowBlur = 0; ctx.strokeStyle = "#062033"; ctx.lineWidth = Math.max(1.5, cell * 0.035); ctx.stroke();
    ctx.restore();
    // 阶段 + 倒计时
    const free = g.phase === "free";
    const remain = free ? Math.max(0, LG.FREE - g.t) : Math.max(0, LG.LIMIT[g.round] - g.t);
    ctx.font = "bold " + Math.floor(cell * 0.4) + "px monospace";
    ctx.fillStyle = free ? "#9cc8ff" : "#8effb6";
    ctx.fillText(free ? "自由活动 " + remain.toFixed(1) + "s"
      : "停进 " + g.safe.w + "×" + g.safe.h + " 安全区！" + remain.toFixed(1) + "s",
      view.w / 2, oy + grid + 18);
    ctx.restore();
  }

  /* ---------------- 第 6 关 · 相位 2：蟒蛇导入模块 ---------------- */
  function drawSnakeGame(W, dt) {
    const g = W.snakeGame;
    if (!g) return;
    const w = W.w, h = W.h;
    const headPad = 58, footPad = 38, areaH = view.h - headPad - footPad;
    const smallMap = w <= 40 && h <= 24;
    const cell = smallMap
      ? Math.max(12, Math.floor(Math.min((view.w - 48) / w, areaH / h)))
      : Math.max(12, Math.min(32, Math.floor(Math.min(view.w / 36, areaH / 23))));
    const visCols = Math.min(w, Math.max(1, Math.floor(view.w / cell)));
    const visRows = Math.min(h, Math.max(1, Math.floor(areaH / cell)));
    const hd = g.body[0];
    const fail = g.fail || null;
    const flashOn = !!fail && fail.t < fail.flashT;
    const panning = !!(fail && fail.t >= fail.flashT + fail.waitT);
    const look = panning && fail.target ? fail.target : hd;
    const tx = U.clamp(look.x + 0.5 - visCols / 2, 0, Math.max(0, w - visCols));
    const ty = U.clamp(look.y + 0.5 - visRows / 2, 0, Math.max(0, h - visRows));
    if (!snakeCam || snakeCam.g !== g || snakeCam.cols !== visCols || snakeCam.rows !== visRows) {
      snakeCam = { g, x: tx, y: ty, cols: visCols, rows: visRows, panRef: null };
    } else if (panning) {
      /* 失败演出：停 1s 后，从当前镜头位置用 1s 缓动到「回档头所在」的目标镜头。 */
      if (snakeCam.panRef !== fail) {
        snakeCam.panRef = fail;
        snakeCam.panFromX = snakeCam.x; snakeCam.panFromY = snakeCam.y;
        snakeCam.panToX = tx; snakeCam.panToY = ty;
      }
      const p = U.clamp((fail.t - fail.flashT - fail.waitT) / fail.panT, 0, 1);
      const e = p * p * (3 - 2 * p);
      snakeCam.x = snakeCam.panFromX + (snakeCam.panToX - snakeCam.panFromX) * e;
      snakeCam.y = snakeCam.panFromY + (snakeCam.panToY - snakeCam.panFromY) * e;
    } else {
      const k = Math.min(1, Math.max(0, dt || 0) * 12);
      snakeCam.x += (tx - snakeCam.x) * k;
      snakeCam.y += (ty - snakeCam.y) * k;
    }
    const camX = snakeCam.x, camY = snakeCam.y;
    const ox = Math.floor((view.w - visCols * cell) / 2);
    const oy = headPad + Math.floor((areaH - visRows * cell) / 2);

    const bg = "#151517", fg = "#f2f2f2", sub = "#8e8e93";
    const blue = "#306998", red = "#e5484d", yellow = "#ffd43b";
    ctx.save();
    ctx.fillStyle = bg; ctx.fillRect(0, 0, view.w, view.h);
    const good = W.phaseKind === "good";
    const hs = Math.max(12, Math.min(19, Math.floor(view.w / 44)));
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = fg; ctx.font = "bold " + hs + "px monospace";
    ctx.fillText(good ? "模块导入" : "模块导入 · 迷宫", 22, 25);
    ctx.font = "12px monospace"; ctx.fillStyle = sub;
    ctx.fillText(good ? "依赖已通 · 不用转向，自动走到头 · 方向键 / WASD 可接管"
      : "方向键 / WASD 转向 · H / J / K 朝蛇头前方开火", 22, 44);
    ctx.textAlign = "right";
    ctx.fillStyle = fg; ctx.font = "bold " + Math.max(12, hs - 3) + "px monospace";
    ctx.fillText("模块 " + g.imported + " / " + g.modules.length + "   蛇长 " + (g.body.length + g.grow), view.w - 22, 25);
    ctx.fillStyle = sub; ctx.font = "12px monospace";
    ctx.fillText("失败 → 回到上一个模块自动存档", view.w - 22, 44);

    /* 极简平面：地板就是背景色；# 普通障碍内部是灰斜线、只在与非墙格交界处描白线；
       t 红方块、o 齿轮、P 用相位 1 的 PR 图标。 */
    ctx.save();
    ctx.beginPath(); ctx.rect(0, headPad, view.w, areaH); ctx.clip();
    ctx.fillStyle = bg; ctx.fillRect(0, headPad, view.w, areaH);
    ctx.strokeStyle = W.prReady ? "#63e08f" : "#3a3a3f"; ctx.lineWidth = 1;
    ctx.strokeRect(4.5, headPad + 0.5, view.w - 9, areaH - 1);
    const sx0 = Math.max(0, Math.floor(camX)), sy0 = Math.max(0, Math.floor(camY));
    const sx1 = Math.min(w - 1, Math.ceil(camX + visCols) - 1);
    const sy1 = Math.min(h - 1, Math.ceil(camY + visRows) - 1);

    /* 普通障碍内部：把可见墙格合成一条 clip path，再在整块裁剪区里画 45° 灰斜线。
       斜线相位跟着镜头走，所以滚动视角时纹理不会在屏幕上滑动。 */
    ctx.save();
    ctx.beginPath();
    for (let y = sy0; y <= sy1; y++) for (let x = sx0; x <= sx1; x++) {
      if (WORLD.tile(W, x, y) !== "#") continue;
      ctx.rect(ox + (x - camX) * cell, oy + (y - camY) * cell, cell, cell);
    }
    ctx.clip();
    const hatchGap = Math.max(6, cell * 0.34);
    const hatchShift = (((camX - camY) * cell) % hatchGap + hatchGap) % hatchGap;
    ctx.beginPath();
    for (let hx = -areaH - hatchGap * 2 + hatchShift; hx < view.w + hatchGap * 2; hx += hatchGap) {
      ctx.moveTo(hx, headPad); ctx.lineTo(hx + areaH, headPad + areaH);
    }
    ctx.strokeStyle = "#59595f"; ctx.lineWidth = 1; ctx.stroke();
    ctx.restore();

    /* 普通障碍边界：只在障碍（# 或红色可破坏块）与空白格交界的一侧画一条白线；
       相邻障碍之间不画。可破坏块被打掉后变成空地，旁边普通障碍的白线会自然补上。 */
    const wallAt = (x, y) => x >= 0 && y >= 0 && x < w && y < h &&
      (WORLD.tile(W, x, y) === "#" || WORLD.tile(W, x, y) === "t");
    ctx.save();
    ctx.beginPath();
    for (let y = Math.max(0, sy0 - 1); y <= Math.min(h - 1, sy1 + 1); y++)
      for (let x = Math.max(0, sx0 - 1); x <= Math.min(w - 1, sx1 + 1); x++) {
        if (WORLD.tile(W, x, y) !== "#") continue;
        const px = ox + (x - camX) * cell, py = oy + (y - camY) * cell;
        if (!wallAt(x, y - 1)) { ctx.moveTo(px, py); ctx.lineTo(px + cell, py); }
        if (!wallAt(x, y + 1)) { ctx.moveTo(px, py + cell); ctx.lineTo(px + cell, py + cell); }
        if (!wallAt(x - 1, y)) { ctx.moveTo(px, py); ctx.lineTo(px, py + cell); }
        if (!wallAt(x + 1, y)) { ctx.moveTo(px + cell, py); ctx.lineTo(px + cell, py + cell); }
      }
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.5; ctx.lineCap = "square"; ctx.stroke();
    ctx.restore();

    for (let y = sy0; y <= sy1; y++) for (let x = sx0; x <= sx1; x++) {
      const ch = WORLD.tile(W, x, y), px = ox + (x - camX) * cell, py = oy + (y - camY) * cell;
      if (ch === "t") {                     // 可破坏障碍：红色方块
        ctx.fillStyle = red; ctx.fillRect(px + 2, py + 2, cell - 4, cell - 4);
      } else if (ch === "o") {              // 模块：齿轮
        snakeGear(px + cell / 2, py + cell / 2, cell * 0.37);
      } else if (ch === "P") {              // PR：和相位 1 相同的 octicon 符号
        const open = !!W.prReady;
        ctx.save();
        ctx.translate(px + cell * 0.11, py + cell * 0.11);
        const s = cell * 0.78 / 24;
        ctx.scale(s, s);
        ctx.fillStyle = open ? "#63e08f" : "#5a6673";
        for (const p of TILES.icon("pr")) ctx.fill(p);
        ctx.restore();
      }
    }

    /* 发射中的子弹：白色小圆点（失败演出期间藏起来）。 */
    if (!fail) for (const b of g.bullets) {
      const x = ox + (b.x - camX + 0.5) * cell, y = oy + (b.y - camY + 0.5) * cell;
      ctx.fillStyle = fg; ctx.beginPath(); ctx.arc(x, y, Math.max(2, cell * 0.12), 0, Math.PI * 2); ctx.fill();
    }

    /* 甲虫：红色小虫剪影（字体里的对应字形不一定在）。 */
    for (const b of W.bugs) {
      const bx = ox + (b.x - camX + 0.5) * cell, by = oy + (b.y - camY + 0.5) * cell;
      snakeBugIcon(bx, by, cell * 0.31);
    }

    /* 蟒蛇：所有格子用同一个 #306998。所有格子合进同一条 path 一次填充，
       相邻格子之间不会出现抗锯齿接缝；再用同一条 path 向四周偏移几像素填一圈当描边。
       身体中段是方块，只有头 / 尾朝外的那侧圆角。
       失败演出：先闪红光并淡出，0.6s 后蛇影消失；等镜头 1s 缓动到回档位置后才 restore。 */
    if (!fail || flashOn) {
      const n = g.body.length, R = cell * 0.22;
      const radiiAt = i => {
        if (n < 2) return 0;
        let dx = 0, dy = 0;
        if (i === 0) { dx = g.body[0].x - g.body[1].x; dy = g.body[0].y - g.body[1].y; }
        else if (i === n - 1) { dx = g.body[n - 1].x - g.body[n - 2].x; dy = g.body[n - 1].y - g.body[n - 2].y; }
        else return 0;
        if (dx === 1) return [0, R, R, 0];
        if (dx === -1) return [R, 0, 0, R];
        if (dy === -1) return [R, R, 0, 0];
        if (dy === 1) return [0, 0, R, R];
        return 0;
      };
      ctx.save();
      const addBodyPath = () => {
        for (let i = 0; i < n; i++) {
          const b = g.body[i];
          const px = ox + (b.x - camX) * cell, py = oy + (b.y - camY) * cell;
          const rad = radiiAt(i);
          if (ctx.roundRect && rad) ctx.roundRect(px, py, cell, cell, rad);
          else ctx.rect(px, py, cell, cell);
        }
      };
      let flashBlink = false;
      if (flashOn) {
        const u = Math.min(1, Math.max(0, fail.t / fail.flashT));
        flashBlink = Math.floor(fail.t / 6) % 2 === 0;
        ctx.globalAlpha = Math.max(0, Math.min(1, (1 - u) * 2.2));
        ctx.save();
        ctx.shadowColor = "rgba(255,64,64,.95)";
        ctx.shadowBlur = cell * (flashBlink ? 0.70 : 0.28);
        ctx.fillStyle = "#ff4d4f";
        ctx.beginPath(); addBodyPath(); ctx.fill();
        ctx.restore();
      }
      const ow = Math.max(1.2, cell * 0.055);
      ctx.fillStyle = flashOn ? (flashBlink ? "#ffc5c5" : "#9c7777") : "#e6e6e9";
      for (const [ox2, oy2] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        ctx.save(); ctx.translate(ox2 * ow, oy2 * ow);
        ctx.beginPath(); addBodyPath(); ctx.fill();
        ctx.restore();
      }
      ctx.beginPath(); addBodyPath();
      ctx.fillStyle = flashOn ? (flashBlink ? "#ff4d4f" : "#c73b42") : blue;
      ctx.fill();                          // 同一条 path 一次填充：没有内部接缝
      const dv = WORLD.SNAKE_DIRS[g.turns.length ? g.turns[0] : g.dir];
      if (dv) {
        const hx = ox + (hd.x - camX + 0.5) * cell, hy = oy + (hd.y - camY + 0.5) * cell;
        const ex = -dv.y, ey = dv.x;
        ctx.fillStyle = "#ffffff";
        for (const s of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(hx + dv.x * cell * 0.18 + ex * s * cell * 0.16,
                  hy + dv.y * cell * 0.18 + ey * s * cell * 0.16,
                  Math.max(1.4, cell * 0.072), 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.restore();
    }
    ctx.restore();                       // 结束镜头裁剪

    /* 小地图：灰色线条 + 金色齿轮 + 红虫 + 蓝蛇头，保持极简单色。 */
    if (!smallMap && view.w >= 720 && areaH >= 400) {
      const mw = Math.min(100, w), mh = Math.round(mw * h / w);
      const mx = view.w - mw - 18, my = headPad + 10, msx = mw / w, msy = mh / h;
      ctx.save();
      ctx.fillStyle = "rgba(21,21,23,.86)"; ctx.fillRect(mx - 6, my - 6, mw + 12, mh + 18);
      ctx.strokeStyle = "#3a3a3f"; ctx.lineWidth = 1; ctx.strokeRect(mx - 5.5, my - 5.5, mw + 11, mh + 17);
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic"; ctx.fillStyle = sub; ctx.font = "10px monospace";
      ctx.fillText("MAP " + w + "×" + h, mx, my - 10);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const ch = WORLD.tile(W, x, y);
        if (ch === "#") continue;
        ctx.fillStyle = ch === "t" ? red : ch === "o" ? yellow : "#48484d";
        ctx.fillRect(mx + x * msx, my + y * msy, Math.max(1, msx), Math.max(1, msy));
      }
      ctx.strokeStyle = "rgba(242,242,242,.55)"; ctx.lineWidth = 1;
      ctx.strokeRect(mx + camX * msx, my + camY * msy, visCols * msx, visRows * msy);
      for (const b of W.bugs) { ctx.fillStyle = red; ctx.fillRect(mx + b.x * msx - 1, my + b.y * msy - 1, 3, 3); }
      if (!fail || flashOn) { ctx.fillStyle = flashOn ? "#ff4d4f" : "#5aa1d6"; ctx.fillRect(mx + hd.x * msx - 1, my + hd.y * msy - 1, 3, 3); }
      ctx.restore();
    }

    /* 底部操作提示 */
    ctx.textAlign = "center"; ctx.textBaseline = "alphabetic"; ctx.font = "12px monospace"; ctx.fillStyle = sub;
    ctx.fillText(good
      ? "方向键 / WASD 可转向 · 不操作也会自动走到头 · 每个模块自动存档"
      : "H / J / K = 开火打掉红色方块或甲虫 · 甲虫撞到蛇身会被修复 · 方向键 / WASD 转向",
      view.w / 2, view.h - 16);
    ctx.restore();
  }

  /** 极简齿轮：八齿实心 + 背景色轴孔，慢转。 */
  function snakeGear(cx, cy, r) {
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(time * 0.55);
    ctx.fillStyle = "#ffd43b";
    for (let i = 0; i < 8; i++) {
      ctx.save(); ctx.rotate(i * Math.PI / 4);
      ctx.fillRect(-r * 0.15, -r, r * 0.30, r * 2);
      ctx.restore();
    }
    ctx.beginPath(); ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#151517";
    ctx.beginPath(); ctx.arc(0, 0, r * 0.31, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  /** 极简甲虫剪影：红色椭圆身体 + 小头 + 触角与六条腿。 */
  function snakeBugIcon(cx, cy, r) {
    ctx.save(); ctx.translate(cx, cy);
    ctx.fillStyle = "#e5484d"; ctx.strokeStyle = "#e5484d";
    ctx.lineCap = "round"; ctx.lineWidth = Math.max(1.2, r * 0.16);
    ctx.beginPath(); ctx.ellipse(0, r * 0.10, r * 0.58, r * 0.78, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(0, -r * 0.62, r * 0.36, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-r * 0.2, -r * 0.88); ctx.lineTo(-r * 0.58, -r * 1.28);
    ctx.moveTo(r * 0.2, -r * 0.88); ctx.lineTo(r * 0.58, -r * 1.28);
    for (const sy of [-0.22, 0.18, 0.50]) for (const s of [-1, 1]) {
      ctx.moveTo(s * r * 0.42, sy * r); ctx.lineTo(s * r * 0.95, (sy - 0.24) * r);
    }
    ctx.stroke();
    ctx.restore();
  }
  function reset() {
    memoPlayerReset();
    parts.length = 0;
    leakPtrAnim = null;
    snakeCam = null;
    snakeBurstRef = null;
    snakeGeoRef = null; snakeGeo = null;
    snakePopRef = null; snakePopSeen = 0;
    snakeEmitRef = null; snakeEmitSeen = -1;
    landK = 0; prevGrounded = true;
    bgCache = null; bgSeed = -1;
  }
  function memoPlayerReset() { for (const k in memo) delete memo[k]; cam.init = false; }

  /** 调试：判定箱显隐。带参 = 直接设定（?box=1），无参 = 翻转（仅在 ?box=1 时由 B 键调用） */
  function debugBox(on) {
    showBox = on === undefined ? !showBox : !!on;
    return showBox;
  }

  return { attach, resize, draw, clear, kick, flash, reset, debugBox, view: () => view };
})();

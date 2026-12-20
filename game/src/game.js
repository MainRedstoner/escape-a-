/* ============================================================
 * Escape A÷ · game/src/game.js —— 小游戏的引导层（循环 / 输入 / 状态机 / 存档接线）
 *
 * 逻辑 8 tick/秒（world.js 里写死），画面跟着 rAF 走；
 * 这一层不实现任何规则，只做三件事：喂输入、按节拍调 WORLD.tick、把 W 的变化播报给 UI。
 *
 * 嵌进视觉小说时：把 game/src/*.js 依次 <script> 进根 index.html，
 * 然后 window.BUGFIX.mount(容器元素) 即可；独立双击打开时它自己启动。
 * ============================================================ */
"use strict";

window.BUGFIX = (() => {

  WORLD.bindLevels(window.GAME_LEVELS);

  const STEP = 1 / WORLD.STEP_HZ;
  let W = null;                    // 当前世界
  let li = 0;                      // 准备进入 / 正在打的关卡下标
  let state = "boot";              // title / pick / brief / play / dead / win / end / codex / menu / revert
  let acc = 0, lastT = 0, rafId = 0;
  let prevState = null;            // 图鉴/菜单是从哪个画面打开的，关掉时回哪儿
  const MODAL_OF = { title: "m-title", pick: "m-pick", brief: "m-brief",
                     dead: "m-death", win: "m-win", end: "m-end" };
  let mounted = null;
  let playSec = 0;                 // 本关真实游玩秒数（回档会 rewind W.tick，所以不能用它计时）
  let runDeaths = 0;
  const params = (() => {
    const q = {};
    const s = (window.location && window.location.search || "").replace(/^\?/, "");
    for (const p of s.split("&")) if (p) { const kv = p.split("="); q[kv[0]] = kv.length > 1 ? kv[1] : "1"; }
    return q;
  })();

  /* ?perf=1：右上角显示实测帧率与 RENDER.draw 耗时（只读，不碰玩法） */
  const perfOn = params.perf != null && !/^(0|off|no)$/i.test(params.perf);
  let perfEl = null, perfN = 0, perfDraw = 0, perfT = 0;
  /* 判定箱调试只认 ?box=1：初始是否显示、B 键能不能切换都由它决定。 */
  const boxDev = params.box === "1";
  function perfFrame(dt, drawMs) {
    if (!perfOn) return;
    if (!perfEl) perfEl = document.getElementById("gf-perf");
    if (!perfEl) return;
    perfEl.style.display = "";
    perfN++; perfDraw += drawMs; perfT += dt;
    if (perfT >= 0.5) {
      const fps = Math.round(perfN / Math.max(perfT, 0.001));
      perfEl.textContent = "fps " + fps + " · draw " + (perfDraw / perfN).toFixed(2) + "ms";
      perfN = 0; perfDraw = 0; perfT = 0;
    }
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    const app = document.getElementById("gf-app");
    if (!app) return;              // 嵌进主线时由 BUGFIX.mount() 触发
    init(app);
  }
  function mount(container) {
    let app = document.getElementById("gf-app");
    if (!app) {
      app = document.createElement("div");
      app.id = "gf-app";
      app.className = "gf-mounted";
      const stage = document.createElement("div");
      stage.id = "gf-stage";
      const cv = document.createElement("canvas");
      cv.id = "gf-canvas";
      cv.textContent = "你的浏览器不支持 canvas，玩不了这个小游戏。";
      stage.appendChild(cv);
      app.appendChild(stage);
    }
    if (container && app.parentNode !== container) container.appendChild(app);
    init(app);
    return api;
  }
  function init(app) {
    mounted = app;
    RENDER.debugBox(boxDev);

    UI.init(ctl);
    if (window.GTOUCH) GTOUCH.init();       // 触屏控件层（?touch=1 可强开，仅叠 DOM，不碰存档）
    const cv = document.getElementById("gf-canvas");
    if (cv) RENDER.attach(cv);
    window.addEventListener("keydown", keydown, false);
    window.addEventListener("keyup", U.Input.onKeyUp.bind(U.Input), false);
    /* 失焦 / 切走时清空输入：alt-tab 回来不会带着没松开的键一路走（keyup 收不到） */
    window.addEventListener("blur", () => U.Input.clear(), false);
    document.addEventListener("visibilitychange", () => { if (document.hidden) U.Input.clear(); }, false);
    GSAVE.load();
    if (document.getElementById("gf-m-title")) ctl.openTitle();
    else { state = "brief"; ctl.enterLevel(); }   // 宿主只给了 canvas：跳过弹窗壳，直接可玩
    if (params.level && /^[1-9]\d*$/.test(params.level)) openBrief(Math.min(LEVELS.length - 1, +params.level - 1));
    /* ?phase2=bad|good：测试用的直达参数 —— 无视解锁和简报，从第六关相位 2 的全新一局开始；
     * 只写 ?phase2（值变成 "1"）默认走 bad，也就是 100×80 的依赖迷宫。 */
    if (params.phase2 != null) {
      li = LEVELS.length - 1;
      ctl.enterLevel();
      if (W) {
        W.flags.depsDone = /^(good|g)$/i.test(String(params.phase2));
        WORLD.enterPhase2(W);
      }
    }
    lastT = 0;
    rafId = requestAnimationFrame(frame);
  }

  const LEVELS = window.GAME_LEVELS;

  /* ---------------- 主循环 ---------------- */
  function frame(ts) {
    rafId = requestAnimationFrame(frame);
    const dt = lastT ? Math.min(0.25, (ts - lastT) / 1000) : 0;
    lastT = ts;
    if (state === "play" && W) {
      playSec += dt;
      acc += dt;
      let guard = 0;
      while (acc >= STEP && guard++ < 5) {
        acc -= STEP;
        WORLD.tick(W);
        U.Input.pressed.clear();   // 输入至少被一个 tick 看见，避免 60fps 把按键冲掉
        if (W.player.dead || W.won) break;
      }
      if (acc > STEP * 6) acc = 0;
      UI.hud(W);
    }
    /* 对话框按 rAF 走（逐字），不进 world tick；非游玩状态直接收起来 */
    UI.dialog(state === "play" && W ? W : null, dt);
    if (W) {
      if (perfOn) {
        const t0 = performance.now();
        RENDER.draw(W, dt);
        perfFrame(dt, performance.now() - t0);
      } else RENDER.draw(W, dt);
    } else RENDER.clear();          // 回标题时把上一关的最后一帧擦掉，别留在标题卡后面
  }

  /* ---------------- 输入 ---------------- */
  function keydown(e) {
    GSFX.unlock();
    U.Input.onKeyDown(e);
    const name = U.Input.logical(e.code);
    if (name) handleLogical(name);
  }
  /** 逻辑动作的统一分发：物理键盘和触屏按钮都汇到这里，按当前界面解释。
   *  移动类（left/right/...）不在这消费 —— world.js 每 tick 读 held。 */
  function handleLogical(name) {
    if (name === "box") { if (boxDev) RENDER.debugBox(); return; }   // 只有 ?box=1 时才允许 B 键切判定箱
    if (state === "play") {
      /* 泄漏内部排雷：移动由 world tick 读 hit 消费，这里只放行菜单，屏蔽修/测/log/commit */
      if (W.leakGame) { if (name === "menu") return ctl.openMenu(); return; }
      /* 第 6 关相位 2 的蟒蛇：方向/H/J/K 全交给 world tick 的 hit 消费；这里只放行菜单 */
      if (W.snakeGame) { if (name === "menu") return ctl.openMenu(); return; }
      /* 对话框模态：开着时整局禁操作，只认「空格 / 点击翻台词」。
         空格先把字打完 / 翻下一句；最后一句读完对话框关闭才恢复操作（移动在 world.js 归零）。 */
      if (UI.dialogOpen()) {
        if (name === "commit" && !UI.dialogSkip()) WORLD.talkNext(W);
        return;
      }
      const tut = WORLD.tutNow(W);
      if (tut && tut.wait && name === "commit") { WORLD.tutAck(W); return; }   // 教学卡住的这一步优先于落 commit
      if (name === "fix" || name === "test" || name === "log" ||
          name === "commit") { WORLD.act(W, name); return; }
      if (name === "revert") return ctl.openRevert();
      if (name === "help") return ctl.openCodex();
      if (name === "menu") return ctl.openMenu();
      return;
    }
    if (state === "dead") {
      if (name === "revert" || name === "commit") ctl.revertLatest();
      else if (name === "menu") ctl.openTitle();
      return;
    }
    if (state === "win") {
      if (name === "commit" || name === "menu") (li + 1 < LEVELS.length ? ctl.nextLevel() : ctl.openTitle());
      else if (name === "revert") ctl.restartLevel();
      return;
    }
    if (state === "end") { if (name === "commit" || name === "menu") ctl.openTitle(); return; }
    if (state === "brief") { if (name === "commit") ctl.enterLevel(); else if (name === "menu") ctl.openTitle(); return; }
    if (state === "title") {
      if (name === "commit") ctl.firstLevel();
      else if (name === "help") ctl.openCodex();
      return;
    }
    if (state === "pick") { if (name === "menu" || name === "commit") ctl.openTitle(); return; }
    if (name === "help" && state === "codex") return ctl.closeOverlay();
    if (name === "menu") return ctl.closeOverlay();
  }

  /* ---------------- 关卡进出 ---------------- */
  function freshKinds(lv) {
    const cod = GSAVE.load().codex || {};
    const out = [];
    for (const s of (lv.bugs || [])) {
      if (!cod[s.kind] && BUGS.get(s.kind) && out.indexOf("新甲虫：" + BUGS.get(s.kind).label) < 0) out.push("新甲虫：" + BUGS.get(s.kind).label);
    }
    if ((lv.mode || "top") === "side") out.push("新视角：横版 —— 有重力，A / D 跑、W / ↑ 跳，脚下没东西会掉");
    if (lv.fog && lv.fog.r) out.push("新黑暗：光圈只有 " + lv.fog.r + " 格，记忆只亮 " + (lv.fog.mem || 60) + " 秒");
    const foes = [];
    if (lv.ci) foes.push("CI 红光（每两秒熄一次）");
    if (lv.leak) foes.push("内存泄漏");
    if (lv.ghosts) foes.push("你自己的 history");
    if (foes.length) out.push("新对手：" + foes.join(" / "));
    return out;
  }

  /** 关卡数据改版断路器：level.rev 变了，旧 commit 快照和旧教学进度全部作废。
   *  不做这一步的话，重做第 1 关地图后，老玩家会从旧快照里恢复出一张已经不存在的图。 */
  function syncLevelRev(lv) {
    const st = GSAVE.levelState(lv.id);
    const rev = lv.rev || 1;
    if ((st.rev || 1) === rev) return false;
    st.rev = rev;
    st.commits = [];
    st.tut = null;
    GSAVE.save();
    return true;
  }

  const ctl = {
    firstLevel() { openBrief(0); },
    openTitle() {
      W = null; state = "title";
      UI.hint(null);
      UI.hud(null);               // HUD 跟着清，标题页不该看到上一关的战绩
      try { GSFX.stopHum(); } catch (e) {}
      const p = GSAVE.load(), t = p.total;
      UI.show("m-title");
      UI.progressLine(null, "已解锁 " + (Math.min(p.unlocked, LEVELS.length - 1) + 1) + " / " + LEVELS.length + " 关"
        + " · 累计 commit " + t.commits + " · 死亡 " + t.deaths + " · 回档 " + t.reverts);
    },
    openPick() {
      state = "pick";
      const p = GSAVE.load();
      UI.renderLevels(LEVELS, p, i => openBrief(i));
      UI.pickProgress(p.total.playSec ? "累计游玩 " + U.mmss(p.total.playSec) + " —— 死亡和回档都是进度。" : "第一次来？第 1 关是教学，别跳。");
      UI.show("m-pick");
    },
    enterLevel() {
      const lv = LEVELS[li];
      syncLevelRev(lv);
      const saved = GSAVE.commits(lv.id);
      W = WORLD.create(li);
      /* 教学进度一推进就写进存档 —— 快照不带它（回档不退），但关掉浏览器不能丢 */
      W.onTut = (step, flags) => GSAVE.setTut(lv.id, step, flags);
      W.onToast = (text, tone) => { UI.toast(text, tone); if (tone === "tut") RENDER.flash("white", 0.1); };
      W.onCommit = entry => { GSAVE.recordCommit(lv.id, entry); RENDER.flash("white", 0.25); RENDER.kick(4); };
      /* 第 4 关相位传送：地图整张换掉，渲染缓存 / 相机跟着重置，白闪 + 震屏当传送演出 */
      W.onPhase = kind => { RENDER.reset(); RENDER.flash("white", 0.6); RENDER.kick(6); };
      W.onDeath = why => {
        state = "dead"; runDeaths++;
        GSAVE.bumpDeath(lv.id); GSAVE.noteCodex(W.seenKinds);
        RENDER.kick(14); RENDER.flash("red", 0.6); GSFX.play("fall");
        UI.death(W, i => doRevert(i));
      };
      W.onWin = () => {
        const achv = window.ACHIEVE ? ACHIEVE.forLevel(W) : [];
        GSAVE.noteCodex(W.seenKinds);
        const hasNext = li + 1 < LEVELS.length;
        GSAVE.finishLevel(lv.id, { deaths: runDeaths, reverts: W.reverted, sec: playSec,
                                   kills: W.kills, nextIndex: hasNext ? li + 1 : LEVELS.length });
        RENDER.flash("white", 0.7);
        state = hasNext ? "win" : "end";
        try { GSFX.stopHum(); } catch (e) {}
        if (hasNext) UI.win(lv, { sec: playSec, deaths: runDeaths, reverts: W.reverted, entropy: W.entropy, kills: W.kills }, hasNext, achv);
        else UI.end(GSAVE.load(), GSAVE.load().total, achv);
      };
      playSec = 0; runDeaths = 0; acc = 0;
      if (saved.length) {
        WORLD.restore(W, saved[saved.length - 1].snap);
        /* 快照不再携带 commitLog（避免自我嵌套），这里把磁盘上的 commit 接回去 */
        for (const c of saved) {
          if (c.cx == null) { c.cx = Math.floor(c.x || 0); c.cy = Math.floor(c.y || 0); }
        }
        W.commitLog = W.commitLog.slice(0, 1).concat(saved);
        UI.toast("从上一个 commit " + saved[saved.length - 1].hash + " 继续", "good");
      }
      /* 教学进度从存档接回来：快照故意不带 tutStep/tutFlags，所以要在恢复之后再写 */
      const tut = GSAVE.levelState(lv.id).tut;
      if (tut) {
        W.tutStep = Math.min(tut.step | 0, W.tut.length);
        W.tutFlags = Object.assign({}, tut.flags || {});
        /* 台词进度不存盘：续关恢复后把当前这句从头放一遍 */
        W.talkStep = -1; W.talkLine = 0;
      }
      state = "play";
      UI.show(null);
      try { GSFX.startHum(); } catch (e) {}
      RENDER.reset();
      UI.hud(W);
    },
    restartLevel() {
      GSAVE.levelState(LEVELS[li].id).commits = [];
      GSAVE.save();
      ctl.enterLevel();
    },
    nextLevel() {
      if (li + 1 >= LEVELS.length) return ctl.openTitle();
      openBrief(li + 1);
    },
    restartAll() { GSAVE.load().unlocked = 0; GSAVE.save(); openBrief(0); },
    revertLatest() {
      if (!W) return;
      doRevert(W.commitLog.length - 1);
    },
    /** 对话框点击入口：先补完正在打的字，再翻下一句 */
    talkNext() {
      if (!W || state !== "play") return;
      if (UI.dialogSkip()) return;
      WORLD.talkNext(W);
    },
    openMenu() { if (state !== "play") return; prevState = state; state = "menu"; UI.show("m-menu"); },
    openRevert() { if (state !== "play") return; prevState = state; state = "revert"; UI.commitRows(document.getElementById("gf-revert-commits"), W, i => doRevert(i)); UI.show("m-revert"); },
    openCodex() {
      if (state === "codex") return ctl.closeOverlay();
      prevState = state; state = "codex";
      UI.codex(W ? W.seenKinds : {}, GSAVE.load());
    },
    closeOverlay() {
      if (state !== "codex" && state !== "menu" && state !== "revert") return;
      const back = prevState || (W ? "play" : "title");
      state = back;
      UI.show(MODAL_OF[back] || null);
      if (back === "play") UI.hud(W);
    },
    wipeProgress() {
      GSAVE.clearAll();
      GSAVE.save();
      ctl.openTitle();
    }
  };

  function openBrief(i) {
    li = U.clamp(i, 0, LEVELS.length - 1);
    const p = GSAVE.load();
    if (li > p.unlocked) li = 0;
    const lv = LEVELS[li];
    state = "brief";
    syncLevelRev(lv);                 // 改过版的关卡不再恢复旧快照
    UI.brief(lv, freshKinds(lv));
    const saved = GSAVE.commits(lv.id);
    UI.briefLabel(saved.length ? "继续（Enter）· 已有 " + saved.length + " 个 commit" : "进入（Enter）");
    UI.show("m-brief");
  }

  function doRevert(n) {
    if (!W) return;
    if (WORLD.revert(W, n)) {
      state = "play";
      UI.show(null);
      RENDER.reset();
      UI.hud(W);
    }
  }

  const api = { mount, boot, ctl, get state() { return state; }, get world() { return W; },
                LEVELS, start: () => ctl.enterLevel(),
                /** 触屏按钮入口：code 传 base 表的物理键名，等价于敲一下这个键 */
                key(code) { GSFX.unlock(); U.Input.touchDown(code); const n = U.Input.logical(code); if (n) handleLogical(n); },
                keyUp: code => U.Input.touchUp(code) };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, false);
  else boot();

  return api;
})();

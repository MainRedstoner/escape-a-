/* ============================================================
 * Escape A÷ · game/src/ui.js —— 小游戏的 DOM 层（HUD / 弹窗 / 图鉴 / 日志）
 *
 * Canvas 只画世界，其余全是 DOM：文字多、要能选、要能滚，用 DOM 便宜得多。
 * 这里不含游戏规则 —— 一切状态从 W（world.js 的世界对象）读，
 * 一切玩家意图通过控制器 G（game.js）回调出去。
 * 对话框只负责播：台词 / 说话人 / 逐字进度由 world.talkNow() 给，头像在 game/assets/avatars/。
 * ============================================================ */
"use strict";

window.UI = (() => {

  const IDS = ["app", "stage", "canvas", "hud", "lvl", "bugs", "tests", "commits",
               "reverts", "mode", "time", "toasts", "hint",
               "talk", "talk-img", "talk-name", "talk-text", "talk-next",
               "m-title", "m-pick", "m-brief", "m-death", "m-win", "m-end", "m-codex", "m-menu", "m-revert",
               "start", "pick", "wipe", "undo-wipe", "levels", "pick-back", "pick-commits", "title-commits",
               "brief-name", "brief-text", "brief-new", "brief-go",
               "death-title", "death-why", "death-commits", "death-latest", "death-restart", "death-title-btn",
               "win-stats", "win-achv", "win-note", "win-next", "win-replay", "win-title",
               "end-stats", "end-achv", "end-title", "end-again",
               "codex-bugs", "codex-tiles", "codex-back",
               "menu-resume", "menu-revert", "menu-replay", "menu-pick", "menu-title",
               "revert-commits", "revert-back"];
  const el = {};
  let G = null;                 // 控制器：game.js 提供的回调集合
  let wipeArmed = 0;            // 清空进度的二次确认截止时间戳（0 = 未武装）

  /* ---------------- 对话 ---------------- */
  /* 头像直接搬自本机 dsh-tui 的像素立绘（DeepSeek 鲸鱼娘 / Claude 橙发女孩），
     已经缩成 144×144 的本地 PNG，file:// 直开、零网络。 */
  const TALKERS = {
    deepseek: { name: "DeepSeek", color: "#7cf3b0", img: "assets/avatars/deepseek.png" },
    claude:   { name: "Claude",   color: "#ff9a6a", img: "assets/avatars/claude.png" }
  };
  const talk = { key: "", line: null, text: "", shown: 0, visible: false, who: "" };

  function node(k) { return document.getElementById("gf-" + k); }

  /* ---------------- 初始化 ---------------- */
  function init(controller) {
    G = controller;
    for (const k of IDS) el[k] = node(k);
    on("start", () => G.firstLevel());
    on("pick", () => G.openPick());
    /* 清空进度要连点两次（4 秒内），第一次只把按钮改成确认态 —— 误点一下不该直接删档 */
    on("wipe", () => {
      const btn = el.wipe;
      if (!btn) return;
      const now = Date.now();
      if (wipeArmed && now - wipeArmed < 4000) {
        wipeArmed = 0;
        btn.textContent = "清空进度";
        G.wipeProgress();
        return;
      }
      wipeArmed = now;
      btn.textContent = "再点一次确认清空";
      setTimeout(() => {
        if (wipeArmed === now) { wipeArmed = 0; btn.textContent = "清空进度"; }
      }, 4000);
    });
    on("undo-wipe", () => {
      if (window.GSAVE && GSAVE.restoreBackup()) {
        G.openTitle();
        toast("上次清空的档已恢复", "good");
      }
    });
    on("pick-back", () => G.openTitle());
    on("brief-go", () => G.enterLevel());
    on("death-latest", () => G.revertLatest());
    on("death-restart", () => G.restartLevel());
    on("death-title-btn", () => G.openTitle());
    on("win-next", () => G.nextLevel());
    on("win-replay", () => G.restartLevel());
    on("win-title", () => G.openTitle());
    on("end-title", () => G.openTitle());
    on("end-again", () => G.restartAll());
    on("codex-back", () => G.closeOverlay());
    on("menu-resume", () => G.closeOverlay());
    on("menu-revert", () => G.openRevert());
    on("menu-replay", () => G.restartLevel());
    on("menu-pick", () => G.openPick());
    on("menu-title", () => G.openTitle());
    on("revert-back", () => G.closeOverlay());
    /* 对话框本身也是推进按钮：触屏没键盘时点它继续 */
    if (el.talk) el.talk.addEventListener("click", ev => {
      if (ev && ev.preventDefault) ev.preventDefault();
      GSFX.play("ui");
      if (G && G.talkNext) G.talkNext();
    });
  }
  function on(key, fn) {
    if (!el[key]) return;
    el[key].addEventListener("click", ev => {
      if (ev && ev.target && ev.target.blur) ev.target.blur();   // 否则下一次 Enter 会又触发这个按钮
      GSFX.play("ui");
      fn();
    });
  }

  /* ---------------- 弹窗 ---------------- */
  const MODALS = ["m-title", "m-pick", "m-brief", "m-death", "m-win", "m-end", "m-codex", "m-menu", "m-revert"];
  function show(which) {
    talkHide();                       // 任何弹窗都盖住对话框，别让两套 UI 叠在一起
    for (const m of MODALS) {
      if (!el[m]) continue;
      if (m === which) el[m].classList.add("gf-on");
      else el[m].classList.remove("gf-on");
    }
    /* 弹窗开着就把触屏按键层收起来（gf-touch 类在 touch.js 里打） */
    if (el.app) el.app.classList.toggle("gf-ui-open", !!which);
    /* 结算 / 菜单等弹窗盖上来时退出演出样式（比如玩家刚好站在 PR 上、演出中直接过关） */
    if (el.app && which) el.app.classList.remove("gf-cine");
    /* 有清空前的备份时，标题页才露出「恢复上次清空的进度」 */
    if (el["undo-wipe"]) el["undo-wipe"].style.display =
      (which === "m-title" && window.GSAVE && GSAVE.hasBackup()) ? "" : "none";
    hint(which === "m-title" ? null : "on");
  }
  function hint(state) {
    if (!el.hint) return;
    const touch = el.app && el.app.classList.contains("gf-touch");
    if (state === null) { el.hint.textContent = touch ? "" : "WASD 移动 · 横版 A/D 跑 W 跳 S 下穿 · H 修 · K 测试 · J console.log · 空格 commit · U 回档 · O 图鉴 · Esc 菜单 · B 判定箱"; return; }
    el.hint.textContent = state === "on"
      ? (touch ? "左下摇杆：万向移动 · 推远加速 · 上推跳 / 下拉下穿 · 右下 修 / 测 / log / commit"
               : "Esc 菜单 · O 图鉴 · B 判定箱")
      : "";
  }

  /* ---------------- 对话框 ----------------
   * 教学步骤的 say 由 world.talkNow() 给出，这里只负责播：头像 / 名字 / 逐字 / 继续提示。
   * 模态：对话框开着时整局禁操作（game.js 挡动作键、world.js 移动归零），空格 / 点击翻台词。 */
  function talkHide() {
    talk.visible = false;
    talk.key = "";
    if (el.talk) el.talk.style.display = "none";
    if (el.app) el.app.classList.remove("gf-talk-open");
  }
  function talkPaint(line) {
    const id = TALKERS[line.who] ? line.who : "deepseek";
    const who = TALKERS[id];
    talk.who = id;
    talk.visible = true;
    if (el.talk) {
      el.talk.style.display = "";
      el.talk.style.setProperty("--gf-talk-accent", who.color);
      el.talk.setAttribute("data-who", id);
    }
    if (el["talk-img"]) {
      if (el["talk-img"].getAttribute("src") !== who.img) el["talk-img"].src = who.img;
      el["talk-img"].alt = who.name;
    }
    if (el["talk-name"]) {
      el["talk-name"].textContent = who.name;
      el["talk-name"].style.color = who.color;
    }
    if (el.app) el.app.classList.add("gf-talk-open");
  }
  function dialog(W, dt) {
    if (!W) { talkHide(); return; }
    const line = WORLD.talkNow(W);
    if (!line) { talkHide(); return; }
    const key = line.step + ":" + line.i;
    if (key !== talk.key) {
      talk.key = key;
      talk.line = line;
      talk.text = line.text;
      talk.shown = 0;
      talkPaint(line);
    }
    talk.shown = Math.min(talk.text.length, talk.shown + Math.max(0, dt || 0) * 46);
    const n = Math.floor(talk.shown);
    if (el["talk-text"]) {
      const sub = talk.text.slice(0, n);
      if (el["talk-text"].textContent !== sub) el["talk-text"].textContent = sub;
    }
    const done = n >= talk.text.length;
    if (el["talk-next"]) {
      el["talk-next"].textContent = done
        ? (line.wait ? "空格 / 点击继续 ▼" : "空格 / 点击关闭 ▼")
        : "▌";
      el["talk-next"].classList.toggle("gf-done", done);
    }
  }
  function dialogOpen() { return !!talk.visible; }
  /** 第一次按空格：把正在打的字一次性写完；已经写完就返回 false，让调用方翻下一页 */
  function dialogSkip() {
    if (!talk.visible || !talk.line) return false;
    if (talk.shown >= talk.text.length) return false;
    talk.shown = talk.text.length;
    if (el["talk-text"]) el["talk-text"].textContent = talk.text;
    if (el["talk-next"]) {
      el["talk-next"].textContent = talk.line.wait ? "空格 / 点击继续 ▼" : "空格 / 点击关闭 ▼";
      el["talk-next"].classList.add("gf-done");
    }
    return true;
  }
  function dialogHide() { talkHide(); }

  /* ---------------- HUD ---------------- */
  function hud(W) {
    if (!el.lvl) return;
    /* 双蛇相扣演出时给 app 挂个标记：CSS 把飘字挪到舞台下面，别糊住双蛇徽 */
    if (el.app) {
      el.app.classList.toggle("gf-cine", !!(W && W.snakes));
      el.app.classList.toggle("gf-snake", !!(W && W.snakeGame));
    }
    if (!W) {                       // 回标题：把上一关的战绩擦干净
      el.lvl.textContent = "—";
      el.bugs.textContent = "0"; el.bugs.className = "gf-val";
      el.tests.textContent = "0";
      el.commits.textContent = "0";
      el.reverts.textContent = "—";
      el.mode.textContent = "—";
      el.time.textContent = "00:00";
      return;
    }
    const left = W.bugs.length;
    el.lvl.textContent = W.name;
    el.bugs.textContent = left;
    el.bugs.className = "gf-val" + (left === 0 ? " gf-good" : "");
    el.tests.textContent = W.tools.test;
    el.commits.textContent = Math.max(0, W.commitLog.length - 1);
    el.reverts.textContent = W.reverted + " / 熵 " + W.entropy;
    el.mode.textContent = W.mode === "side" ? (W.gravity > 0 ? "横版" : "横版·倒立") : "俯视";
    el.time.textContent = U.mmss(W.tick * WORLD.DT);
  }

  /* ---------------- 飘字 ---------------- */
  function toast(text, tone) {
    const box = el.toasts;
    if (!box) return;
    const d = document.createElement("div");
    d.className = "gf-toast gf-" + (tone === "tut" ? "good" : tone || "warn");
    d.textContent = text;
    box.appendChild(d);
    while (box.childNodes.length > 4) box.removeChild(box.firstChild);
    setTimeout(() => { if (d.parentNode) d.parentNode.removeChild(d); }, 4200);
  }

  /* ---------------- 选关 ---------------- */
  function renderLevels(levels, progress, cb) {
    const box = el.levels;
    if (!box) return;
    box.textContent = "";
    levels.forEach((lv, i) => {
      const st = progress.levels[lv.id] || { done: false, bestSec: 0 };
      const b = document.createElement("button");
      b.className = "gf-level" + (st.done ? " gf-cleared" : "");
      b.disabled = i > progress.unlocked;
      const n = document.createElement("span");
      n.className = "gf-n";
      n.textContent = "第 " + (i + 1) + " 关 · " + lv.name.replace(/^第 \d+ 关 · /, "") + (b.disabled ? " 🔒" : "");
      const d = document.createElement("span");
      d.className = "gf-d";
      d.textContent = (lv.mode === "side" ? "横版" : "俯视")
        + " · 虫 " + ((lv.bugs || []).length)
        + " · 事件 " + ((lv.events || []).length)
        + (st.done ? " · 最好 " + U.mmss(st.bestSec) : st.deaths ? " · 死了 " + st.deaths + " 次" : "");
      b.appendChild(n); b.appendChild(d);
      b.addEventListener("click", () => { GSFX.play("uiOk"); cb(i); });
      box.appendChild(b);
    });
  }

  /* ---------------- 开场简报 ---------------- */
  function brief(lv, fresh) {
    if (!el["brief-name"]) return;
    el["brief-name"].textContent = lv.name;
    el["brief-text"].textContent = lv.brief || "";
    const box = el["brief-new"];
    box.textContent = "";
    box.style.display = fresh && fresh.length ? "" : "none";
    if (fresh && fresh.length) box.textContent = "第一次见到：\n" + fresh.join("\n");
  }
  function briefLabel(text) { if (el["brief-go"]) el["brief-go"].textContent = text; }

  /* ---------------- commit 列表（死亡 / 菜单回档共用） ---------------- */
  function commitRows(box, W, onPick) {
    if (!box) return;
    box.textContent = "";
    const log = W.commitLog;
    if (!log.length) {
      const d = document.createElement("div");
      d.className = "gf-commit";
      d.textContent = "没有可回的 commit —— 找到 -o- 按 空格 落一个。";
      box.appendChild(d);
      return;
    }
    for (let i = log.length - 1; i >= 0; i--) {
      const c = log[i];
      const d = document.createElement("div");
      d.className = "gf-commit" + (c.stashed ? " gf-stashed" : "") + (i === log.length - 1 ? " gf-current" : "");
      const h = document.createElement("span"); h.className = "gf-h"; h.textContent = c.hash;
      const m = document.createElement("span"); m.className = "gf-m";
      m.textContent = c.msg + " · 虫 " + c.bugs + " · 已修 " + c.kills;
      const t = document.createElement("span"); t.className = "gf-t"; t.textContent = U.mmss(c.turn * WORLD.DT);
      d.appendChild(h); d.appendChild(m); d.appendChild(t);
      if (!c.stashed) d.addEventListener("click", () => { GSFX.play("uiOk"); onPick(i); });
      box.appendChild(d);
    }
  }

  /* ---------------- 死亡 / 过关 / 全通 ---------------- */
  function death(W, onPick) {
    if (el["death-title"]) {
      el["death-title"].textContent = W.dead_text || "Segmentation fault";
      el["death-why"].textContent = "死因：" + (W.dead_why || "撞上甲虫");
      commitRows(el["death-commits"], W, onPick);
      const last = W.commitLog[W.commitLog.length - 1];
      el["death-latest"].textContent = last ? "回到 " + last.hash + "（U）" : "没有 commit 可回（U）";
      el["death-latest"].disabled = !last || !!last.stashed;
    }
    show("m-death");
  }

  /* 成就只在过关弹窗里出现：每关独立、只算这一局，不写 GSAVE。 */
  function achvBlock(box, list) {
    if (!box) return;
    box.textContent = "";
    box.style.display = list && list.length ? "" : "none";
    if (!list || !list.length) return;
    const got = list.filter(a => a.got).length;
    const h = document.createElement("div");
    h.className = "gf-achv-head";
    h.textContent = "本局成就  " + got + " / " + list.length;
    box.appendChild(h);
    const grid = document.createElement("div");
    grid.className = "gf-achv-list";
    for (const a of list) {
      const it = document.createElement("div");
      it.className = "gf-achv-item " + (a.got ? "gf-achv-got" : "gf-achv-miss");
      const mark = document.createElement("span");
      mark.className = "gf-achv-mark"; mark.textContent = a.got ? "★" : "☆";
      const body = document.createElement("div");
      const nm = document.createElement("div");
      nm.className = "gf-achv-name"; nm.textContent = a.name;
      const ds = document.createElement("div");
      ds.className = "gf-achv-desc"; ds.textContent = a.desc;
      body.appendChild(nm); body.appendChild(ds);
      it.appendChild(mark); it.appendChild(body); grid.appendChild(it);
    }
    box.appendChild(grid);
  }

  function win(lv, stats, hasNext, achv) {
    if (el["win-stats"]) {
      el["win-stats"].textContent =
        "用时 " + U.mmss(stats.sec) + " · 死亡 " + stats.deaths + " 次 · 回档 " + stats.reverts +
        " 次（熵 " + stats.entropy + "）· 修掉 " + stats.kills + " 只甲虫";
      achvBlock(el["win-achv"], achv);
      el["win-note"].textContent = hasNext ? "下一关会更阴 —— 山是有记忆的。" : "";
      el["win-next"].style.display = hasNext ? "" : "none";
      el["win-next"].textContent = hasNext ? "下一关（Enter）" : "已到底";
    }
    show("m-win");
  }

  function end(progress, total, achv) {
    if (el["end-stats"]) {
      el["end-stats"].textContent =
        "六关全部合入 main\n" +
        "总用时 " + U.mmss(total.playSec) + "\n" +
        "总死亡 " + total.deaths + " · 总回档 " + total.reverts + "\n" +
        "修掉的甲虫 " + total.kills + " 只\n" +
        "落过的 commit " + total.commits + " 个\n" +
        "图鉴收录 " + Object.keys(progress.codex || {}).length + " / " + Object.keys(BUGS.KINDS).length + " 种";
      achvBlock(el["end-achv"], achv);
    }
    show("m-end");
  }

  /* ---------------- 图鉴 ---------------- */
  function codex(seen, progress) {
    const known = k => !!(seen && seen[k]) || !!(progress.codex && progress.codex[k]);
    if (el["codex-bugs"]) {
      const bx = el["codex-bugs"];
      bx.textContent = "";
      for (const kind in BUGS.KINDS) {
        const k = BUGS.KINDS[kind], ok = known(kind);
        const d = document.createElement("div");
        d.className = "gf-codex-item" + (ok ? "" : " gf-unknown");
        const dot = document.createElement("span");
        dot.className = "gf-dot";
        dot.style.background = ok ? "#7cf3b0" : "#2c3a33";
        d.appendChild(dot);
        const b = document.createElement("b");
        b.textContent = ok ? k.label : "？？？";
        d.appendChild(b);
        d.appendChild(document.createTextNode(" — " + (ok ? k.hint : "还没见过这种虫。")));
        bx.appendChild(d);
      }
    }
    if (el["codex-tiles"]) {
      const tx = el["codex-tiles"];
      tx.textContent = "";
      for (const ch of TILES.CHARS) {
        const d0 = TILES.DEFS[ch];
        if (!d0 || d0.void || ch === " ") continue;
        const d = document.createElement("div");
        d.className = "gf-codex-item";
        const b = document.createElement("b");
        b.textContent = "「" + TILES.lookOf(ch) + "」 " + d0.label;
        d.appendChild(b);
        d.appendChild(document.createTextNode(" — " + (d0.hint || "")));
        tx.appendChild(d);
      }
    }
    show("m-codex");
  }

  /* ---------------- 标题页的进度 ---------------- */
  function progressLine(W0, text) {
    const box = el["title-commits"] || el["pick-commits"];
    if (!box) return;
    box.textContent = text;
  }
  function pickProgress(text) { if (el["pick-commits"]) el["pick-commits"].textContent = text; }

  return { init, show, hud, toast, renderLevels, brief, briefLabel,
           commitRows, death, win, end, codex, progressLine, pickProgress, hint,
           dialog, dialogOpen, dialogSkip, dialogHide, el: () => el };
})();

/* ============================================================
 * Escape A÷ · game/src/bugs.js —— 甲虫（bug）种类与 AI
 *
 * 一只虫 = 一条纯数据 { kind, x, y, cd, hp, tested, frozen, stun, ... }，
 * 世界状态要能整份 JSON 快照（commit 回档），所以这里不存函数、不存引用。
 * 行为由下面的 KINDS[kind].ai(W, b) 决定，W 是 world.js 给的窄接口：
 *   W.tile(x,y) 真地块字符   W.bugBlock(b,x,y) 这只虫能不能站
 *   W.player                 玩家 {x,y}
 *   W.spawn(kind,x,y)        长一只新的
 *   W.observed(x,y)          这个格子此刻是否被「观测」（在光源圆内 / 灯下）
 *   W.move(b,dx,dy)          走一步（横版里逆重力方向会被物理层拒绝）
 *   W.mode / W.gravity       "top"|"side" / ±1；W.support(x,y) 与玩家同尺的支撑面
 *   W.toast / W.sfx / W.rng
 *
 * 横版行为约定：虫只水平移动，竖直方向交给 bugGravity（与玩家同一套支撑判定）。
 * 巡逻虫（walk/legacy）在悬崖掉头；复现虫水平追人、够不着就等；跳虫瞬移落点必须有支撑。
 * ============================================================ */
"use strict";

window.BUGS = (() => {

  const T = 60;              // 逻辑 tick / 秒（与 world.js 的 STEP_HZ 一致）
  const S = T / 8;           // 下面 speed/jump 等仍是 8Hz 时代的设计值，这里换算成 60Hz tick

  /** 步进节奏抖动：在 ±20% 里取种子随机（必须走 W.rnd，随快照回档重放一致）。
   *  巡逻不再像节拍器——每一只虫都按自己的节奏爬，渲染层的滑行时长也跟着这段真实间隔走。 */
  function stepCd(W, k) {
    return Math.max(1, Math.round(k.speed * S * (0.8 + 0.4 * W.rnd())));
  }

  /** 带 range 的虫围着出生点巡逻（教学关的祖传虫不能一口气走没影）。
   *  hx/hy 是 makeBug 里的出生格；旧快照没有就当场补上，回档也能用。 */
  function clampPatrol(b) {
    if (!b.range) return;
    if (b.hx == null) { b.hx = b.x; b.hy = b.y; }
    if (b.dx && Math.abs(b.x + b.dx - b.hx) > b.range) b.dx = -b.dx;
    if (b.dy && Math.abs(b.y + b.dy - b.hy) > b.range) b.dy = -b.dy;
  }

  /** 横版巡逻：只水平走，前方是悬崖（脚下无支撑）就掉头，别走出平台悬在半空。
   *  撞墙 / 坑由 move 失败兜底掉头。支撑面与玩家同一把尺（W.support）。 */
  function sidePatrol(W, b) {
    b.dy = 0;
    const dx = b.dx || 1;
    const nx = b.x + dx;
    if (!W.bugBlock(b, nx, b.y) && !W.support(nx, b.y + W.gravity)) b.dx = -dx;
    if (!W.move(b, b.dx || 1, 0)) { b.dx = -(b.dx || 1); W.move(b, b.dx, 0); }
  }

  /* ---------------- 种类表 ---------------- */
  const KINDS = {
    docile: {
      label: "教学虫", hint: "第一关的道具虫：爬得慢，专门让你认识死亡和回档。",
      speed: 10, lethal: true,
      ai(W, b) {
        if (b.cd-- > 0) return;
        b.cd = stepCd(W, this);
        const p = W.player;
        if (Math.abs(p.x - b.x) + Math.abs(p.y - b.y) > 7) {         // 太远就原地晃悠
          if (!W.move(b, b.dx, b.dy)) { b.dx = -b.dx; b.dy = -b.dy; }
          return;
        }
        const dx = Math.sign(p.x - b.x), dy = Math.sign(p.y - b.y);
        if (!W.move(b, dx, 0)) W.move(b, 0, dy);
      }
    },
    walk: {
      label: "游荡甲虫", hint: "顺着一条道来回爬，撞到代码墙就掉头。",
      speed: 8, lethal: true,
      ai(W, b) {
        if (b.cd-- > 0) return;
        b.cd = stepCd(W, this);
        clampPatrol(b);
        if (W.mode === "side") { sidePatrol(W, b); return; }
        if (!W.move(b, b.dx, b.dy)) { b.dx = -b.dx; b.dy = -b.dy; W.move(b, b.dx, b.dy); }
      }
    },
    chase: {
      label: "复现虫", hint: "你一动它就动；只要你待在光里，它永远知道你在哪。",
      speed: 3, lethal: true,
      ai(W, b) {
        if (b.cd-- > 0) return;
        b.cd = stepCd(W, this);
        const p = W.player;
        const d = Math.abs(p.x - b.x) + Math.abs(p.y - b.y);
        if (W.mode === "side") {
          /* 横版只水平追：够不着（玩家在高台上）就在下面等着，不原地上下弹跳。
             悬崖不掉头 —— 它会跟着你跳下去，摔落由重力接管。 */
          if (d > 9 || !W.observed(b.x, b.y)) {
            if (!W.move(b, b.dx || 1, 0)) { b.dx = -(b.dx || 1); W.move(b, b.dx, 0); }
            return;
          }
          const dx = Math.sign(p.x - b.x);
          if (dx) W.move(b, dx, 0);
          return;
        }
        if (d > 9 || !W.observed(b.x, b.y)) {          // 看不见你时就原地瞎逛
          if (!W.move(b, b.dx, b.dy)) { b.dx = 1; b.dy = 0; W.move(b, 1, 0) || W.move(b, -1, 0) || W.move(b, 0, 1) || W.move(b, 0, -1); }
          return;
        }
        const dx = Math.sign(p.x - b.x), dy = Math.sign(p.y - b.y);
        // 优先走能缩短距离的那条轴，走不通换另一条
        const tries = Math.abs(p.x - b.x) >= Math.abs(p.y - b.y)
          ? [[dx, 0], [0, dy], [-dy, 0], [0, -dx]]
          : [[0, dy], [dx, 0], [-dx, 0], [0, -dy]];
        for (const [mx, my] of tries) if (mx || my) { if (W.move(b, mx, my)) return; }
      }
    },
    legacy: {
      label: "祖传虫", hint: "「改 1 行 · 炸 47 处」本尊。没盖测试就删它，立刻原地长出两只。",
      speed: 12, lethal: true, needsTest: true,
      ai(W, b) {
        if (b.cd-- > 0) return;
        b.cd = stepCd(W, this);
        clampPatrol(b);
        if (W.mode === "side") { sidePatrol(W, b); return; }
        if (!W.move(b, b.dx, b.dy)) { b.dx = -b.dx; b.dy = -b.dy; W.move(b, b.dx, b.dy); }
      }
    },
    breeder: {
      label: "繁殖虫", hint: "趴着不动，只管产卵。不清掉它，甲虫只会越来越多。",
      speed: 0, lethal: true, lays: 14,
      ai(W, b) {
        if (b.cd-- > 0) return;
        b.cd = this.lays * T;
        const spots = [[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0]];
        for (const [dx, dy] of W.shuffle(spots.slice())) {
          if (W.spawn("egg", b.x + dx, b.y + dy)) return;
        }
      }
    },
    egg: {
      label: "虫卵", hint: "过一会儿就孵化。趁它还没腿，一脚踩死最划算。",
      speed: 0, lethal: false, hatch: 18,
      ai(W, b) {
        if (b.cd-- <= 0) { W.remove(b); W.spawn("walk", b.x, b.y); W.sfx("hatch"); W.toast("虫卵孵化了", "warn"); }
      }
    },
    jumper: {
      label: "跳虫", hint: "不按路线走，隔一会儿直接跳到脸上 —— 它读过你的 commit。",
      speed: 4, lethal: true, jump: 40,
      ai(W, b) {
        if (b.jumpCd != null) b.jumpCd--;
        if (b.jumpCd == null) b.jumpCd = Math.round(this.jump * S);
        if (b.jumpCd <= 0) {
          b.jumpCd = Math.round(this.jump * S);
          const p = W.player;
          for (const [dx, dy] of W.shuffle([[3, 0], [-3, 0], [0, 3], [0, -3], [2, 2], [-2, 2], [2, -2], [-2, -2], [1, 0], [-1, 0]])) {
            const tx = p.x + dx, ty = p.y + dy;
            if (W.bugBlock(b, tx, ty)) continue;
            /* 横版落点必须有支撑：瞬移进半空再慢慢飘下来不像袭击，像事故 */
            if (W.mode === "side" && !W.support(tx, ty + W.gravity)) continue;
            W.place(b, tx, ty); W.sfx("glitch"); b.justJumped = Math.round(3 * S); return;
          }
        }
        if (b.justJumped > 0) { b.justJumped--; return; }
        if (b.cd-- > 0) return;
        b.cd = stepCd(W, this);
        const p = W.player, dx = Math.sign(p.x - b.x), dy = Math.sign(p.y - b.y);
        if (W.mode === "side") { if (!W.move(b, dx, 0)) W.move(b, -dx, 0); return; }
        if (!W.move(b, dx, 0) && !W.move(b, 0, dy)) W.move(b, -dx, 0);
      }
    },
    heisen: {
      label: "海森堡虫", hint: "只在黑暗里现形；一旦被光照到就当场卡住。观测决定它存不存在。",
      speed: 4, lethal: true, ghost: true, invisible: true,
      ai(W, b) {
        if (W.observed(b.x, b.y)) { b.frozen = Math.round(4 * S); return; }   // 被观测 → 停滞，此时才杀得掉
        if (b.cd-- > 0) return;
        b.cd = stepCd(W, this);
        const p = W.player;
        const dx = Math.sign(p.x - b.x), dy = Math.sign(p.y - b.y);
        if (Math.abs(p.x - b.x) + Math.abs(p.y - b.y) <= 10) { W.move(b, dx, 0) || W.move(b, 0, dy); return; }
        if (b.rx == null) { b.rx = W.rnd() < 0.5 ? 1 : 0; }
        if (b.rx) W.move(b, Math.sign(b.dx || 1), 0) || (b.rx = 0);
        else W.move(b, 0, Math.sign(b.dy || 1)) || (b.rx = 1);
      }
    },
    crawler: {
      label: "爬墙虫", hint: "藏进天花板的方块里，等你从下面经过才随机扑出一只 —— 抬头看是没用的。没触发时 CI 也扫不到它。",
      speed: 2, lethal: true, sideOnly: true,
      ai() {
        /* 爬墙虫是潜伏陷阱：开局不建实体（world.W.crawlers），触发时才生成随机甲虫。
         * 这里刻意什么都不做。 */
      }
    },
    timer: {
      label: "定时虫", hint: "它在倒数。炸了以后十字方向三格内全灭，并且裂成三只。",
      speed: 0, lethal: true, fuse: 16,
      ai(W, b) {
        b.fuse = b.fuse == null ? this.fuse * T : b.fuse - 1;
        if (b.fuse % T < 1 && b.fuse < 5 * T) W.sfx("tick");
        if (b.fuse <= 0) {
          b.detonating = true;      // 自己炸的：不算拆弹
          W.explode(b.x, b.y, 3, "定时虫炸了");
          W.remove(b);
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1]]) if (!W.spawn("walk", b.x + dx, b.y + dy)) { /* 挤不下就算了 */ }
        }
      }
    },
    boss: {
      label: "祖传本体", hint: "三管血。盖过测试每修一下掉 1 管、只放 1 只甲虫；没盖测试只掉半管（共 6 次）并放 4 只；每次修完测试都会失效。",
      speed: 7, lethal: true, needsTest: true, hp: 3,
      ai(W, b) {
        if (b.cd-- > 0) return;
        b.cd = stepCd(W, this);
        const p = W.player;
        const dx = Math.sign(p.x - b.x), dy = Math.sign(p.y - b.y);
        if (W.mode === "side") { if (dx) W.move(b, dx, 0); return; }
        if (!W.move(b, dx, 0)) W.move(b, 0, dy);
      }
    }
  };

  function get(kind) { return KINDS[kind] || KINDS.walk; }

  /** 图鉴文案：第一次遇到某只虫时弹出来 */
  function codex(kind) {
    const k = get(kind);
    return { name: k.label, text: k.hint };
  }

  function isLethal(b) {
    const k = get(b.kind);
    if (b.kind === "egg") return false;
    /* 大跳飞行（fly）只是动画：半路不撞人、B 键红框也不画，落定才恢复致死。 */
    if (b.fly > 0) return false;
    /* 晃停（stun）只是让它不爬，不等于安全：贴上去照样撞死，
     * 所以教学才强调「停了也别松懈、隔着一格多按 H」。光照冻住（frozen）仍豁免。 */
    return !!k.lethal && !(b.frozen > 0);
  }

  /** 这只虫现在能不能被「修」掉 */
  function killable(b, observed) {
    const k = get(b.kind);
    if (k.invisible && !(b.frozen > 0) && !observed) return { ok: false, why: "海森堡虫只有在被光照到卡住时才修得掉" };
    if (b.stun > 0) return { ok: true };
    if (b.frozen > 0) return { ok: true };
    if (!observed) return { ok: false, why: "它不在光里，你连它在哪儿都不知道" };
    return { ok: true };
  }

  return { KINDS, get, codex, isLethal, killable, T };
})();

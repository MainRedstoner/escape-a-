/* ============================================================
 * Escape A÷ · game/src/achievements.js —— 每关独立、只在当前这一局有效的成就
 *
 * 只在通关那一刻由 ACHIEVE.forLevel(W) 判定，结果交给过关弹窗显示；不写 GSAVE。
 * 计数来自 W.runStats（world.js 维护）：它不进快照，所以回档不会把「曾经做过」洗掉；
 * 但退出关卡重进会从零开始，刚好对应「一局游戏」。
 * ============================================================ */
"use strict";

window.ACHIEVE = (() => {
  const DEFS = [
    { id: "missed", name: "漏网之鱼", skip: ["l1"],
      desc: "合并时场上仍有未解决的甲虫（包括隐藏起来的爬墙虫）",
      test: (W, st) => W.bugs.length > 0 || (W.crawlers || []).length > 0 },
    { id: "perfect", name: "完美收工",
      desc: "合并时修复所有甲虫（包括隐藏起来的爬墙虫）",
      test: (W, st) => W.bugs.length === 0 && (W.crawlers || []).length === 0 },
    { id: "hidden", name: "深藏不露", levels: ["l5"],
      desc: "从未触发过爬墙虫",
      test: (W, st) => (st.crawlerTriggers || 0) === 0 },
    { id: "blind", name: "盲写宗师", levels: ["l2", "l3", "l4", "l5", "l6"],
      desc: "从未对祖传虫按 K 测试",
      test: (W, st) => (st.legacyTests || 0) === 0 },
    { id: "defuse", name: "拆弹专家", levels: ["l4", "l5", "l6"],
      desc: "阻止定时虫分裂",
      test: (W, st) => (st.timerDefuses || 0) > 0 },
    { id: "pip", name: "pip install -r", levels: ["l4", "l6"],
      desc: "成功解决依赖",
      test: (W, st) => !!W.flags.depsDone },
    { id: "module", name: "ModuleNotFoundError", levels: ["l4", "l6"],
      desc: "不安装任何依赖",
      test: (W, st) => !W.flags.depsDone && (st.depsSolved || 0) === 0 },
    { id: "segfault", name: "Segmentation fault", levels: ["l5"],
      desc: "处理内存泄漏时曾经失败过",
      test: (W, st) => (st.leakFails || 0) > 0 },
    { id: "onet", name: "一网打尽",
      desc: "除了系统自动存档以外没有创建过任何 commit",
      test: (W, st) => (st.manualCommits || 0) === 0 },
    { id: "nooutput", name: "(no output)",
      desc: "通关时从未用过 console",
      test: (W, st) => (st.logUses || 0) === 0 },
    { id: "speedrun", name: "速通玩家",
      desc: "通关前不曾死亡，处理内存泄漏和蛇模式导入时都不曾失败",
      test: (W, st) => (st.deaths || 0) === 0 && (st.leakFails || 0) === 0 && (st.snakeFails || 0) === 0 }
  ];

  /** 本关可得的成就，带 got 标记；只在通关瞬间算一次，不记忆、不落盘。 */
  function forLevel(W) {
    const st = W.runStats || {};
    const out = [];
    for (const a of DEFS) {
      if (a.levels && a.levels.indexOf(W.id) < 0) continue;
      if (a.skip && a.skip.indexOf(W.id) >= 0) continue;
      out.push({ id: a.id, name: a.name, desc: a.desc, got: !!a.test(W, st) });
    }
    return out;
  }

  return { forLevel, count: DEFS.length };
})();

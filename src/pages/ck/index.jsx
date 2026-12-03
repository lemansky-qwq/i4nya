import React, { useState, useEffect, useMemo } from "react";
import { parse, run } from "./engine";
import { LEVELS, CHAPTERS } from "./levels";
import { watchPareto, submitPareto, score, extraScore, pareto, best, mergePoints } from "./store";
import { auth } from "../../lib/firebase";
import { signInAnonymously } from "firebase/auth";
import "./ck.css";

const DEFAULT_SLOTS = 8;

// 从源码中提取实际使用的指令；忽略注释和标签行。
function getUsedOps(source) {
  const used = new Set();
  for (const line of String(source || "").split(/\r?\n/)) {
    const t = line.replace(/#.*$/, "").trim();
    if (!t || t.startsWith("@")) continue;
    const op = t.split(/\s+/)[0];
    if (["-", "/", "cmp", "if"].includes(op)) used.add(op);
  }
  return used;
}

// Firebase 认证只作为数据库写入权限凭证；成绩节点不保存 UID。
async function ensureUploadAuth() {
  if (auth.currentUser) return auth.currentUser;
  const result = await signInAnonymously(auth);
  return result.user;
}

export default function CKPage() {
  const [levelId, setLevelId] = useState(LEVELS[0].id);
  const level = LEVELS.find(l => l.id === levelId) || LEVELS[0];
  const chapter = CHAPTERS.find(c => c.id === level.chapterId);
  const kIn = level.tests[0].in.length;

  const [slots, setSlots] = useState(level.defaultSlots || DEFAULT_SLOTS);
  const [inputStr, setInputStr] = useState(level.tests[0].in.join(", "));
  const [outputSlot, setOutputSlot] = useState((level.defaultSlots || DEFAULT_SLOTS) - 1);
  const [code, setCode] = useState("");

  const [logs, setLogs] = useState([]);
  const [trace, setTrace] = useState([]);
  const [traceIdx, setTraceIdx] = useState(0);
  const [scores, setScores] = useState([]);

  // 公共云端双 Pareto：normal / extra。
  const [cloud, setCloud] = useState({ normal: [], extra: [] });
  const [busy, setBusy] = useState(false);
  const [nick, setNick] = useState(() => localStorage.getItem("ck_nick") || "");
  const [showIntro, setShowIntro] = useState(false);

  const parsedInputs = useMemo(() => {
    return inputStr.split(/[,，\s]+/).filter(Boolean).map(s => Number(s)).filter(n => !isNaN(n));
  }, [inputStr]);

  const usedOps = useMemo(() => getUsedOps(code), [code]);

  // 有效通关：本地存在非破格、实分大于 0 的成绩。
  const levelPassed = id => {
    const target = LEVELS.find(x => x.id === id);
    if (!target) return false;

    let list;
    try {
      list = JSON.parse(localStorage.getItem(`ck_scores_${id}`) || "[]");
      if (!Array.isArray(list)) return false;
    } catch {
      return false;
    }

    const normalFront = pareto(list.filter(p => !p.extraOps?.length));
    return list.some(p => {
      if (!p || p.specialFullMark) return false;
      const real = Number(p.realScore);
      return (Number.isFinite(real) && real > 0) ||
        score(target, p, normalFront) > 0;
    });
  };

  const chapterUnlocked = ch => {
    if (!ch) return false;
    if (ch.defaultUnlocked || !ch.requires?.length) return true;
    return ch.requires.every(req => {
      const requiredLevels = CHAPTERS.find(x => x.id === req.chapterId)?.levels || [];
      return requiredLevels.filter(levelPassed).length >= (req.passed || requiredLevels.length);
    });
  };

  const levelUnlocked = l =>
    !l.requires?.length || l.requires.every(levelPassed);

  const unlocked = chapterUnlocked(chapter) && levelUnlocked(level);
  const ch2Unlocked = chapterUnlocked(CHAPTERS.find(c => c.id === "ch2"));

  const extraOps = useMemo(() => {
    const allowed = new Set(chapter?.extraOps || []);
    return [...usedOps].filter(op => allowed.has(op));
  }, [usedOps, chapter]);

  // 例如 Homo / Homo Plus 不使用 / 时破格满分，但不计入积分和解锁。
const specialFullMark = !!(
  level.specialRules?.fullMark &&
  (level.specialRules.absentOps || []).every(op => !usedOps.has(op))
);

  // Cost 用关卡输入个数 kIn 口径；指令里出现的最深槽位才是真实占用。
  const { maxUsedSlot, currentCost } = useMemo(() => {
    let maxSlot = Math.max(outputSlot, kIn - 1);
    for (const line of code.split("\n")) {
      const t = line.replace(/#.*$/, "").trim();
      if (!t || t.startsWith("@")) continue;
      const tok = t.split(/\s+/);
      const extractSlots = (tokens, count) => {
        for (let i = 1; i <= count; i++) {
          if (tokens[i] && /^\d+$/.test(tokens[i])) maxSlot = Math.max(maxSlot, Number(tokens[i]));
        }
      };
      if (["-", "/", "cmp"].includes(tok[0])) extractSlots(tok, 3);
      else if (tok[0] === "if") extractSlots(tok, 2);
    }
    return { maxUsedSlot: maxSlot, currentCost: maxSlot + 1 - kIn - 1 };
  }, [code, outputSlot, kIn]);

  useEffect(() => {
    const savedStateStr = localStorage.getItem(`ck_state_${level.id}`);
    if (savedStateStr) {
      try {
        const state = JSON.parse(savedStateStr);
        setSlots(state.slots || level.defaultSlots || DEFAULT_SLOTS);
        setInputStr(state.inputStr || level.tests[0].in.join(", "));
        setOutputSlot(state.outputSlot !== undefined ? state.outputSlot : (level.defaultSlots || DEFAULT_SLOTS) - 1);
        setCode(state.code || "");
      } catch (e) {
        console.error("读取存档失败", e);
      }
    } else {
      setSlots(level.defaultSlots || DEFAULT_SLOTS);
      setInputStr(level.tests[0].in.join(", "));
      setOutputSlot((level.defaultSlots || DEFAULT_SLOTS) - 1);
      setCode("");
    }

    setTrace([]);
    setLogs([]);
    setTraceIdx(0);

    const savedScores = localStorage.getItem(`ck_scores_${level.id}`);
    try {
      const parsed = savedScores ? JSON.parse(savedScores) : [];
      setScores(Array.isArray(parsed) ? parsed : []);
    } catch {
      setScores([]);
    }
  }, [levelId, level]);

  useEffect(() => {
    setCloud({ normal: [], extra: [] });
    const un = watchPareto(level.id, tracks => {
      setCloud(tracks || { normal: [], extra: [] });
    });
    return () => un();
  }, [level.id]);

  useEffect(() => { localStorage.setItem("ck_nick", nick); }, [nick]);

  useEffect(() => {
    const stateToSave = { slots, inputStr, outputSlot, code };
    localStorage.setItem(`ck_state_${level.id}`, JSON.stringify(stateToSave));
  }, [slots, inputStr, outputSlot, code, level.id]);

  useEffect(() => {
    const minValidSlot = parsedInputs.length;
    if (outputSlot < minValidSlot || outputSlot >= slots) setOutputSlot(slots - 1);
  }, [parsedInputs.length, slots, outputSlot]);

  const handleKeyDown = e => {
    const invalidChars = ["+", "*", "&", "%", "=", "!"];
    if (invalidChars.includes(e.key)) {
      e.preventDefault();
      setLogs([{ type: "error", msg: `禁止输入非法符号: ${e.key}` }]);
    }
  };

  const saveScore = newScore => {
    const next = mergePoints(scores, [newScore]);
    setScores(next);
    localStorage.setItem(`ck_scores_${level.id}`, JSON.stringify(next));
  };

  const handleRun = async () => {
    setLogs([]);
    setTrace([]);
    setTraceIdx(0);

    if (!unlocked) return setLogs([{ type: "error", msg: "当前关卡尚未解锁" }]);
    if (parsedInputs.length === 0) return setLogs([{ type: "error", msg: "请输入测试数据" }]);
    if (outputSlot < kIn) return setLogs([{ type: "error", msg: "输出槽位不能是输入槽" }]);

    const { code: parsedCode, errors } = parse(code, slots);
    if (errors.length > 0) return setLogs([{ type: "error", msg: errors[0] }]);
    if (parsedCode.length === 0) return setLogs([{ type: "error", msg: "代码为空" }]);
    if (usedOps.has("if")) return setLogs([{ type: "error", msg: "if 指令尚未解锁" }]);
    if (usedOps.has("cmp") && !ch2Unlocked) return setLogs([{ type: "error", msg: "cmp 指令需先解锁第二章" }]);

    const res = run(parsedCode, slots, parsedInputs.length, outputSlot, parsedInputs);
    if (!res.ok) {
      setLogs([{ type: "error", msg: res.error }]);
      if (res.trace) setTrace(res.trace);
      return;
    }

    setTrace(res.trace);
    setTraceIdx(res.trace.length - 1);

    let allPass = true;
    for (let i = 0; i < level.tests.length; i++) {
		const t = level.tests[i];
      const r = run(parsedCode, slots, t.in.length, outputSlot, t.in);
      if (!r.ok) {
  setLogs([{
    type: "warning",
    msg: `内置测试失败（第 ${i + 1}/${level.tests.length} 组）：输入 (${t.in.join(", ")})，执行错误：${r.error}`,
  }]);
  return;
}

if (r.output.toString() !== t.out[0].toString()) {
  setLogs([{
    type: "warning",
    msg: `内置测试失败（第 ${i + 1}/${level.tests.length} 组）：输入 (${t.in.join(", ")})，期望输出 ${t.out[0]}，实际输出 ${r.output}。`,
  }]);
  return;
}
    }

    if (!allPass) {
      setLogs([{ type: "warning", msg: `自定义运行输出: ${res.output}，未通过关卡内置测试。` }]);
      return;
    }

    const resultScore = {
      cost: currentCost,
      cmds: parsedCode.length,
      date: Date.now(),
      at: Date.now(),
      solution: code,
      extraOps
    };

    const mergedNormalBefore = pareto(mergePoints(
    cloud.normal,
    scores.filter(p => !p.extraOps?.length)
));

const mergedNormalAfter = pareto(mergePoints(
    mergedNormalBefore,
    [resultScore]
));

const realScore = specialFullMark
    ? Number(level.difficulty || 100)
    : score(level, resultScore, mergedNormalAfter);

const virtualTotal = extraOps.length
    ? extraScore(level, resultScore, mergedNormalBefore)
    : 0;

const virtualScore = Math.max(0, virtualTotal - 200);

resultScore.realScore = realScore;
resultScore.virtualScore = virtualTotal;

if (!specialFullMark) saveScore(resultScore);

    const pointText = specialFullMark
      ? `破格满分 ${realScore}（仅更新 Pareto，不计积分）`
      : `实分 ${realScore}${virtualScore ? ` + ${virtualScore}i` : ""}`;

    setLogs([{
      type: "success",
      msg: `测试全通过！(Cost, Cmds) = (${resultScore.cost}, ${resultScore.cmds})，${pointText}，耗时 ${res.steps} 步。正在匿名上报云端...`
    }]);

    setBusy(true);
    try {
      // 无需用户账号；如数据库规则要求认证，则使用 Firebase 匿名认证作为权限凭证。
      await ensureUploadAuth();
      const r = await submitPareto(
        level.id,
        resultScore.cost,
        resultScore.cmds,
        {
          nick,
          solution: code,
          extraOps,
          realScore,
          virtualScore,
          specialFullMark
        }
      );

      if (r.error) {
        setLogs(p => p.concat([{
          type: "error",
          msg: `上报失败：${r.error}`
        }]));
      } else {
        setCloud({
          normal: r.normal || cloud.normal || [],
          extra: r.extra || cloud.extra || []
        });

        const laneName = r.track === "extra" ? "EXTRA" : "普通";
        setLogs(p => p.concat([{
          type: r.ok ? "success" : "warning",
          msg: r.ok
            ? `已写入 ${laneName} Pareto，当前该赛道 ${r.list.length} 个点。`
            : r.duplicate
              ? `${laneName} Pareto 中已有相同 (Cost, Cmds) 记录，未重复写入。`
              : r.normalDominated
                ? "该 EXTRA 解被普通 Pareto 支配，不进入 EXTRA 前沿。"
                : `该解已被 ${laneName} Pareto 中更优解支配，未写入。`
        }]));
      }
    } catch (e) {
      setLogs(p => p.concat([{
        type: "error",
        msg: `上报失败：${e.message || e}`
      }]));
    } finally {
      setBusy(false);
    }
  };

 const myFront = pareto(scores.filter(p => !p.extraOps?.length));

const mergedNormal = pareto(
  mergePoints(cloud.normal, scores.filter(p => !p.extraOps?.length))
);

const bestMine = best(myFront, level, mergedNormal);
const bestCloud = best(cloud.normal || [], level, mergedNormal);

  // 公共 EXTRA 已由服务端事务按公共普通 Pareto 校验；
  // 本地普通记录不应反过来隐藏已经存在的公共 EXTRA 点。
  const mergedExtra = pareto(
    mergePoints(cloud.extra, scores.filter(p => p.extraOps?.length))
  );

  const safeNormal = mergedNormal;
  const safeExtra = mergedExtra;
  const safeParetoScores = myFront;
  const currentFrame = trace[traceIdx] || {
    p: Array.from({ length: slots }, () => ({ n: 0n, d: 1n }))
  };

  return (
    <div className="ck-layout ck-layout-adaptive">
      <style>{`
        .ck-layout-adaptive {
          width: 100%; max-width: 1900px; margin-inline: auto;
          display: grid; grid-template-columns: minmax(230px, 270px) minmax(520px, 1fr) minmax(300px, 360px);
          align-items: start; gap: 16px; box-sizing: border-box;
        }
        .ck-layout-adaptive > *, .ck-layout-adaptive .card { min-width: 0; box-sizing: border-box; }
        .ck-layout-adaptive .ck-main { min-width: 0; width: 100%; display: flex; flex-direction: column; gap: 12px; }
        .ck-layout-adaptive .ck-editor-container { min-width: 0; width: 100%; display: flex; flex-direction: column; gap: 8px; }
        .ck-layout-adaptive textarea.ck-editor { width: 100%; min-width: 0; min-height: 440px; height: clamp(440px, 62vh, 900px); resize: vertical; box-sizing: border-box; flex: 1 1 auto; }
        .ck-layout-adaptive .ck-editor-container .text-muted { white-space: normal; overflow-wrap: anywhere; line-height: 1.5; flex: 0 0 auto; }
        .ck-layout-adaptive .ck-sidebar, .ck-layout-adaptive .ck-rightbar { min-width: 0; width: 100%; }
        .ck-layout-adaptive .ck-rightbar { display: flex; flex-direction: column; gap: 12px; }
        .ck-layout-adaptive .ck-trace-slots { display: grid; grid-template-columns: repeat(auto-fit, minmax(75px, 1fr)); gap: 6px; }
        .ck-layout-adaptive .ck-scores-panel { overflow-x: auto; min-width: 0; }
        .ck-layout-adaptive .ck-table { width: 100%; min-width: max-content; }
        @media (max-width: 1350px) {
          .ck-layout-adaptive { grid-template-columns: minmax(210px, 250px) minmax(0, 1fr); }
          .ck-layout-adaptive .ck-rightbar { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); align-items: start; }
        }
        @media (max-width: 850px) {
          .ck-layout-adaptive { grid-template-columns: minmax(0, 1fr); gap: 12px; }
          .ck-layout-adaptive .ck-main { grid-row: 1; }
          .ck-layout-adaptive .ck-sidebar { grid-row: 2; }
          .ck-layout-adaptive .ck-rightbar { grid-row: 3; grid-column: 1; display: flex; }
          .ck-layout-adaptive textarea.ck-editor { min-height: 380px; height: 55vh; }
        }
        @media (max-width: 520px) {
          .ck-layout-adaptive textarea.ck-editor { min-height: 320px; height: 45vh; }
          .ck-layout-adaptive .trace-controls { flex-wrap: wrap; gap: 6px; }
        }
      `}</style>

      {showIntro && (
        <div className="ck-modal-mask" onClick={() => setShowIntro(false)}>
          <div className="ck-modal card" onClick={e => e.stopPropagation()}>
            <h2 className="text-primary">游玩方式</h2>
            <div className="text-secondary" style={{ lineHeight: "1.6", fontSize: "15px" }}>
			  <p>the reCord player is broKen - 2024.9</p>
              <p>你的目标是写出一段代码，让唱片机完成特定的数学计算。程序需要通过关卡内的全部测试。</p>
              <p>每个关卡有不同的输入、输出要求和资源限制。你可以通过运行程序查看执行过程，并不断优化解法。</p>
              <p>通过关卡可以获得成绩，并参与公共 Pareto 排名。</p>
              {chapterUnlocked(chapter) && (
                <>
                  <p><b>{chapter?.name || "当前章节"}可用指令：</b></p>
                  <ul>
                    <li><code>- x y z</code>：让槽位 x 的值变成槽位 y - 槽位 z。</li>
                    <li><code>/ x y z</code>：让槽位 x 的值变成槽位 y / 槽位 z。</li>
                    {chapter?.id === "ch2" && <li><code>cmp x y z</code>：比较槽位 y 和 z，让 x 的值变为：y 小于 z 为 0，否则为 1。</li>}
                    {chapter?.id === "ch1" && ch2Unlocked && <li><code>cmp x y z</code>：比较槽位 y 和 z，让 x 的值变为：y 小于 z 为 0，否则为 1（EXTRA 指令）。</li>}
                  </ul>
                  {chapter?.extraOps?.length > 0 && (
                    <p>本章节的 {chapter.extraOps.join("、")} 属于 EXTRA 指令，使用后进入独立 EXTRA Pareto，并获得虚分。</p>
                  )}
                  <p><b>槽位编号：</b>输入占用槽位 0 ~ k-1，后续槽位从 k 开始，初始值均为 0。</p>
                  <p><b>计分规则：</b>普通分按距离最近的 Pareto 点衰减；EXTRA 使用 proposal 规则，虚分不并入实分。</p>
                </>
              )}
            </div>
            <button className="btn btn-primary" onClick={() => setShowIntro(false)} style={{ marginTop: "20px" }}>我知道了</button>
          </div>
        </div>
      )}

      <aside className="ck-sidebar card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
          <h3 className="text-primary" style={{ margin: 0 }}>破碎的唱片机</h3>
          <button className="btn btn-secondary" onClick={() => setShowIntro(true)} style={{ padding: "4px 8px", fontSize: "12px" }}>游玩指南</button>
        </div>

        <div className="ck-levels">
          {CHAPTERS.map(ch => (
            <div key={ch.id} style={{ marginBottom: "14px" }}>
              <h4 className="text-secondary" style={{ margin: "8px 0" }}>{ch.name}</h4>
              {!chapterUnlocked(ch) && <p className="text-muted">需完成第一章至少 3 关取得正分后解锁</p>}
              {LEVELS.filter(l => l.chapterId === ch.id).map(l => {
                const canEnter = chapterUnlocked(ch) && levelUnlocked(l);
                return (
                  <React.Fragment key={l.id}>
                    <button
                      className={`btn ${l.id === levelId ? "btn-primary" : "btn-secondary"}`}
                      disabled={!canEnter}
                      onClick={() => setLevelId(l.id)}
                      style={{ width: "100%", marginBottom: "4px", textAlign: "left" }}
                    >
                      {l.name} <span style={{ float: "right", opacity: 0.75 }}>{l.difficulty}</span>
                    </button>
                    {!levelUnlocked(l) && (
                      <p className="text-muted" style={{ fontSize: "12px", margin: "0 0 8px" }}>
                        前置：{l.requires.map(id => LEVELS.find(x => x.id === id)?.name || id).join("、")}
                      </p>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          ))}
        </div>

        <div className="ck-config">
          <h4 className="text-secondary">运行配置</h4>
          <label className="text-primary">最大可用槽位: {slots}</label>
          <input type="range" min="3" max="60" value={slots} onChange={e => setSlots(Number(e.target.value))} />

          <label className="text-primary">自定义输入:</label>
          <input className="input" type="text" value={inputStr} onChange={e => setInputStr(e.target.value)} />

          <label className="text-primary">输出槽位 (非输入槽):</label>
          <select className="input" value={outputSlot} onChange={e => setOutputSlot(Number(e.target.value))}>
            {Array.from({ length: slots }).map((_, i) => {
              if (i < parsedInputs.length) return null;
              return <option key={i} value={i}>槽位 {i}</option>;
            })}
          </select>

          <div className="ck-cost-info card">
            最大槽位: {maxUsedSlot} <br />
            Cost = {maxUsedSlot} - {kIn} + 1 - 1 = <b>{currentCost}</b>
          </div>
        </div>
      </aside>

      <main className="ck-main">
        <div className="ck-header card">
          <h3 className="text-primary">{chapter?.name ? `${chapter.name} / ` : ""}{level.name}</h3>
          <p className="text-secondary">
  {level.desc}
  {" · 数据范围 "}
  {level.range?.[0] ?? "?"} ≤ 输入 ≤ {level.range?.[1] ?? "?"}
  {" · 满分 "}
  {level.difficulty || 100}
  {" · "}
  {unlocked ? "已解锁" : "未解锁"}
</p>
        </div>

        <div className="ck-editor-container card">
          <textarea
            className="ck-editor"
            spellCheck="false"
            value={code}
            onChange={e => setCode(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={"在此编写指令...\n如：- 2 0 1"}
          />
          <div className="text-muted" style={{ fontSize: "12px", marginTop: "6px", lineHeight: 1.5, whiteSpace: "normal", overflowWrap: "anywhere" }}>
            {extraOps.length ? `EXTRA：${extraOps.join("、")}（按 proposal 规则计算虚分）` : "未使用 EXTRA 指令"}
            {specialFullMark ? " · 破格满分条件已满足（仅 Pareto）" : ""}
          </div>
        </div>

        <div className="ck-controls">
          <button onClick={handleRun} disabled={busy || !unlocked} className="btn btn-primary" style={{ width: "100%" }}>
            {busy ? "上报中..." : "运行并校验"}
          </button>
        </div>

        <div className="ck-logs card">
          {logs.map((log, i) => (
            <div key={i} className={`log-item text-${log.type}`}>{log.msg}</div>
          ))}
          {logs.length === 0 && <span className="text-muted">暂无运行日志</span>}
        </div>
      </main>

      <aside className="ck-rightbar">
        <div className="ck-trace-panel card">
          <h4 className="text-secondary">单步调试 (Trace)</h4>
          {trace.length > 0 ? (
            <>
              <div className="trace-controls">
                <button className="btn btn-secondary" disabled={traceIdx === 0} onClick={() => setTraceIdx(traceIdx - 1)}>上一帧</button>
                <span className="text-primary">{traceIdx + 1} / {trace.length}</span>
                <button className="btn btn-secondary" disabled={traceIdx === trace.length - 1} onClick={() => setTraceIdx(traceIdx + 1)}>下一帧</button>
              </div>
              <div className="trace-pc text-primary">执行行: {currentFrame.line}</div>
              <div className="trace-slots">
                {currentFrame.p.map((val, i) => (
                  <div key={i} className={`slot ${i === outputSlot ? "output" : i < parsedInputs.length ? "input" : ""}`}>
                    <span className="slot-idx">[{i}]</span>
                    <span className="slot-val">{val.n.toString()}{val.d !== 1n ? `/${val.d}` : ""}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="text-muted" style={{ textAlign: "center" }}>运行代码后在此显示</p>
          )}
        </div>

        <div className="ck-scores-panel card">
          <h4 className="text-secondary">普通 Pareto（本地 + 云端并集）</h4>
          <input
            className="input"
            type="text"
            value={nick}
            maxLength={24}
            placeholder="昵称（选填，随成绩展示）"
            onChange={e => setNick(e.target.value)}
            style={{ marginBottom: "8px" }}
          />
          <table className="ck-table">
            <thead><tr><th>Cost</th><th>Cmds</th><th>实分</th><th>昵称</th></tr></thead>
            <tbody>
              {safeNormal.map((s, i) => (
                <tr key={i}>
                  <td>{s.cost}</td><td>{s.cmds}</td><td>{s.realScore || score(level, s.cost, s.cmds)}</td><td>{s.nick || "-"}</td>
                </tr>
              ))}
              {safeNormal.length === 0 && <tr><td colSpan="4" className="text-muted" style={{ textAlign: "center" }}>暂无普通解</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="ck-scores-panel card">
          <h4 className="text-secondary">EXTRA Pareto（本地 + 云端并集）</h4>
          <table className="ck-table">
            <thead><tr><th>Cost</th><th>Cmds</th><th>虚分</th><th>EXTRA</th><th>昵称</th></tr></thead>
            <tbody>
              {safeExtra.map((s, i) => (
                <tr key={i}>
                  <td>{s.cost}</td><td>{s.cmds}</td>
                  <td>{extraScore(level, s, cloud.normal || [])}</td><td>{s.extraOps.join("+")}</td><td>{s.nick || "-"}</td>
                </tr>
              ))}
              {safeExtra.length === 0 && <tr><td colSpan="6" className="text-muted" style={{ textAlign: "center" }}>暂无 EXTRA 解</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="ck-scores-panel card">
          <h4 className="text-secondary">我的普通 Pareto（仅本地）</h4>
          <table className="ck-table">
            <thead><tr><th>Cost</th><th>Cmds</th><th>实分</th></tr></thead>
            <tbody>
              {safeParetoScores.map((s, i) => (
  <tr key={i}>
    <td>{s.cost}</td>
    <td>{s.cmds}</td>
    <td>{score(level, s, mergedNormal)}</td>
  </tr>
))}
              {safeParetoScores.length === 0 && <tr><td colSpan="3" className="text-muted" style={{ textAlign: "center" }}>暂无记录</td></tr>}
            </tbody>
          </table>
          {bestMine && (
  <p className="text-muted" style={{ fontSize: "12px", marginTop: "6px" }}>
    我的最佳 {score(level, bestMine, mergedNormal)} 分，与云端普通最佳差 {
      Math.max(
        0,
        (bestCloud ? score(level, bestCloud, mergedNormal) : 0) -
        score(level, bestMine, mergedNormal)
      )
    } 分。
  </p>
)}
        </div>
      </aside>
    </div>
  );
}

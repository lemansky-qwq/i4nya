import React, { useState, useEffect, useMemo } from "react";
import { parse, run } from "./engine";
import { LEVELS, CHAPTERS } from "./levels";
import {
  watchPareto,
  submitPareto,
  score,
  extraScore,
  pareto,
  best,
  normalizedTracks,
  normalizedScore,
  totalScore
} from "./store";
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

function formatScore(value) {
  const n = Number(value) || 0;
  return Number.isInteger(n)
    ? String(n)
    : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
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

  // 云端双 Pareto：normal / extra。
  const [cloud, setCloud] = useState({ normal: [], extra: [] });

  // 普通最高计分解动态映射为关卡满分；EXTRA 按同一比例换算。
  const normalizedCloud = useMemo(
    () => normalizedTracks(cloud, level),
    [cloud, level]
  );
  const globalTotal = useMemo(
    () => totalScore(cloud, level),
    [cloud, level]
  );

  const [busy, setBusy] = useState(false);
  const [nick, setNick] = useState(() => localStorage.getItem("ck_nick") || "");
  const [showIntro, setShowIntro] = useState(false);

  const parsedInputs = useMemo(() => {
    return inputStr
      .split(/[,，\s]+/)
      .filter(Boolean)
      .map(s => Number(s))
      .filter(n => !isNaN(n));
  }, [inputStr]);

  const usedOps = useMemo(() => getUsedOps(code), [code]);

  const extraOps = useMemo(() => {
    const allowed = new Set(chapter?.extraOps || []);
    return [...usedOps].filter(op => allowed.has(op));
  }, [usedOps, chapter]);

  // 例如 Homo / Homo Plus 不使用 / 时破格满分，但不计入积分。
  const specialFullMark = useMemo(() => {
    const rule = level.specialRules;
    return !!(
      rule?.fullMark &&
      (rule.absentOps || []).every(op => !usedOps.has(op))
    );
  }, [level, usedOps]);

  // Cost 用关卡输入个数 kIn 口径；指令里出现的最深槽位才是真实占用。
  const { maxUsedSlot, currentCost } = useMemo(() => {
    let maxSlot = Math.max(outputSlot, kIn - 1);

    for (const line of code.split("\n")) {
      const t = line.replace(/#.*$/, "").trim();
      if (!t || t.startsWith("@")) continue;

      const tok = t.split(/\s+/);

      const extractSlots = (tokens, count) => {
        for (let i = 1; i <= count; i++) {
          if (tokens[i] && /^\d+$/.test(tokens[i])) {
            maxSlot = Math.max(maxSlot, Number(tokens[i]));
          }
        }
      };

      if (["-", "/", "cmp"].includes(tok[0])) {
        extractSlots(tok, 3);
      } else if (tok[0] === "if") {
        extractSlots(tok, 2);
      }
    }

    return {
      maxUsedSlot: maxSlot,
      currentCost: maxSlot + 1 - kIn - 1
    };
  }, [code, outputSlot, kIn]);

  useEffect(() => {
    const savedStateStr = localStorage.getItem(`ck_state_${level.id}`);

    if (savedStateStr) {
      try {
        const state = JSON.parse(savedStateStr);
        setSlots(state.slots || level.defaultSlots || DEFAULT_SLOTS);
        setInputStr(state.inputStr || level.tests[0].in.join(", "));
        setOutputSlot(
          state.outputSlot !== undefined
            ? state.outputSlot
            : (level.defaultSlots || DEFAULT_SLOTS) - 1
        );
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
    setScores(savedScores ? JSON.parse(savedScores) : []);
  }, [levelId, level]);

  useEffect(() => {
    setCloud({ normal: [], extra: [] });

    const un = watchPareto(level.id, tracks => {
      setCloud(tracks || { normal: [], extra: [] });
    });

    return () => un();
  }, [level.id]);

  useEffect(() => {
    localStorage.setItem("ck_nick", nick);
  }, [nick]);

  useEffect(() => {
    const stateToSave = { slots, inputStr, outputSlot, code };
    localStorage.setItem(`ck_state_${level.id}`, JSON.stringify(stateToSave));
  }, [slots, inputStr, outputSlot, code, level.id]);

  useEffect(() => {
    const minValidSlot = parsedInputs.length;
    if (outputSlot < minValidSlot || outputSlot >= slots) {
      setOutputSlot(slots - 1);
    }
  }, [parsedInputs.length, slots, outputSlot]);

  const handleKeyDown = e => {
    const invalidChars = ["+", "*", "&", "%", "=", "!"];
    if (invalidChars.includes(e.key)) {
      e.preventDefault();
      setLogs([{ type: "error", msg: `禁止输入非法符号: ${e.key}` }]);
    }
  };

  const saveScore = newScore => {
    const isDominated = scores.some(
      s => s.cost <= newScore.cost && s.cmds <= newScore.cmds
    );
    if (isDominated) return;

    const newScores = scores.filter(
      s => !(newScore.cost <= s.cost && newScore.cmds <= s.cmds)
    );

    newScores.push(newScore);
    newScores.sort((a, b) => a.cost - b.cost || a.cmds - b.cmds);

    setScores(newScores);
    localStorage.setItem(`ck_scores_${level.id}`, JSON.stringify(newScores));
  };

  const handleRun = async () => {
    setLogs([]);
    setTrace([]);
    setTraceIdx(0);

    if (parsedInputs.length === 0) {
      return setLogs([{ type: "error", msg: "请输入测试数据" }]);
    }

    if (outputSlot < kIn) {
      return setLogs([{ type: "error", msg: "输出槽位不能是输入槽" }]);
    }

    const { code: parsedCode, errors } = parse(code, slots);
    if (errors.length > 0) {
      return setLogs([{ type: "error", msg: errors[0] }]);
    }

    if (parsedCode.length === 0) {
      return setLogs([{ type: "error", msg: "代码为空" }]);
    }

    const res = run(
      parsedCode,
      slots,
      parsedInputs.length,
      outputSlot,
      parsedInputs
    );

    if (!res.ok) {
      setLogs([{ type: "error", msg: res.error }]);
      if (res.trace) setTrace(res.trace);
      return;
    }

    setTrace(res.trace);
    setTraceIdx(res.trace.length - 1);

    let allPass = true;

    for (const t of level.tests) {
      const r = run(parsedCode, slots, t.in.length, outputSlot, t.in);

      if (!r.ok || r.output.toString() !== t.out[0].toString()) {
        allPass = false;
        break;
      }
    }

    if (!allPass) {
      setLogs([{
        type: "warning",
        msg: `自定义运行输出: ${res.output}，未通过关卡内置测试。`
      }]);
      return;
    }

    const resultScore = {
      cost: currentCost,
      cmds: parsedCode.length,
      date: Date.now(),
    };

    // 这里保存的都是原始公式分，动态归一化由 store 负责。
    const realScore = specialFullMark
      ? Number(level.difficulty || 100)
      : score(level, resultScore.cost, resultScore.cmds);

    // EXTRA 完整原始虚分，不再乘 10%。
    const virtualScore = extraScore(realScore, extraOps);
    const isExtra = extraOps.length > 0;

    // 只有普通、非特殊满分解计入本地实分记录；
    // EXTRA 分数保存在云端 EXTRA Pareto。
    if (!isExtra && !specialFullMark) {
      saveScore(resultScore);
    }

    const pointText = specialFullMark
      ? `破格满分 ${realScore}（仅更新 Pareto，不计积分）`
      : isExtra
        ? `EXTRA 原始公式分 ${realScore}（完整虚分基准 ${virtualScore}）`
        : `原始实分 ${realScore}`;

    setLogs([{
      type: "success",
      msg: `测试全通过！(Cost, Cmds) = (${resultScore.cost}, ${resultScore.cmds})，${pointText}，耗时 ${res.steps} 步。正在上报云端...`,
    }]);

    setBusy(true);

    try {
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
          specialFullMark,
        }
      );

      if (r.error) {
        setLogs(p => p.concat([{
          type: "error",
          msg: `上报失败：${r.error}`
        }]));
      } else {
        const nextCloud = {
          normal: Array.isArray(r.normal)
            ? r.normal
            : (cloud.normal || []),
          extra: Array.isArray(r.extra)
            ? r.extra
            : (cloud.extra || []),
        };

        setCloud(nextCloud);

        const laneName = r.track === "extra" ? "EXTRA" : "普通";
        const total = totalScore(nextCloud, level);

        const totalText =
          `${formatScore(total.real)} ` +
          `${total.virtual >= 0 ? "+" : "-"} ` +
          `${formatScore(Math.abs(total.virtual))}i`;

        const extraText = total.extraFull > 0
          ? `；EXTRA 完整归一分 ${formatScore(total.extraFull)}`
          : "";

        setLogs(p => p.concat([
          {
            type: r.ok ? "success" : "warning",
            msg: r.ok
              ? `已写入 ${laneName} Pareto，当前该赛道 ${r.list.length} 个点。`
              : r.duplicate
                ? `${laneName} Pareto 中已有相同 (Cost, Cmds) 记录，未重复写入。`
                : `该解已被 ${laneName} Pareto 中更优解支配，未写入。`,
          },
          {
            type: "success",
            msg: `当前关卡总分：${totalText}${extraText}。`,
          },
        ]));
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

  const myFront = pareto(scores);
  const bestMine = best(myFront, level);
  const bestCloud = best(cloud.normal || [], level);

  const currentFrame = trace[traceIdx] || {
    p: Array.from({ length: slots }, () => ({ n: 0n, d: 1n }))
  };

  const safeNormal = Array.isArray(normalizedCloud.normal)
    ? normalizedCloud.normal
    : [];

  const safeExtra = Array.isArray(normalizedCloud.extra)
    ? normalizedCloud.extra
    : [];

  const safeParetoScores = pareto(Array.isArray(scores) ? scores : []);

  const mineBestScore = bestMine
    ? normalizedScore(bestMine, cloud, level)
    : 0;

  const cloudBestScore = bestCloud
    ? normalizedScore(bestCloud, cloud, level)
    : 0;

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
              <p>你的目标是写出一段代码，让唱片机完成特定的数学计算。你的代码由若干行指令组成。</p>
              <p><b>可用指令：</b></p>
              <ul>
                <li><code>- x y z</code>：让槽位 x 的值变成 <code>槽位y - 槽位z</code>。</li>
                <li><code>/ x y z</code>：让槽位 x 的值变成 <code>槽位y / 槽位z</code>。</li>
                <li><code>cmp x y z</code>：比较槽位 y 和 z，如果大于则 x 为 1，等于为 0，小于为 -1。</li>
                <li><code>if x y l</code>：如果槽位 x 等于 y，跳转到第 l 行执行一次（执行完返回下一行）。</li>
              </ul>
              <p>
                <b>章节规则：</b> {chapter?.name || "当前章节"} 中的
                {((chapter?.extraOps || []).join("、")) || "无"}
                属于 EXTRA 指令。使用 EXTRA 的解法进入独立 Pareto，并获得虚分。
              </p>
              <p>
                <b>计分规则：</b>
                普通 Pareto 当前最高计分解映射为关卡满分；
                EXTRA 按同一比例换算，最终虚分为 EXTRA 完整归一分与普通实分之差。
                特殊破格满分只更新 Pareto，不计积分。
              </p>
            </div>
            <button
              className="btn btn-primary"
              onClick={() => setShowIntro(false)}
              style={{ marginTop: "20px" }}
            >
              我知道了
            </button>
          </div>
        </div>
      )}

      <aside className="ck-sidebar card">
        <div style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "16px"
        }}>
          <h3 className="text-primary" style={{ margin: 0 }}>破碎的唱片机</h3>
          <button
            className="btn btn-secondary"
            onClick={() => setShowIntro(true)}
            style={{ padding: "4px 8px", fontSize: "12px" }}
          >
            游玩指南
          </button>
        </div>

        <div className="ck-levels">
          {CHAPTERS.map(ch => (
            <div key={ch.id} style={{ marginBottom: "14px" }}>
              <h4 className="text-secondary" style={{ margin: "8px 0" }}>{ch.name}</h4>
              {LEVELS.filter(l => l.chapterId === ch.id).map(l => (
                <button
                  key={l.id}
                  className={`btn ${l.id === levelId ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => setLevelId(l.id)}
                  style={{ width: "100%", marginBottom: "8px", textAlign: "left" }}
                >
                  {l.name}
                  <span style={{ float: "right", opacity: 0.75 }}>{l.difficulty}</span>
                </button>
              ))}
            </div>
          ))}
        </div>

        <div className="ck-config">
          <h4 className="text-secondary">运行配置</h4>
          <label className="text-primary">最大可用槽位: {slots}</label>
          <input
            type="range"
            min="3"
            max="60"
            value={slots}
            onChange={e => setSlots(Number(e.target.value))}
          />

          <label className="text-primary">自定义输入:</label>
          <input
            className="input"
            type="text"
            value={inputStr}
            onChange={e => setInputStr(e.target.value)}
          />

          <label className="text-primary">输出槽位 (非输入槽):</label>
          <select
            className="input"
            value={outputSlot}
            onChange={e => setOutputSlot(Number(e.target.value))}
          >
            {Array.from({ length: slots }).map((_, i) => {
              if (i < parsedInputs.length) return null;
              return <option key={i} value={i}>槽位 {i}</option>;
            })}
          </select>

          <div className="ck-cost-info card">
            最大槽位: {maxUsedSlot} <br />
            Cost = {maxUsedSlot + 1} (总) - {kIn} (输入) - 1 (输出) = <b>{currentCost}</b>
          </div>
        </div>
      </aside>

      <main className="ck-main">
        <div className="ck-header card">
          <h3 className="text-primary">
            {chapter?.name ? `${chapter.name} / ` : ""}{level.name}
          </h3>
          <p className="text-secondary">
            {level.desc} · 难度系数 {level.difficulty || 100}
          </p>
        </div>

        <div className="ck-editor-container card">
          <textarea
            className="ck-editor"
            spellCheck="false"
            value={code}
            onChange={e => setCode(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="在此编写指令... 如：&#10;- 2 0 1"
          />
          <div
            className="text-muted"
            style={{
              fontSize: "12px",
              marginTop: "6px",
              lineHeight: 1.5,
              whiteSpace: "normal",
              overflowWrap: "anywhere"
            }}
          >
            {extraOps.length
              ? `EXTRA：${extraOps.join("、")}（按普通 Pareto 满分比例归一；虚分为 EXTRA 完整分与普通实分之差）`
              : "未使用 EXTRA 指令"}
            {specialFullMark ? " · 破格满分条件已满足（仅 Pareto）" : ""}
          </div>
        </div>

        <div className="ck-controls">
          <button
            onClick={handleRun}
            disabled={busy}
            className="btn btn-primary"
            style={{ width: "100%" }}
          >
            {busy ? "上报中..." : "运行并校验"}
          </button>
        </div>

        <div className="ck-logs card">
          {logs.map((log, i) => (
            <div key={i} className={`log-item text-${log.type}`}>
              {log.msg}
            </div>
          ))}
          {logs.length === 0 && <span className="text-muted">暂无运行日志</span>}
        </div>
      </main>

      <aside className="ck-rightbar">
        <div className="ck-scores-panel card">
          <h4 className="text-secondary">当前关卡总分</h4>
          <div
            className="text-primary"
            style={{ fontSize: "24px", fontWeight: 700, margin: "8px 0" }}
          >
            {formatScore(globalTotal.real)}{" "}
            {globalTotal.virtual >= 0 ? "+" : "-"}{" "}
            {formatScore(Math.abs(globalTotal.virtual))}i
          </div>
          <p
            className="text-muted"
            style={{ fontSize: "12px", lineHeight: 1.5, margin: 0 }}
          >
            {globalTotal.rawReal > 0
              ? `普通最高原始分 ${formatScore(globalTotal.rawReal)} → 关卡满分 ${formatScore(globalTotal.real)}`
              : "暂无普通计分解，归一系数为 1"}
            {globalTotal.extraFull > 0
              ? `；EXTRA 完整归一分 ${formatScore(globalTotal.extraFull)}`
              : "；暂无 EXTRA 计分解"}
          </p>
        </div>

        <div className="ck-trace-panel card">
          <h4 className="text-secondary">单步调试 (Trace)</h4>
          {trace.length > 0 ? (
            <>
              <div className="trace-controls">
                <button
                  className="btn btn-secondary"
                  disabled={traceIdx === 0}
                  onClick={() => setTraceIdx(traceIdx - 1)}
                >
                  上一帧
                </button>
                <span className="text-primary">
                  {traceIdx + 1} / {trace.length}
                </span>
                <button
                  className="btn btn-secondary"
                  disabled={traceIdx === trace.length - 1}
                  onClick={() => setTraceIdx(traceIdx + 1)}
                >
                  下一帧
                </button>
              </div>
              <div className="trace-pc text-primary">执行行: {currentFrame.line}</div>
              <div className="trace-slots">
                {currentFrame.p.map((val, i) => (
                  <div
                    key={i}
                    className={`slot ${i === outputSlot ? "output" : i < parsedInputs.length ? "input" : ""}`}
                  >
                    <span className="slot-idx">[{i}]</span>
                    <span className="slot-val">
                      {val.n.toString()}{val.d !== 1n ? `/${val.d}` : ""}
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="text-muted" style={{ textAlign: "center" }}>
              运行代码后在此显示
            </p>
          )}
        </div>

        <div className="ck-scores-panel card">
          <h4 className="text-secondary">全局普通 Pareto</h4>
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
            <thead>
              <tr>
                <th>Cost</th>
                <th>Cmds</th>
                <th>实分</th>
                <th>昵称</th>
              </tr>
            </thead>
            <tbody>
              {safeNormal.map((s, i) => (
                <tr key={i}>
                  <td>{s.cost}</td>
                  <td>{s.cmds}</td>
                  <td>{formatScore(s.realScore || score(level, s.cost, s.cmds))}</td>
                  <td>{s.nick || "-"}</td>
                </tr>
              ))}
              {safeNormal.length === 0 && (
                <tr>
                  <td colSpan="4" className="text-muted" style={{ textAlign: "center" }}>
                    暂无普通解
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="ck-scores-panel card">
          <h4 className="text-secondary">全局 EXTRA Pareto</h4>
          <table className="ck-table">
            <thead>
              <tr>
                <th>Cost</th>
                <th>Cmds</th>
                <th>实分</th>
                <th>虚分</th>
                <th>EXTRA</th>
                <th>昵称</th>
              </tr>
            </thead>
            <tbody>
              {safeExtra.map((s, i) => (
                <tr key={i}>
                  <td>{s.cost}</td>
                  <td>{s.cmds}</td>
                  <td>{formatScore(s.realScore || score(level, s.cost, s.cmds))}</td>
                  <td>{formatScore(s.virtualScore)}</td>
                  <td>{s.extraOps.join("+")}</td>
                  <td>{s.nick || "-"}</td>
                </tr>
              ))}
              {safeExtra.length === 0 && (
                <tr>
                  <td colSpan="6" className="text-muted" style={{ textAlign: "center" }}>
                    暂无 EXTRA 解
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="ck-scores-panel card">
          <h4 className="text-secondary">我的普通最优解 (本地)</h4>
          <table className="ck-table">
            <thead>
              <tr>
                <th>Cost</th>
                <th>Cmds</th>
                <th>实分</th>
              </tr>
            </thead>
            <tbody>
              {safeParetoScores.map((s, i) => (
                <tr key={i}>
                  <td>{s.cost}</td>
                  <td>{s.cmds}</td>
                  <td>{formatScore(normalizedScore(s, cloud, level))}</td>
                </tr>
              ))}
              {safeParetoScores.length === 0 && (
                <tr>
                  <td colSpan="3" className="text-muted" style={{ textAlign: "center" }}>
                    暂无记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {bestMine && (
            <p className="text-muted" style={{ fontSize: "12px", marginTop: "6px" }}>
              我的最佳 {formatScore(mineBestScore)} 分，与云端普通最佳差 {
                formatScore(Math.max(0, cloudBestScore - mineBestScore))
              } 分。
            </p>
          )}
        </div>
      </aside>
    </div>
  );
}
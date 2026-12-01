import React, { useState, useEffect, useMemo } from "react";
import { parse, run } from "./engine";
import { LEVELS } from "./levels";
import { watchPareto, submitPareto, score, pareto, best } from "./store";
import "./ck.css";

const DEFAULT_SLOTS = 8;

export default function CKPage() {
  const [levelId, setLevelId] = useState(LEVELS[0].id);
  const level = LEVELS.find(l => l.id === levelId);
  // 关卡规定的输入个数：Cost 口径按它算，避免用自定义输入框长度压分
  const kIn = level.tests[0].in.length;

  const [slots, setSlots] = useState(level.defaultSlots || DEFAULT_SLOTS);
  const [inputStr, setInputStr] = useState(level.tests[0].in.join(", "));
  const [outputSlot, setOutputSlot] = useState((level.defaultSlots || DEFAULT_SLOTS) - 1);
  const [code, setCode] = useState("");

  const [logs, setLogs] = useState([]);
  const [trace, setTrace] = useState([]);
  const [traceIdx, setTraceIdx] = useState(0);
  const [scores, setScores] = useState([]);

  // [NEW] 云端全局前沿 + 上报中状态 + 本地昵称（可留空）
  const [cloud, setCloud] = useState([]);
  const [busy, setBusy] = useState(false);
  const [nick, setNick] = useState(() => localStorage.getItem("ck_nick") || "");

  const [showIntro, setShowIntro] = useState(false);

  const parsedInputs = useMemo(() => {
    return inputStr.split(/[,，\s]+/).filter(Boolean).map(s => Number(s)).filter(n => !isNaN(n));
  }, [inputStr]);

  // Cost 用关卡输入个数 kIn 口径；指令里出现的最深槽位才是真实占用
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
    setScores(savedScores ? JSON.parse(savedScores) : []);
  }, [levelId, level]);

  // [NEW] 订阅当前关卡的云端前沿（匿名可读，实时更新）
  useEffect(() => {
    setCloud([]);
    const un = watchPareto(level.id, (list) => setCloud(list || []));
    return () => un();
  }, [level.id]);

  // [NEW] 昵称改动落盘
  useEffect(() => { localStorage.setItem("ck_nick", nick); }, [nick]);

  useEffect(() => {
    const stateToSave = { slots, inputStr, outputSlot, code };
    localStorage.setItem(`ck_state_${level.id}`, JSON.stringify(stateToSave));
  }, [slots, inputStr, outputSlot, code, level.id]);

  useEffect(() => {
    const minValidSlot = parsedInputs.length;
    if (outputSlot < minValidSlot || outputSlot >= slots) setOutputSlot(slots - 1);
  }, [parsedInputs.length, slots, outputSlot]);

  const handleKeyDown = (e) => {
    const invalidChars = ["+", "*", "&", "%", "=", "!"];
    if (invalidChars.includes(e.key)) {
      e.preventDefault();
      setLogs([{ type: "error", msg: `禁止输入非法符号: ${e.key}` }]);
    }
  };

  const handleRun = async () => {
    setLogs([]);
    setTrace([]);
    setTraceIdx(0);

    if (parsedInputs.length === 0) return setLogs([{ type: "error", msg: "请输入测试数据" }]);
    // [NEW] 输出槽必须落在输入槽之后，否则 Cost 口径可被压低
    if (outputSlot < kIn) return setLogs([{ type: "error", msg: "输出槽位不能是输入槽" }]);

    const { code: parsedCode, errors } = parse(code, slots);
    if (errors.length > 0) return setLogs([{ type: "error", msg: errors[0] }]);
    if (parsedCode.length === 0) return setLogs([{ type: "error", msg: "代码为空" }]);

    const res = run(parsedCode, slots, parsedInputs.length, outputSlot, parsedInputs);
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
      setLogs([{ type: "warning", msg: `自定义运行输出: ${res.output}，未通过关卡内置测试。` }]);
      return;
    }

    const best = { cost: currentCost, cmds: parsedCode.length, date: Date.now() };
    saveScore(best);
    setLogs([{ type: "success", msg: `测试全通过！(Cost, Cmds) = (${best.cost}, ${best.cmds})，本地分 ${score(level, best.cost, best.cmds)}，耗时 ${res.steps} 步。正在上报云端...` }]);

    // [NEW] 匿名上报全局前沿
    setBusy(true);
    try {
      const r = await submitPareto(level.id, best.cost, best.cmds, { nick });
    if (r.error) {
      setLogs(p => p.concat([{ type: "error", msg: `上报失败：${r.error}` }]));
    } else {
      setCloud(r.list || cloud);
      setLogs(p => p.concat([{
        type: r.ok ? "success" : "warning",
        msg: r.ok
          ? `已写入全局前沿，当前前沿 ${r.list.length} 个点。`
          : "已被前沿中更优解支配，未写入（成绩仍记在本地）。",
      }]));
    }
    } catch (e) {
      setLogs(p => p.concat([{ type: "error", msg: `上报失败：${e.message || e}` }]));
    } finally {
      setBusy(false);
    }
  };

  const saveScore = (newScore) => {
    const isDominated = scores.some(s => s.cost <= newScore.cost && s.cmds <= newScore.cmds);
    if (isDominated) return;
    const newScores = scores.filter(s => !(newScore.cost <= s.cost && newScore.cmds <= s.cmds));
    newScores.push(newScore);
    newScores.sort((a, b) => a.cost - b.cost || a.cmds - b.cmds);
    setScores(newScores);
    localStorage.setItem(`ck_scores_${level.id}`, JSON.stringify(newScores));
  };

  const myFront = pareto(scores);
  const bestMine = best(myFront, level);
  const bestCloud = best(cloud, level);
  const currentFrame = trace[traceIdx] || { p: Array.from({ length: slots }, () => ({ n: 0n, d: 1n })) };

  const safeCloud = Array.isArray(cloud) ? cloud : [];
  const safeScores = Array.isArray(scores) ? scores : [];
  const safeParetoScores = pareto(safeScores);
  return (
    <div className="ck-layout">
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
              <p><b>标签跳转：</b> 你可以在行首写 <code>@loop:</code> 定义标签，然后在 if 中使用 <code>@loop</code> 代替行号。</p>
              <p><b>计分规则：</b> 系统计算你实际用到的最深层槽位与代码行数，记为 <code>(Cost, Cmds)</code>，两者越小越好；得分按 Cmds 为主、Cost 为辅折算为 0 到 1000 分。</p>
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
          {LEVELS.map(l => (
            <button
              key={l.id}
              className={`btn ${l.id === levelId ? "btn-primary" : "btn-secondary"}`}
              onClick={() => setLevelId(l.id)}
              style={{ width: "100%", marginBottom: "8px", textAlign: "left" }}
            >
              {l.name}
            </button>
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
            最大槽位: {maxUsedSlot} <br/>
            Cost = {maxUsedSlot + 1} (总) - {kIn} (输入) - 1 (输出) = <b>{currentCost}</b>
          </div>
        </div>
      </aside>

      <main className="ck-main">
        <div className="ck-header card">
          <h3 className="text-primary">{level.name}</h3>
          <p className="text-secondary">{level.desc}</p>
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
        </div>

        <div className="ck-controls">
          <button onClick={handleRun} disabled={busy} className="btn btn-primary" style={{ width: "100%" }}>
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

        {/* [NEW] 云端全局前沿 */}
        <div className="ck-scores-panel card">
          <h4 className="text-secondary">全局最优解 (Pareto)</h4>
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
            <thead><tr><th>Cost</th><th>Cmds</th><th>分</th><th>昵称</th></tr></thead>
            <tbody>
              {safeCloud.map((s, i) => (
                <tr key={i}>
                  <td>{s.cost}</td><td>{s.cmds}</td>
                  <td>{score(level, s.cost, s.cmds)}</td>
                  <td>{s.nick || "-"}</td>
                </tr>
              ))}
              {safeCloud.length === 0 && <tr><td colSpan="4" className="text-muted" style={{ textAlign: "center" }}>暂无云端记录</td></tr>}
            </tbody>
          </table>
        </div>

        {/* 本地最优解 */}
        <div className="ck-scores-panel card">
          <h4 className="text-secondary">我的最优解 (本地)</h4>
          <table className="ck-table">
            <thead><tr><th>Cost</th><th>Cmds</th><th>分</th></tr></thead>
            <tbody>
              {safeParetoScores.map((s, i) => (
                <tr key={i}><td>{s.cost}</td><td>{s.cmds}</td><td>{score(level, s.cost, s.cmds)}</td></tr>
              ))}
              {safeParetoScores.length === 0 && <tr><td colSpan="3" className="text-muted" style={{ textAlign: "center" }}>暂无记录</td></tr>}
            </tbody>
          </table>
          {bestMine && (
            <p className="text-muted" style={{ fontSize: "12px", marginTop: "6px" }}>
              我的最佳 {score(level, bestMine.cost, bestMine.cmds)} 分，与云端最佳差 {
                Math.max(0, (bestCloud ? score(level, bestCloud.cost, bestCloud.cmds) : 0) - score(level, bestMine.cost, bestMine.cmds))
              } 分。
            </p>
          )}
        </div>
      </aside>
    </div>
  );
}

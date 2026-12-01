import React, { useState, useEffect, useMemo } from "react";
import { parse, run } from "./engine"; 
import { LEVELS } from "./levels";
import "./ck.css";

// 全局默认配置
const DEFAULT_SLOTS = 8;

export default function CKPage() {
  const [levelId, setLevelId] = useState(LEVELS[0].id);
  const level = LEVELS.find(l => l.id === levelId);

  // 用户配置（从 localStorage 读取，如果没有则用关卡默认值）
  const [slots, setSlots] = useState(level.defaultSlots || DEFAULT_SLOTS);
  const [inputStr, setInputStr] = useState(level.tests[0].in.join(", "));
  const [outputSlot, setOutputSlot] = useState((level.defaultSlots || DEFAULT_SLOTS) - 1);
  const [code, setCode] = useState("");

  // 运行结果 & 状态
  const [logs, setLogs] = useState([]);
  const [trace, setTrace] = useState([]);
  const [traceIdx, setTraceIdx] = useState(0);
  const [scores, setScores] = useState([]);
  
  // 介绍页开关
  const [showIntro, setShowIntro] = useState(false);

  // 解析输入
  const parsedInputs = useMemo(() => {
    return inputStr.split(/[,，\s]+/).filter(Boolean).map(s => Number(s)).filter(n => !isNaN(n));
  }, [inputStr]);

  // 动态计算实际使用的最大槽位和 Cost
  const { maxUsedSlot, currentCost } = useMemo(() => {
    let maxSlot = Math.max(outputSlot, parsedInputs.length - 1);
    const lines = code.split('\n');
    for (const line of lines) {
      const t = line.replace(/#.*$/, "").trim();
      if (!t || t.startsWith('@')) continue;
      const tok = t.split(/\s+/);
      const extractSlots = (tokens, count) => {
        for (let i = 1; i <= count; i++) {
          if (tokens[i] && /^\d+$/.test(tokens[i])) maxSlot = Math.max(maxSlot, Number(tokens[i]));
        }
      };
      if (['-', '/', 'cmp'].includes(tok[0])) extractSlots(tok, 3);
      else if (tok[0] === 'if') extractSlots(tok, 2);
    }
    return { maxUsedSlot: maxSlot, currentCost: (maxSlot + 1) - parsedInputs.length - 1 };
  }, [code, outputSlot, parsedInputs]);

  // 切换关卡：加载该关卡的历史状态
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
      // 首次进入该关卡，给默认配置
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

  // 每次修改代码或配置时，自动保存状态
  useEffect(() => {
    const stateToSave = { slots, inputStr, outputSlot, code };
    localStorage.setItem(`ck_state_${level.id}`, JSON.stringify(stateToSave));
  }, [slots, inputStr, outputSlot, code, level.id]);

  // 自动修正 outputSlot 与滑块
  useEffect(() => {
    const minValidSlot = parsedInputs.length;
    if (outputSlot < minValidSlot || outputSlot >= slots) {
      setOutputSlot(slots - 1);
    }
  }, [parsedInputs.length, slots, outputSlot]);

  const handleKeyDown = (e) => {
    const invalidChars = ['+', '*', '&', '%', '=', '!'];
    if (invalidChars.includes(e.key)) {
      e.preventDefault();
      setLogs([{ type: "error", msg: `禁止输入非法符号: ${e.key}` }]);
    }
  };

  const handleRun = () => {
    setLogs([]);
    setTrace([]);
    setTraceIdx(0);

    if (parsedInputs.length === 0) return setLogs([{ type: "error", msg: "请输入测试数据" }]);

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

    // 校验所有内置测试用例
    let allPass = true;
    for (const t of level.tests) {
      const r = run(parsedCode, slots, t.in.length, outputSlot, t.in);
      if (!r.ok || r.output.toString() !== t.out[0].toString()) {
        allPass = false;
        break;
      }
    }

    if (allPass) {
      setLogs([{ type: "success", msg: `✅ 测试全通过！得分 (Cost, Cmds) = (${currentCost}, ${parsedCode.length})，耗时 ${res.steps} 步。` }]);
      saveScore({ cost: currentCost, cmds: parsedCode.length, date: Date.now() });
    } else {
      setLogs([{ type: "warning", msg: `⚠️ 自定义运行输出: ${res.output}，未通过关卡内置测试。` }]);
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

  const currentFrame = trace[traceIdx] || { p: Array.from({ length: slots }, () => ({ n: 0n, d: 1n })) };

  return (
    <div className="ck-layout">
      {/* 规则介绍遮罩层 */}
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
              <p><b>计分规则：</b> 系统会计算你实际用到的最深层槽位和代码行数，记为 <code>(Cost, Cmds)</code>。Cost 越少、Cmds 越少越好。</p>
            </div>
            <button className="btn btn-primary" onClick={() => setShowIntro(false)} style={{ marginTop: '20px' }}>我知道了</button>
          </div>
        </div>
      )}

      <aside className="ck-sidebar card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
          <h3 className="text-primary" style={{ margin: 0 }}>破碎的唱片机</h3>
          <button className="btn btn-secondary" onClick={() => setShowIntro(true)} style={{ padding: '4px 8px', fontSize: '12px' }}>游玩指南</button>
        </div>
        
        <div className="ck-levels">
          {LEVELS.map(l => (
            <button 
              key={l.id} 
              className={`btn ${l.id === levelId ? "btn-primary" : "btn-secondary"}`} 
              onClick={() => setLevelId(l.id)}
              style={{ width: '100%', marginBottom: '8px', textAlign: 'left' }}
            >
              {l.name}
            </button>
          ))}
        </div>

        <div className="ck-config">
          <h4 className="text-secondary">运行配置</h4>
          
          <label className="text-primary">最大可用槽位: {slots}</label>
          <input type="range" min="3" max="20" value={slots} onChange={e => setSlots(Number(e.target.value))} />
          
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
            Cost = {maxUsedSlot + 1} (总) - {parsedInputs.length} (输入) - 1 (输出) = <b>{currentCost}</b>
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
          <button onClick={handleRun} className="btn btn-primary" style={{ width: '100%' }}>运行并校验</button>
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
          <h4 className="text-secondary">最优解 (Pareto 前沿)</h4>
          <table className="ck-table">
            <thead><tr><th>Cost</th><th>Cmds</th></tr></thead>
            <tbody>
              {scores.map((s, i) => (
                <tr key={i}><td>{s.cost}</td><td>{s.cmds}</td></tr>
              ))}
              {scores.length === 0 && <tr><td colSpan="2" className="text-muted" style={{textAlign:"center"}}>暂无记录</td></tr>}
            </tbody>
          </table>
        </div>
      </aside>
    </div>
  );
}
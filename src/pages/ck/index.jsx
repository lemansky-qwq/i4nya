import React, { useState, useEffect, useMemo } from "react";
import { parse, run } from "./engine"; 
import { LEVELS } from "./levels";
import "./ck.css";

export default function CKPage() {
  const [levelId, setLevelId] = useState(LEVELS[0].id);
  const level = LEVELS.find(l => l.id === levelId);

  // 用户配置
  const [slots, setSlots] = useState(8); // 作为最大可用槽位限制
  const [inputStr, setInputStr] = useState("5, 7");
  const [outputSlot, setOutputSlot] = useState(7);
  const [code, setCode] = useState("");

  // 运行结果 & 状态
  const [logs, setLogs] = useState([]);
  const [trace, setTrace] = useState([]);
  const [traceIdx, setTraceIdx] = useState(0);
  const [scores, setScores] = useState([]);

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
      
      // 提取操作数中的槽位索引（忽略标签和非数字）
      const extractSlots = (tokens, count) => {
        for (let i = 1; i <= count; i++) {
          if (tokens[i] && /^\d+$/.test(tokens[i])) {
            maxSlot = Math.max(maxSlot, Number(tokens[i]));
          }
        }
      };

      if (tok[0] === '-' || tok[0] === '/' || tok[0] === 'cmp') {
        extractSlots(tok, 3);
      } else if (tok[0] === 'if') {
        extractSlots(tok, 2);
      }
    }
    
    const usedSlots = maxSlot + 1;
    return {
      maxUsedSlot: maxSlot,
      currentCost: usedSlots - parsedInputs.length - 1
    };
  }, [code, outputSlot, parsedInputs]);

  // 初始化关卡
  useEffect(() => {
    setSlots(8);
    setInputStr(level.tests[0].in.join(", "));
    setOutputSlot(7);
    setCode("");
    setTrace([]);
    setLogs([]);
    
    const saved = localStorage.getItem(`ck_scores_${level.id}`);
    setScores(saved ? JSON.parse(saved) : []);
  }, [levelId, level]);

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

    if (parsedInputs.length === 0) {
      return setLogs([{ type: "error", msg: "请输入测试数据" }]);
    }

    // 1. 解析代码
    const { code: parsedCode, errors } = parse(code, slots);
    if (errors.length > 0) {
      return setLogs([{ type: "error", msg: errors[0] }]);
    }
    if (parsedCode.length === 0) {
      return setLogs([{ type: "error", msg: "代码为空" }]);
    }

    // 2. 运行当前自定义输入
    const res = run(parsedCode, slots, parsedInputs.length, outputSlot, parsedInputs);
    
    if (!res.ok) {
      setLogs([{ type: "error", msg: res.error }]);
      if (res.trace) setTrace(res.trace);
      return;
    }

    setTrace(res.trace);
    setTraceIdx(res.trace.length - 1);

    // 3. 校验内置测试用例
    let allPass = true;
    for (const t of level.tests) {
      const r = run(parsedCode, slots, t.in.length, outputSlot, t.in);
      if (!r.ok || r.output.toString() !== t.out[0].toString()) {
        allPass = false;
        break;
      }
    }

        if (allPass) {
      // 结算时直接给出 (cost, cmd)
      const finalCost = currentCost;
      const finalCmds = parsedCode.length;
      
      setLogs([{ 
        type: "success", 
        msg: `✅ 测试全通过！当前解得分 (Cost, Cmds) = (${finalCost}, ${finalCmds})，实际耗时 ${res.steps} 步。` 
      }]);
      
      // 存入最优解列表
      saveScore({ cost: finalCost, cmds: finalCmds, date: Date.now() });
    } else {
      setLogs([{ type: "warning", msg: `⚠️ 自定义输入运行输出: ${res.output}，未通过关卡内置测试。` }]);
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
      <aside className="ck-sidebar card">
        <h3 className="text-primary">破碎的唱片机</h3>
        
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
            实际用到最大槽位: {maxUsedSlot} <br/>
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
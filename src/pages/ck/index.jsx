import React, { useState, useEffect, useMemo } from "react";
import { parse, run } from "./engine";
import { LEVELS, CHAPTERS } from "./levels";
import { watchPareto, submitPareto, score, extraScore, pareto, best, mergePoints, toList, watchPersonalScores, submitPersonalScore, compactPersonalScores, watchAllPersonalScores, watchAllPareto, watchLeaderboard, submitLeaderboard, submitLeaderboardDetails, fetchLeaderboardDetails } from "./store";
import { calculateLeaderboardStats, rankLeaderboard } from "./leaderboard";
import { auth } from "../../lib/firebase";
import { onAuthStateChanged } from "firebase/auth";
import { getProfileByUid } from "../../lib/pu";
import "./ck.css";

const DEFAULT_SLOTS = 8;

function downloadFile(filename, content, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFilename(value) {
  return String(value || "player").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 48) || "player";
}

function compactLocalPoints(points) {
  const all = mergePoints(Array.isArray(points) ? points : []);
  const normal = pareto(all.filter(point => !point.extraOps?.length));
  const extra = pareto(all.filter(point => point.extraOps?.length))
    .filter(point => !normal.some(p => p.cost <= point.cost && p.cmds <= point.cmds));
  return [...normal, ...extra].sort((a, b) => a.cost - b.cost || a.cmds - b.cmds);
}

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
  const [busy, setBusy] = useState(false);
  const [nick, setNick] = useState(() => localStorage.getItem("ck_nick") || "");
  const [showIntro, setShowIntro] = useState(false);
  const [user, setUser] = useState(auth.currentUser || null);
  const [personalScores, setPersonalScores] = useState([]);
  const [allPersonalScores, setAllPersonalScores] = useState({});
  const [allPersonalReady, setAllPersonalReady] = useState(false);
  const [personalSyncReady, setPersonalSyncReady] = useState(false);
  const [personalSyncWarning, setPersonalSyncWarning] = useState("");
  const [allPareto, setAllPareto] = useState({});
  const [allParetoReady, setAllParetoReady] = useState(false);
  const [leaderboard, setLeaderboard] = useState([]);
  const [leaderboardReady, setLeaderboardReady] = useState(false);
  const [leaderboardReadError, setLeaderboardReadError] = useState("");
  const [leaderboardSyncError, setLeaderboardSyncError] = useState("");
  const [rankingMode, setRankingMode] = useState("score");
  const [expandedUid, setExpandedUid] = useState("");
  const [leaderboardDetails, setLeaderboardDetails] = useState({});
  const [profileNickname, setProfileNickname] = useState("");
  const [profileReady, setProfileReady] = useState(false);
  const [progress, setProgress] = useState(() => {
    try { return JSON.parse(localStorage.getItem("ck_progress") || "{}"); }
    catch { return {}; }
  });
  const signedIn = !!user && !user.isAnonymous;

  const parsedInputs = useMemo(() => {
    return inputStr.split(/[,，\s]+/).filter(Boolean).map(s => Number(s)).filter(n => !isNaN(n));
  }, [inputStr]);

  const usedOps = useMemo(() => getUsedOps(code), [code]);
  const levelPassed = id => {
    const target = LEVELS.find(x => x.id === id);
    if (!target) return false;
    let localPoints = [];
    try { localPoints = JSON.parse(localStorage.getItem(`ck_scores_${id}`) || "[]"); }
    catch { localPoints = []; }
    const points = mergePoints(toList(allPersonalScores[id]), localPoints);
    const normalFront = pareto(mergePoints(allPareto[id]?.normal, points.filter(p => !p.extraOps?.length)));
    // 旧版 progress 只保存布尔值，不能直接当作通过；必须能找到当前有效的正分记录。
    return points.some(p => !p.specialFullMark && score(target, p, normalFront) > 0);
  };
  const chapterUnlocked = ch => {
    if (!ch) return false;
    if (ch.defaultUnlocked || !ch.requires?.length) return true;
    return ch.requires.every(req => {
      const passed = CHAPTERS.find(x => x.id === req.chapterId)?.levels || [];
      return passed.filter(id => levelPassed(id)).length >= (req.passed || passed.length);
    });
  };
  const levelUnlocked = l => !l?.requires?.length || l.requires.every(levelPassed);
  const unlocked = chapterUnlocked(chapter) && levelUnlocked(level);
  const ch2Unlocked = chapterUnlocked(CHAPTERS.find(c => c.id === "ch2"));
  const extraOps = useMemo(() => {
    const allowed = new Set(chapter?.extraOps || []);
    return [...usedOps].filter(op => allowed.has(op));
  }, [usedOps, chapter]);

  // 例如 Homo / Homo Plus 不使用 / 时破格满分，但不计入积分。
  const specialFullMark = useMemo(() => {
    const rule = level.specialRules;
    return !!(rule?.fullMark && (rule.absentOps || []).every(op => !usedOps.has(op)));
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
      const compacted = compactLocalPoints(savedScores ? JSON.parse(savedScores) : []);
      setScores(compacted);
      localStorage.setItem(`ck_scores_${level.id}`, JSON.stringify(compacted));
    } catch (e) {
      console.warn(`读取本地成绩失败：${level.id}`, e);
      setScores([]);
    }
  }, [levelId, level]);

  useEffect(() => onAuthStateChanged(auth, setUser), []);

  useEffect(() => {
    if (!signedIn) { setPersonalScores([]); return; }
    const un = watchPersonalScores(user.uid, level.id, setPersonalScores);
    return () => un();
  }, [signedIn, user, level.id]);

  // 登录后先补同步本地成绩，再建立全量个人成绩监听。
  // 这样排行榜不会在初始空快照或本地成绩尚未上传时提交半成品数据。
  useEffect(() => {
    let alive = true;
    let unsubscribe = () => {};

    if (!signedIn) {
      setAllPersonalScores({});
      setAllPersonalReady(false);
      setPersonalSyncReady(false);
      setPersonalSyncWarning("");
      setProfileNickname("");
      setProfileReady(false);
      return () => { alive = false; };
    }

    const uid = user.uid;
    setAllPersonalScores({});
    setAllPersonalReady(false);
    setPersonalSyncReady(false);
    setPersonalSyncWarning("");
    setProfileReady(false);
    setProfileNickname(user.displayName || "玩家");

    getProfileByUid(uid).then(profile => {
      if (alive) {
        setProfileNickname(profile?.nickname || user.displayName || "玩家");
        setProfileReady(true);
      }
    }).catch(() => {
      if (alive) {
        setProfileNickname(user.displayName || "玩家");
        setProfileReady(true);
      }
    });

    const initPersonalData = async () => {
      const jobs = [];
      const warnings = [];
      for (const target of LEVELS) {
        try {
          const localPoints = JSON.parse(localStorage.getItem(`ck_scores_${target.id}`) || "[]");
          if (!Array.isArray(localPoints)) continue;
          for (const point of localPoints) {
            jobs.push(submitPersonalScore(uid, target.id, {
              ...point,
              nick: point.nick || user.displayName || "",
            }));
          }
        } catch (e) {
          warnings.push(`${target.id}：${e?.message || e}`);
        }
      }

      const results = await Promise.all(jobs);
      for (const result of results) {
        if (result?.error) warnings.push(result.error);
      }

      // 将历史版逐条成绩压缩为个人 normal / extra Pareto，后续只保留前沿点。
      const compactResults = await Promise.all(LEVELS.map(target => compactPersonalScores(uid, target.id)));
      for (const result of compactResults) {
        if (result?.error) warnings.push(result.error);
      }
      if (!alive) return;

      if (warnings.length) setPersonalSyncWarning(`部分本地成绩未能同步：${warnings.slice(0, 3).join("；")}`);
      unsubscribe = watchAllPersonalScores(uid, data => {
        if (!alive) return;
        setAllPersonalScores(data || {});
        setAllPersonalReady(true);
      }, error => {
        if (alive) setPersonalSyncWarning(`读取个人云端成绩失败：${error?.message || error}`);
      });
      setPersonalSyncReady(true);
    };

    initPersonalData().catch(error => {
      if (alive) setPersonalSyncWarning(`同步个人成绩失败：${error?.message || error}`);
    });

    return () => {
      alive = false;
      unsubscribe();
    };
  }, [signedIn, user?.uid]);

  useEffect(() => {
    setLeaderboardReady(false);
    setLeaderboardReadError("");
    return watchLeaderboard(rows => {
      setLeaderboard(rows);
      setLeaderboardReady(true);
    }, error => {
      setLeaderboardReadError(error?.message || String(error));
    });
  }, []);

  useEffect(() => {
    setAllParetoReady(false);
    return watchAllPareto(LEVELS.map(item => item.id), data => {
      setAllPareto(data || {});
      setAllParetoReady(true);
    }, error => {
      setLeaderboardSyncError(`读取公共 Pareto 失败：${error?.message || error}`);
    });
  }, []);

  // 将当前用户的个人 Pareto 镜像发布到独立公共节点；其他访客展开用户时才按需读取。
  useEffect(() => {
    if (!signedIn || !allPersonalReady || !personalSyncReady) return;
    submitLeaderboardDetails(user.uid, allPersonalScores).then(result => {
      if (result?.error) setLeaderboardSyncError(`排行榜解法发布失败：${result.error}`);
    }).catch(error => {
      setLeaderboardSyncError(`排行榜解法发布失败：${error?.message || error}`);
    });
  }, [signedIn, user?.uid, allPersonalReady, personalSyncReady, allPersonalScores]);

  useEffect(() => {
    if (!signedIn || !allPersonalReady || !personalSyncReady || !allParetoReady || !profileReady) return;
    const stats = calculateLeaderboardStats(allPersonalScores, allPareto);
    submitLeaderboard(user.uid, {
      nickname: profileNickname || user.displayName || "玩家",
      ...stats,
    }).then(result => {
      if (result?.error) setLeaderboardSyncError(`排行榜同步失败：${result.error}`);
      else setLeaderboardSyncError("");
    }).catch(error => {
      setLeaderboardSyncError(`排行榜同步失败：${error?.message || error}`);
    });
  }, [signedIn, user?.uid, user?.displayName, profileNickname, profileReady,
      allPersonalReady, personalSyncReady, allParetoReady, allPersonalScores, allPareto]);

  useEffect(() => {
    setCloud({ normal: [], extra: [] });
    const un = watchPareto(level.id, (tracks) => {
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

  const handleKeyDown = (e) => {
    const invalidChars = ["+", "*", "&", "%", "=", "!"];
    if (invalidChars.includes(e.key)) {
      e.preventDefault();
      setLogs([{ type: "error", msg: `禁止输入非法符号: ${e.key}` }]);
    }
  };

  const saveScore = newScore => {
    const next = compactLocalPoints([...scores, newScore]);
    setScores(next);
    localStorage.setItem(`ck_scores_${level.id}`, JSON.stringify(next));
  };

  const handleRun = async () => {
    setLogs([]);
    setTrace([]);
    setTraceIdx(0);

    if (!unlocked) return setLogs([{ type: "error", msg: "当前章节尚未解锁" }]);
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
    let failed = [];

for (const t of level.tests) {
  const r = run(parsedCode, slots, t.in.length, outputSlot, t.in);
  if (!r.ok) {
    failed.push(`输入 (${t.in.join(", ")})：运行错误：${r.error}`);
  } else if (r.output.toString() !== t.out[0].toString()) {
    failed.push(`输入 (${t.in.join(", ")})：期望 ${t.out[0]}，实际 ${r.output}`);
  }
}

if (failed.length) {
  setLogs([
    { type: "warning", msg: `自定义运行输出: ${res.output}，未通过 ${failed.length} 组内置测试。` },
    ...failed.slice(0, 2).map(msg => ({ type: "error", msg })),
    ...(failed.length > 2 ? [{ type: "warning", msg: `另有 ${failed.length - 2} 组错误未显示。` }] : []),
  ]);
  return;
}

    const resultScore = { cost: currentCost, cmds: parsedCode.length, date: Date.now(), at: Date.now(), solution: code, extraOps };
    const mergedNormalBefore = pareto(mergePoints(cloud.normal, personalScores.filter(p => !p.extraOps?.length), scores.filter(p => !p.extraOps?.length)));
    const realScore = specialFullMark ? Number(level.difficulty || 100) : score(level, resultScore, mergedNormalBefore);
    const virtualScore = extraOps.length ? extraScore(level, resultScore, mergedNormalBefore) : 0;
    resultScore.realScore = realScore;
    resultScore.virtualScore = virtualScore;
    const isExtra = extraOps.length > 0;

    // 本地保留普通与 EXTRA 两类解，合并时再分别计算前沿。
    if (!specialFullMark) saveScore(resultScore);
    const nextProgress = { ...progress };
    if (!specialFullMark && realScore > 0) {
      nextProgress[level.id] = Math.max(Number(nextProgress[level.id]) || 0, realScore);
      setProgress(nextProgress);
      localStorage.setItem("ck_progress", JSON.stringify(nextProgress));
    }

    const pointText = specialFullMark
      ? `破格满分 ${realScore}（仅更新 Pareto，不计积分）`
      : `实分 ${realScore}${virtualScore ? ` + ${virtualScore}i` : ""}`;

    setLogs([{
      type: "success",
      msg: `测试全通过！(Cost, Cmds) = (${resultScore.cost}, ${resultScore.cmds})，${pointText}，耗时 ${res.steps} 步。正在上报云端...`,
    }]);

    setBusy(true);
    try {
      const r = signedIn ? await submitPareto(level.id, resultScore.cost, resultScore.cmds, {
        nick, uid: user.uid, solution: code, extraOps, realScore, virtualScore, specialFullMark,
      }) : { skipped: true };
      if (signedIn && !specialFullMark) {
        const personalResult = await submitPersonalScore(user.uid, level.id, { ...resultScore, nick, solution: code, extraOps, realScore, virtualScore, specialFullMark });
        if (personalResult.error) setLogs(p => p.concat([{ type: "warning", msg: `个人云端同步失败：${personalResult.error}` }]));
      }

      if (!signedIn) {
        setLogs(p => p.concat([{ type: "warning", msg: "成绩已保存在本地；登录后可同步到云端并更新个人成绩。" }]));
      } else if (r.error) {
        setLogs(p => p.concat([{ type: "error", msg: `上报失败：${r.error}` }]));
      } else {
        setCloud({ normal: r.normal || cloud.normal || [], extra: r.extra || cloud.extra || [] });
        const laneName = r.track === "extra" ? "EXTRA" : "普通";
        setLogs(p => p.concat([{
          type: r.ok ? "success" : "warning",
          msg: r.ok
            ? `已写入 ${laneName} Pareto，当前该赛道 ${r.list.length} 个点。`
            : r.duplicate
              ? `${laneName} Pareto 中已有相同 (Cost, Cmds) 记录，未重复写入。`
              : r.normalDominated ? "该 EXTRA 解被普通 Pareto 支配，不进入 EXTRA 前沿。" : `该解已被 ${laneName} Pareto 中更优解支配，未写入。`,
        }]));
      }
    } catch (e) {
      setLogs(p => p.concat([{ type: "error", msg: `上报失败：${e.message || e}` }]));
    } finally {
      setBusy(false);
    }
  };

  const mergedMine = mergePoints(scores, personalScores);
  const myFront = pareto(mergedMine.filter(p => !p.extraOps?.length));
  const bestMine = best(myFront, level, myFront);
  const bestCloud = best(cloud.normal || [], level, cloud.normal || []);
  const mergedNormal = pareto(mergePoints(cloud.normal, mergedMine.filter(p => !p.extraOps?.length)));
  const mergedExtra = pareto(mergePoints(cloud.extra, mergedMine.filter(p => p.extraOps?.length)).filter(e => !mergedNormal.some(n => n.cost <= e.cost && n.cmds <= e.cmds)));
  const currentFrame = trace[traceIdx] || { p: Array.from({ length: slots }, () => ({ n: 0n, d: 1n })) };
  const safeNormal = mergedNormal;
  const safeExtra = mergedExtra;
  const safeParetoScores = pareto(mergedMine.filter(p => !p.extraOps?.length));
  const passedRanking = useMemo(() => rankLeaderboard(leaderboard, "passed"), [leaderboard]);
  const scoreRanking = useMemo(() => rankLeaderboard(leaderboard, "score"), [leaderboard]);
  const activeRanking = rankingMode === "passed" ? passedRanking : scoreRanking;
  const globalNormalFront = mergedNormal;

  const loadLeaderboardDetails = async uid => {
    setLeaderboardDetails(old => ({ ...old, [uid]: { loading: true } }));
    const result = await fetchLeaderboardDetails(uid);
    setLeaderboardDetails(old => ({
      ...old,
      [uid]: result?.error
        ? { error: result.error }
        : { data: result?.levels || {}, updatedAt: result?.updatedAt || 0 },
    }));
  };

  const toggleLeaderboardDetails = uid => {
    if (expandedUid === uid) {
      setExpandedUid("");
      return;
    }
    setExpandedUid(uid);
    const cached = leaderboardDetails[uid];
    if (!cached || cached.error) loadLeaderboardDetails(uid);
  };

  const getOwnParetoLevels = () => Object.fromEntries(LEVELS.map(target => {
    const points = toList(allPersonalScores[target.id]);
    return [target.id, {
      normal: points.filter(p => p.track !== "extra" && !p.extraOps?.length),
      extra: points.filter(p => p.track === "extra" || p.extraOps?.length),
    }];
  }));

  const downloadUserPareto = row => {
    if (!signedIn || row.uid !== user?.uid) return;
    const payload = {
      uid: row.uid,
      nickname: row.nickname,
      exportedAt: new Date().toISOString(),
      levels: getOwnParetoLevels(),
    };
    downloadFile(`${safeFilename(row.nickname)}_CK_Pareto.json`, JSON.stringify(payload, null, 2), "application/json;charset=utf-8");
  };

  const downloadPointSolution = (row, target, point) => {
    if (!signedIn || row.uid !== user?.uid) return;
    const track = point.track === "extra" || point.extraOps?.length ? "EXTRA" : "normal";
    const ownPoint = toList(allPersonalScores[target.id]).find(p =>
      p.cost === point.cost && p.cmds === point.cmds &&
      ((p.track === "extra" || p.extraOps?.length) === (track === "EXTRA"))
    );
    if (!ownPoint?.solution) return;
    const content = [
      `# CK solution`,
      `# Player: ${row.nickname}`,
      `# Level: ${target.id} (${target.name})`,
      `# Track: ${track}`,
      `# Cost: ${point.cost}`,
      `# Cmds: ${point.cmds}`,
      "",
      ownPoint.solution,
    ].join("\n");
    downloadFile(`${safeFilename(row.nickname)}_${target.id}_${track}_C${point.cost}_N${point.cmds}.ck`, content);
  };

  return (
    <div className="ck-layout ck-layout-adaptive">
      <style>{`
        .ck-layout-adaptive {
          /* 在桌面端有限度地扩展到左侧空白区域，避免无限负偏移。 */
          position: relative;
          left: clamp(-300px, calc(100% - 100vw + 16px), 16px);
          width: calc(100vw - 32px);
          max-width: none; margin: 0; padding: 12px 16px;
          display: grid;
          grid-template-columns: minmax(260px, 320px) minmax(240px, 360px) minmax(320px, 420px);
		  justify-content: center;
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
          .ck-layout-adaptive { grid-template-columns: minmax(240px, 290px) minmax(0, 1fr); }
          .ck-layout-adaptive .ck-rightbar { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); align-items: start; }
        }
        @media (max-width: 850px) {
          .ck-layout-adaptive { position: static; left: auto; width: 100%; padding: 8px; grid-template-columns: minmax(0, 1fr); gap: 12px; }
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
              <p>你的目标是写出一段程序，让唱片机对给定输入完成指定的数学计算。每道关卡都有一组内置测试，全部通过后才会记录成绩。</p>
              <p><b>章节规则：</b> 每章会逐步开放新的操作。章节专属的 EXTRA 操作会进入独立 Pareto 赛道并计算虚分；虚分不计入排行榜总分。</p>
              <p><b>槽位编号：</b> 输入占用槽位 0～k-1，后续槽位从 k 开始，初始均为 0。<br/><b>计分规则：</b> 普通分按距离最近的 Pareto 点衰减，参数为 8；EXTRA 使用 proposal 规则，虚分不并入实分。</p>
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
              {!chapterUnlocked(ch) && <p className="text-muted">第一章至少 4 关取得大于 0 分后解锁</p>}
              {LEVELS.filter(l => l.chapterId === ch.id).map(l => (
                <button
                  key={l.id}
                  className={`btn ${l.id === levelId ? "btn-primary" : "btn-secondary"}`}
                  title={!chapterUnlocked(ch) ? "章节尚未解锁" : !levelUnlocked(l) ? `需先通过：${(l.requires || []).map(id => LEVELS.find(x => x.id === id)?.name || id).join("、")}` : ""}
                  disabled={!chapterUnlocked(ch) || !levelUnlocked(l)}
                  onClick={() => setLevelId(l.id)}
                  style={{ width: "100%", marginBottom: "8px", textAlign: "left" }}
                >
                  {l.name} <span style={{ float: "right", opacity: 0.75 }}>{levelPassed(l.id) ? "✓" : l.difficulty}</span>
                </button>
              ))}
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
          <p className="text-secondary">{level.desc} · 满分 {level.difficulty || 100} · {unlocked ? "已解锁" : "未解锁"}</p>
        </div>
        {unlocked && (
          <div className="ck-ops-panel card">
            <h4 className="text-secondary" style={{ marginTop: 0 }}>本章可用操作</h4>
            <ul style={{ margin: 0, paddingLeft: "20px", lineHeight: 1.7 }}>
              <li><code>- x y z</code>：将槽位 x 设为槽位 y 减去槽位 z。</li>
              <li><code>/ x y z</code>：将槽位 x 设为槽位 y 除以槽位 z。</li>
              {chapter?.id === "ch2" && <li><code>cmp x y z</code>：比较槽位 y 与 z，将槽位 x 设为 槽位 y 大于或等于 z（是 1 否 0）。</li>}
              {chapter?.id === "ch1" && ch2Unlocked && <li><code>cmp x y z</code>：比较槽位 y 与 z，将槽位 x 设为 槽位 y 大于或等于 z（是 1 否 0）。<b>本章中属于 EXTRA。</b></li>}
            </ul>
          </div>
        )}
        {!unlocked && <div className="ck-ops-panel card text-muted">该关卡尚未解锁。完成前置关卡并取得大于 0 分即可解锁。</div>}

        <div className="ck-editor-container card">
          <textarea
            className="ck-editor"
            spellCheck="false"
            value={code}
            onChange={e => setCode(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="在此编写指令... 如：&#10;- 2 0 1"
          />
          <div className="text-muted" style={{ fontSize: "12px", marginTop: "6px", lineHeight: 1.5, whiteSpace: "normal", overflowWrap: "anywhere" }}>
            {extraOps.length ? `EXTRA：${extraOps.join("、")}（按 proposal 规则计算虚分）` : "未使用 EXTRA 指令"}
            {specialFullMark ? " · 破格满分条件已满足（仅 Pareto）" : ""}
          </div>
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
                  <td>{s.cost}</td><td>{s.cmds}</td><td>{score(level, s.cost, s.cmds, globalNormalFront)}</td><td>{s.nick || "-"}</td>
                </tr>
              ))}
              {safeNormal.length === 0 && <tr><td colSpan="4" className="text-muted" style={{ textAlign: "center" }}>暂无普通解</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="ck-scores-panel card">
          <h4 className="text-secondary">EXTRA Pareto（本地 + 云端并集）</h4>
          <table className="ck-table">
            <thead><tr><th>Cost</th><th>Cmds</th><th>实分</th><th>虚分</th><th>EXTRA</th><th>昵称</th></tr></thead>
            <tbody>
              {safeExtra.map((s, i) => (
                <tr key={i}>
                  <td>{s.cost}</td><td>{s.cmds}</td><td>{score(level, s.cost, s.cmds, globalNormalFront)}</td>
                  <td>{extraScore(level, s, mergedNormal, globalNormalFront)}</td><td>{s.extraOps.join("+")}</td><td>{s.nick || "-"}</td>
                </tr>
              ))}
              {safeExtra.length === 0 && <tr><td colSpan="6" className="text-muted" style={{ textAlign: "center" }}>暂无 EXTRA 解</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="ck-scores-panel card">
          <h4 className="text-secondary">我的普通 Pareto（本地 + 个人云端）</h4>
          <p className="text-muted" style={{ fontSize: "12px" }}>{signedIn ? `已登录：${user.displayName || user.email || "账号用户"}` : "未登录：成绩仅保存在本地"}</p>
          <table className="ck-table">
            <thead><tr><th>Cost</th><th>Cmds</th><th>实分</th></tr></thead>
            <tbody>
              {safeParetoScores.map((s, i) => (
                <tr key={i}><td>{s.cost}</td><td>{s.cmds}</td><td>{score(level, s.cost, s.cmds, globalNormalFront)}</td></tr>
              ))}
              {safeParetoScores.length === 0 && <tr><td colSpan="3" className="text-muted" style={{ textAlign: "center" }}>暂无记录</td></tr>}
            </tbody>
          </table>
          {bestMine && (
            <p className="text-muted" style={{ fontSize: "12px", marginTop: "6px" }}>
              我的最佳 {score(level, bestMine.cost, bestMine.cmds, globalNormalFront)} 分，与云端普通最佳差 {
                Math.max(0, (bestCloud ? (Number(bestCloud.realScore) > 0 ? Number(bestCloud.realScore) : score(level, bestCloud.cost, bestCloud.cmds, globalNormalFront)) : 0) - score(level, bestMine.cost, bestMine.cmds, globalNormalFront))
              } 分。
            </p>
          )}
        </div>

        <div className="ck-scores-panel card">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
            <h4 className="text-secondary" style={{ margin: 0 }}>用户排行榜</h4>
            <div style={{ display: "flex", gap: "6px" }}>
              <button className={`btn ${rankingMode === "score" ? "btn-primary" : "btn-secondary"}`} onClick={() => setRankingMode("score")}>总分榜</button>
              <button className={`btn ${rankingMode === "passed" ? "btn-primary" : "btn-secondary"}`} onClick={() => setRankingMode("passed")}>通关榜</button>
            </div>
          </div>
          <p className="text-muted" style={{ fontSize: "11px", margin: "8px 0" }}>点击用户行展开各关 Pareto 成绩。所有用户均可查看 Cost / Cmds；源码仅本人可下载。</p>
          {signedIn && (!allPersonalReady || !personalSyncReady || !allParetoReady || !profileReady) && (
            <p className="text-muted" style={{ fontSize: "12px" }}>正在同步个人成绩并计算排名…</p>
          )}
          {personalSyncWarning && <p className="text-warning" style={{ fontSize: "12px" }}>{personalSyncWarning}</p>}
          {leaderboardSyncError && <p className="text-warning" style={{ fontSize: "12px" }}>{leaderboardSyncError}</p>}
          {leaderboardReadError && <p className="text-danger" style={{ fontSize: "12px" }}>排行榜读取失败：{leaderboardReadError}</p>}
          {!leaderboardReady ? (
            <p className="text-muted" style={{ textAlign: "center" }}>排行榜加载中…</p>
          ) : (
            <table className="ck-table">
              <thead>
                <tr>
                  <th>排名</th><th>昵称</th><th>通关</th><th>总分</th><th>详情</th>
                </tr>
              </thead>
              <tbody>
                {activeRanking.map(row => {
                  const opened = expandedUid === row.uid;
                  const detailState = leaderboardDetails[row.uid];
                  const userLevels = detailState?.data || {};
                  return (
                    <React.Fragment key={row.uid}>
                      <tr
                        onClick={() => toggleLeaderboardDetails(row.uid)}
                        style={{ cursor: "pointer", ...(row.uid === user?.uid ? { fontWeight: 700, background: "rgba(100, 160, 255, 0.10)" } : {}) }}
                        title="点击展开各关解法"
                      >
                        <td>{row.rank}</td>
                        <td>{row.nickname}{row.uid === user?.uid ? "（我）" : ""}</td>
                        <td>{row.passed}</td>
                        <td>{row.totalScore.toFixed(2)}{row.extraCount > 0 ? " + ε" : ""}</td>
                        <td><button className="btn btn-secondary" onClick={e => { e.stopPropagation(); toggleLeaderboardDetails(row.uid); }}>{opened ? "收起" : "展开"}</button></td>
                      </tr>
                      {opened && (
                        <tr>
                          <td colSpan="5" style={{ background: "rgba(127, 127, 127, 0.06)", padding: "10px" }}>
                            {detailState?.loading ? (
                              <p className="text-muted">正在从云端读取该用户的 Pareto 解法…</p>
                            ) : detailState?.error ? (
                              <p className="text-danger">读取解法失败：{detailState.error} <button className="btn btn-secondary" onClick={e => { e.stopPropagation(); loadLeaderboardDetails(row.uid); }}>重试</button></p>
                            ) : !detailState ? (
                              <p className="text-muted">等待加载…</p>
                            ) : !allParetoReady ? (
                              <p className="text-muted">正在读取全站 Pareto 基准，完成后显示各解法实分…</p>
                            ) : (
                              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                                  <b>{row.nickname} · 各关 Pareto</b>
                                  {row.uid === user?.uid && signedIn && <button className="btn btn-primary" onClick={() => downloadUserPareto(row)}>下载全部（JSON）</button>}
                                </div>
                                {Object.keys(userLevels).length === 0 && (
                                  <p className="text-muted" style={{ fontSize: "12px" }}>该用户尚未发布云端解法详情。需要用户本人登录新版页面后，系统才会自动整理并发布其 Pareto 解法。</p>
                                )}
                                {LEVELS.map(target => {
                                  const section = userLevels[target.id] || {};
                                  const normal = Array.isArray(section.normal) ? section.normal : [];
                                  const extra = Array.isArray(section.extra) ? section.extra : [];
                                  const normalFront = pareto(mergePoints(allPareto[target.id]?.normal, normal));
                                  const points = [
                                    ...normal.map(point => ({ ...point, track: "normal" })),
                                    ...extra.map(point => ({ ...point, track: "extra" })),
                                  ].sort((a, b) => a.cost - b.cost || a.cmds - b.cmds);
                                  const bestLevelScore = points.reduce((bestValue, point) => Math.max(bestValue, score(target, point, normalFront)), 0);
                                  return (
                                    <div key={target.id} style={{ borderTop: "1px solid var(--border-color, rgba(127,127,127,.25))", paddingTop: "8px" }}>
                                      <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", marginBottom: "6px" }}>
                                        <b>{target.name}</b>
                                        <span className="text-muted" style={{ fontSize: "12px" }}>
                                          {points.length ? `最佳实分 ${bestLevelScore.toFixed(2)} · 普通 ${normal.length} 点 · EXTRA ${extra.length} 点` : "暂无云端 Pareto 解"}
                                        </span>
                                      </div>
                                      {points.length > 0 && (
                                        <table className="ck-table">
                                          <thead><tr><th>赛道</th><th>Cost</th><th>Cmds</th><th>实分</th><th>源码</th></tr></thead>
                                          <tbody>
                                            {points.map((point, i) => (
                                              <tr key={`${point.track}_${point.cost}_${point.cmds}_${i}`}>
                                                <td>{point.track === "extra" ? "EXTRA" : "普通"}</td>
                                                <td>{point.cost}</td>
                                                <td>{point.cmds}</td>
                                                <td>{score(target, point, normalFront).toFixed(2)}</td>
                                                <td>
                                                  {row.uid === user?.uid && signedIn ? (
                                                    <button className="btn btn-secondary" onClick={() => downloadPointSolution(row, target, point)}>
                                                      下载 .ck
                                                    </button>
                                                  ) : <span className="text-muted">不可下载他人解法</span>}
                                                </td>
                                              </tr>
                                            ))}
                                          </tbody>
                                        </table>
                                      )}
                                    </div>
                                  );
                                })}
                                {detailState.updatedAt > 0 && <p className="text-muted" style={{ fontSize: "10px", margin: 0 }}>详情更新时间：{new Date(detailState.updatedAt).toLocaleString()}</p>}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
                {activeRanking.length === 0 && <tr><td colSpan="5" className="text-muted" style={{ textAlign: "center" }}>暂无通关记录</td></tr>}
              </tbody>
            </table>
          )}
          <p className="text-muted" style={{ fontSize: "11px", marginBottom: 0 }}>当前显示全部有通关记录的用户。总分只累加有效实分；EXTRA 不加分，只在实分相同时作为次级排序条件。</p>
        </div>

      </aside>
    </div>
  );
}

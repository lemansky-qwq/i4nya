// src/pages/ck/store.js
import { ref, onValue, runTransaction, get, set } from "firebase/database";
import { db } from "../../lib/firebase";

export const DECAY = 8;
export const MAX_SOLUTION_LENGTH = 20000;
const PARETO = levelId => `levels/${levelId}/pareto`;
const PERSONAL = (uid, levelId) => `users/${uid}/ck/levels/${levelId}`;

const cleanOps = ops => [...new Set((Array.isArray(ops) ? ops : []).filter(x => typeof x === "string" && x))];

export function toList(value) {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((item, i) => toList({ [String(i)]: item }));

  // 新个人存储为 { normal: {...}, extra: {...} }；递归读取以兼容旧数据。
  if (Object.prototype.hasOwnProperty.call(value, "normal") || Object.prototype.hasOwnProperty.call(value, "extra")) {
    return [...toList(value.normal), ...toList(value.extra)];
  }

  return Object.entries(value).map(([key, v]) => {
    const x = v && typeof v === "object" ? v : {};
    return {
      cost: Number(x.cost ?? key), cmds: Number(x.cmds),
      nick: typeof x.nick === "string" ? x.nick : "",
      uid: typeof x.uid === "string" ? x.uid : "",
      at: Number(x.at) || 0,
      solution: typeof x.solution === "string" ? x.solution : "",
      extraOps: cleanOps(x.extraOps),
      realScore: Number.isFinite(Number(x.realScore)) ? Number(x.realScore) : 0,
      virtualScore: Number.isFinite(Number(x.virtualScore)) ? Number(x.virtualScore) : 0,
      specialFullMark: !!x.specialFullMark,
      track: x.track === "extra" || cleanOps(x.extraOps).length ? "extra" : "normal",
    };
  }).filter(x => Number.isInteger(x.cost) && x.cost >= 0 && Number.isInteger(x.cmds) && x.cmds >= 1);
}

export function pareto(list = []) {
  const sorted = [...list].sort((a, b) => a.cost - b.cost || a.cmds - b.cmds || (b.at || 0) - (a.at || 0));
  const out = [];
  for (const p of sorted) {
    const old = out.find(x => x.cost === p.cost && x.cmds === p.cmds);
    if (old) {
      if ((p.at || 0) > (old.at || 0)) out[out.indexOf(old)] = p;
      continue;
    }
    if (!out.some(x => x.cost <= p.cost && x.cmds <= p.cmds)) out.push(p);
  }
  return out;
}

export function getTracks(value) {
  if (!value || typeof value !== "object") return { normal: [], extra: [] };
  const legacy = {};
  for (const [k, v] of Object.entries(value)) if (k !== "normal" && k !== "extra" && /^\d+$/.test(k)) legacy[k] = v;
  return {
    normal: pareto([...toList(legacy), ...toList(value.normal)]),
    extra: pareto(toList(value.extra)),
  };
}

export function mergePoints(...lists) {
  const all = lists.flatMap(x => Array.isArray(x) ? x : []);
  const map = new Map();
  for (const p of all) {
    if (!p || !Number.isInteger(Number(p.cost)) || !Number.isInteger(Number(p.cmds))) continue;
    const key = `${p.cost},${p.cmds},${cleanOps(p.extraOps).sort().join("+")}`;
    const old = map.get(key);
    if (!old || (p.at || p.date || 0) >= (old.at || old.date || 0)) map.set(key, { ...p, cost: Number(p.cost), cmds: Number(p.cmds) });
  }
  return [...map.values()].sort((a, b) => a.cost - b.cost || a.cmds - b.cmds);
}

const distance = (a, b) =>
  a.cost <= b.cost && a.cmds <= b.cmds
    ? (a.cost - b.cost) + (a.cmds - b.cmds)
    : -Infinity;
const baseScore = M => Math.max(0, Math.min(M - 100, 100));

// 普通分：到普通 Pareto 前沿的最近曼哈顿距离，衰减参数固定为 8。
export function score(level, costOrPoint, cmdsOrFront, maybeFront) {
  const point = typeof costOrPoint === "object"
    ? costOrPoint
    : { cost: Number(costOrPoint), cmds: Number(cmdsOrFront) };

  const front = (typeof costOrPoint === "object" ? cmdsOrFront : maybeFront) || [];
  const M = Math.max(0, Number(level?.difficulty) || 100);
  const B = baseScore(M);

  let d = 0;
  for (const p of front) {
    if (p.cost <= point.cost && p.cmds <= point.cmds) {
      d = Math.max(d, point.cost - p.cost + point.cmds - p.cmds);
    }
  }

  return Math.round(B + (M - B) * DECAY / (DECAY + d));
}

// EXTRA proposal：被普通前沿支配时按普通衰减计虚分，但不进入 EXTRA 前沿；
// 能严格支配普通点时进入独立 EXTRA 前沿，并按突破幅度奖励。
export function extraScore(level, point, normalFront = []) {
  const M = Math.max(0, Number(level?.difficulty) || 100);
  if (!point || !normalFront.length) return M + 100;
  const dominatedByNormal = normalFront.some(p => p.cost <= point.cost && p.cmds <= point.cmds);
  if (dominatedByNormal) return score(level, point, normalFront);
  const breakthroughs = normalFront.filter(p => point.cost <= p.cost && point.cmds <= p.cmds && (point.cost < p.cost || point.cmds < p.cmds));
  if (!breakthroughs.length) return M;
  let best = M;
  for (const p of breakthroughs) {
    const delta = (p.cost - point.cost) + (p.cmds - point.cmds);
    const denom = Math.max(1, p.cost + p.cmds);
    best = Math.max(best, M + 100 * delta / denom);
  }
  return Math.round(best);
}

export function best(list, level, front = list) {
  if (!Array.isArray(list) || !list.length) return null;
  return [...list].sort((a, b) => score(level, b, front) - score(level, a, front) || a.cost - b.cost || a.cmds - b.cmds)[0];
}

function trackObject(list) {
  const obj = {};
  for (const p of pareto(list)) obj[String(p.cost)] = {
    cost: p.cost, cmds: p.cmds, at: p.at || Date.now(), nick: p.nick || "", uid: p.uid || "",
    solution: p.solution || "", extraOps: cleanOps(p.extraOps), track: cleanOps(p.extraOps).length ? "extra" : "normal", realScore: Number(p.realScore) || 0,
    virtualScore: Number(p.virtualScore) || 0, specialFullMark: !!p.specialFullMark,
  };
  return obj;
}

export function watchPareto(levelId, cb, onError) {
  return onValue(ref(db, PARETO(levelId)), snap => cb(getTracks(snap.val())), onError || (e => console.error("读取 Pareto 失败", e)));
}

export async function submitPareto(levelId, cost, cmds, meta = {}) {
  const c = Number(cost), n = Number(cmds), solution = String(meta.solution || "");
  if (!Number.isInteger(c) || c < 0 || !Number.isInteger(n) || n < 1) return { error: "Cost/Cmds 数值无效" };
  if (!solution.trim()) return { error: "缺少解法" };
  if (solution.length > MAX_SOLUTION_LENGTH) return { error: `解法过长（最多 ${MAX_SOLUTION_LENGTH} 个字符）` };
  const candidate = { cost: c, cmds: n, at: Date.now(), nick: String(meta.nick || "").slice(0, 24), uid: meta.uid || "", solution, extraOps: cleanOps(meta.extraOps), realScore: Number(meta.realScore) || 0, virtualScore: Number(meta.virtualScore) || 0, specialFullMark: !!meta.specialFullMark };
  const track = candidate.extraOps.length ? "extra" : "normal";
  let reason = "dominated";
  try {
    const result = await runTransaction(ref(db, PARETO(levelId)), cur => {
      const tracks = getTracks(cur);
      const rows = tracks[track];
      if (track === "extra" && tracks.normal.some(p => p.cost <= c && p.cmds <= n)) {
        reason = "normal-dominated";
        return;
      }
      const same = rows.find(p => p.cost === c && p.cmds === n);
      if (same && (same.at || 0) >= candidate.at) { reason = "duplicate"; return; }
      if (rows.some(p => p.cost <= c && p.cmds <= n && (p.cost < c || p.cmds < n))) { reason = "dominated"; return; }
      reason = "";
      const next = [...rows.filter(p => !(c <= p.cost && n <= p.cmds)), candidate];
      return { normal: track === "normal" ? trackObject(next) : trackObject(tracks.normal), extra: track === "extra" ? trackObject(next) : trackObject(tracks.extra) };
    });
    const tracks = getTracks(result.snapshot.val());
    return { ok: result.committed, duplicate: reason === "duplicate", dominated: reason === "dominated", normalDominated: reason === "normal-dominated", track, list: tracks[track], ...tracks };
  } catch (e) { return { error: e?.message || String(e) }; }
}

// 个人成绩与公共 Pareto 分开存储。个人节点只保留 normal / extra 两条 Pareto 前沿。
function personalTracks(value) {
  const all = toList(value);
  const normal = pareto(all.filter(p => p.track !== "extra" && !p.extraOps?.length));
  const extra = pareto(all.filter(p => p.track === "extra" || p.extraOps?.length))
    .filter(e => !normal.some(n => n.cost <= e.cost && n.cmds <= e.cmds));
  return { normal, extra };
}

function personalTrackObject(list, track) {
  const obj = {};
  for (const p of pareto(list)) obj[String(p.cost)] = {
    cost: p.cost,
    cmds: p.cmds,
    at: Number(p.at || p.date) || Date.now(),
    nick: p.nick || "",
    uid: p.uid || "",
    solution: p.solution || "",
    extraOps: track === "extra" ? cleanOps(p.extraOps) : [],
    track,
    specialFullMark: !!p.specialFullMark,
  };
  return obj;
}

function serializePersonalTracks(tracks) {
  const normal = pareto(tracks.normal || []);
  const extra = pareto(tracks.extra || [])
    .filter(e => !normal.some(n => n.cost <= e.cost && n.cmds <= e.cmds));
  return {
    normal: personalTrackObject(normal, "normal"),
    extra: personalTrackObject(extra, "extra"),
  };
}

export function watchPersonalScores(uid, levelId, cb, onError) {
  if (!uid) { cb([]); return () => {}; }
  return onValue(ref(db, PERSONAL(uid, levelId)), snap => {
    const tracks = personalTracks(snap.val());
    cb([...tracks.normal, ...tracks.extra]);
  }, onError || (e => console.error("读取个人成绩失败", e)));
}

export async function submitPersonalScore(uid, levelId, point) {
  if (!uid) return { error: "需要登录后才能同步个人成绩" };
  const c = Number(point.cost), n = Number(point.cmds);
  if (!Number.isInteger(c) || c < 0 || !Number.isInteger(n) || n < 1) return { error: "成绩数据无效" };
  if (typeof point.solution === "string" && point.solution.length > MAX_SOLUTION_LENGTH) {
    return { error: `解法过长（最多 ${MAX_SOLUTION_LENGTH} 个字符）` };
  }

  const track = cleanOps(point.extraOps).length ? "extra" : "normal";
  const payload = {
    ...point,
    cost: c,
    cmds: n,
    track,
    extraOps: track === "extra" ? cleanOps(point.extraOps) : [],
    at: Number(point.at || point.date) || Date.now(),
    uid,
  };

  try {
    const result = await runTransaction(ref(db, PERSONAL(uid, levelId)), current => {
      const old = personalTracks(current);
      let normal = old.normal;
      let extra = old.extra;

      if (track === "normal") {
        normal = pareto([...normal, payload]);
        // 普通解一旦支配某个 EXTRA 解，该 EXTRA 解不再属于个人有效前沿。
        extra = extra.filter(e => !normal.some(p => p.cost <= e.cost && p.cmds <= e.cmds));
      } else {
        // 与公共 Pareto 规则一致：个人普通解已支配的 EXTRA 解不入前沿。
        if (normal.some(p => p.cost <= c && p.cmds <= n)) return;
        extra = pareto([...extra, payload]);
      }

      return serializePersonalTracks({ normal, extra });
    });

    const tracks = personalTracks(result.snapshot.val());
    return { ok: true, changed: result.committed, ...tracks };
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

// 登录时执行一次旧数据压缩迁移：把旧版逐条记录压成 normal / extra Pareto。
export async function compactPersonalScores(uid, levelId) {
  if (!uid) return { error: "需要登录后才能整理个人成绩" };
  try {
    const result = await runTransaction(ref(db, PERSONAL(uid, levelId)), current => {
      if (!current) return;
      const compacted = serializePersonalTracks(personalTracks(current));
      if (JSON.stringify(current) === JSON.stringify(compacted)) return;
      return compacted;
    });
    return { ok: true, changed: result.committed, ...personalTracks(result.snapshot.val()) };
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

// 读取当前用户全部关卡的云端成绩，用于跨设备解锁与总分汇总。
export function watchAllPersonalScores(uid, cb, onError) {
  if (!uid) { cb({}); return () => {}; }
  return onValue(
    ref(db, `users/${uid}/ck/levels`),
    snap => cb(snap.val() || {}),
    onError || (e => console.error("读取全部个人成绩失败", e))
  );
}

// 公共排行榜：任何人可读，登录用户只能写自己的 UID 节点。
// 注意：没有 Cloud Functions 时，客户端上报的数据无法防止用户伪造。
export function watchLeaderboard(cb, onError) {
  return onValue(
    ref(db, "ckLeaderboard"),
    snap => {
      const rows = snap.val() || {};
      cb(Object.entries(rows).map(([uid, row]) => ({ ...(row || {}), uid })));
    },
    onError || (e => console.error("读取排行榜失败", e))
  );
}

export async function submitLeaderboard(uid, data) {
  if (!uid) return { error: "需要登录后才能提交排行榜成绩" };

  const passed = Math.max(0, Math.floor(Number(data?.passed) || 0));
  const nickname = String(data?.nickname || "玩家").trim().slice(0, 24) || "玩家";
  const totalScore = passed ? Math.max(0, Number(data?.totalScore) || 0) : 0;
  const extraCount = passed ? Math.min(passed, Math.max(0, Math.floor(Number(data?.extraCount) || 0))) : 0;
  const now = Date.now();
  const payload = {
    nickname,
    passed,
    totalScore: Math.round(totalScore * 10000) / 10000,
    extraCount,
    updatedAt: now,
  };

  try {
    const result = await runTransaction(ref(db, `ckLeaderboard/${uid}`), old => {
      // 保留 passed=0 的时间戳作为 tombstone，防止较早的异步计算复活旧排名。
      if (old && Number(old.updatedAt) > now) return;
      return { ...payload, updatedAt: Math.max(now, (Number(old?.updatedAt) || 0) + (old ? 1 : 0)) };
    });
    return result.committed
      ? { ok: true, ...result.snapshot.val() }
      : { ok: false, stale: true };
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

// 公共排行榜详情与排行榜摘要分开存储，展开用户时才按 UID 下载详情。
// 注意：该节点公开可读，因此其中的 Pareto 解法源码也对所有访客公开。
const LEADERBOARD_DETAILS = uid => `ckLeaderboardPublicDetails/${uid}`;

export async function submitLeaderboardDetails(uid, personalByLevel = {}) {
  if (!uid) return { error: "需要登录后才能发布排行榜详情" };
  const levels = {};
  for (const levelId of Object.keys(personalByLevel || {})) {
    const tracks = personalTracks(personalByLevel[levelId]);
    levels[levelId] = {
      normal: tracks.normal.map(p => ({
        cost: p.cost, cmds: p.cmds, at: p.at || 0,
        extraOps: [], track: "normal",
      })),
      extra: tracks.extra.map(p => ({
        cost: p.cost, cmds: p.cmds, at: p.at || 0,
        extraOps: cleanOps(p.extraOps), track: "extra",
      })),
    };
  }

  try {
    await set(ref(db, LEADERBOARD_DETAILS(uid)), {
      updatedAt: Date.now(),
      levels,
    });
    return { ok: true };
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

export async function fetchLeaderboardDetails(uid) {
  if (!uid) return { error: "缺少用户 UID" };
  try {
    const snap = await get(ref(db, LEADERBOARD_DETAILS(uid)));
    return { ok: true, ...(snap.val() || { levels: {} }) };
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

// 分别订阅每关 Pareto，避免读取整个 levels 根节点及其无关数据。
export function watchAllPareto(levelIds, cb, onError) {
  const ids = [...new Set(Array.isArray(levelIds) ? levelIds.filter(Boolean) : [])];
  if (!ids.length) {
    cb({});
    return () => {};
  }

  const values = {};
  const ready = new Set();
  const unsubscribers = ids.map(levelId => onValue(
    ref(db, PARETO(levelId)),
    snap => {
      values[levelId] = getTracks(snap.val());
      ready.add(levelId);
      if (ready.size === ids.length) cb({ ...values });
    },
    onError || (e => console.error(`读取 ${levelId} Pareto 失败`, e))
  ));

  return () => unsubscribers.forEach(unsubscribe => unsubscribe());
}

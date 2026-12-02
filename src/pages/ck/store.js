import { ref, onValue, runTransaction } from "firebase/database";
import { db } from "../../lib/firebase";

export const DECAY = 8;
export const MAX_SOLUTION_LENGTH = 20000;
const PARETO = levelId => `levels/${levelId}/pareto`;

const cleanOps = ops => [...new Set((Array.isArray(ops) ? ops : []).filter(x => typeof x === "string" && x))];

export function toList(value) {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).map(([key, v]) => {
    const x = v && typeof v === "object" ? v : {};
    return {
      cost: Number(x.cost ?? key),
      cmds: Number(x.cmds),
      nick: typeof x.nick === "string" ? x.nick : "",
      at: Number(x.at) || 0,
      solution: typeof x.solution === "string" ? x.solution : "",
      extraOps: cleanOps(x.extraOps),
      realScore: Number.isFinite(Number(x.realScore)) ? Number(x.realScore) : 0,
      virtualScore: Number.isFinite(Number(x.virtualScore)) ? Number(x.virtualScore) : 0,
      specialFullMark: !!x.specialFullMark,
      track: x.track === "extra" ? "extra" : "normal",
    };
  }).filter(x =>
    Number.isInteger(x.cost) && x.cost >= 0 &&
    Number.isInteger(x.cmds) && x.cmds >= 1
  );
}

export function pareto(list = []) {
  const sorted = [...list].sort((a, b) =>
    a.cost - b.cost || a.cmds - b.cmds || (b.at || 0) - (a.at || 0)
  );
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
  for (const [k, v] of Object.entries(value)) {
    if (k !== "normal" && k !== "extra" && /^\d+$/.test(k)) legacy[k] = v;
  }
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
    if (!old || (p.at || p.date || 0) >= (old.at || old.date || 0)) {
      map.set(key, { ...p, cost: Number(p.cost), cmds: Number(p.cmds) });
    }
  }
  return [...map.values()].sort((a, b) => a.cost - b.cost || a.cmds - b.cmds);
}

const distance = (a, b) => Math.abs(a.cost - b.cost) + Math.abs(a.cmds - b.cmds);
const baseScore = M => Math.max(0, Math.min(M - 100, 100));

// 普通分：到普通 Pareto 前沿的最近曼哈顿距离，衰减参数固定为 8。
export function score(level, costOrPoint, cmdsOrFront, maybeFront) {
  const point = typeof costOrPoint === "object"
    ? costOrPoint
    : { cost: Number(costOrPoint), cmds: Number(cmdsOrFront) };
  const front = (typeof costOrPoint === "object" ? cmdsOrFront : maybeFront) || [point];
  const M = Math.max(0, Number(level?.difficulty) || 100);
  const d = front.length ? Math.min(...front.map(p => distance(point, p))) : 0;
  const B = baseScore(M);
  return Math.round(B + (M - B) * DECAY / (DECAY + d));
}

// EXTRA proposal：被普通前沿支配时按普通衰减计虚分，但不进入 EXTRA 前沿；
// 能严格支配普通点时进入独立 EXTRA 前沿，并按突破幅度奖励。
export function extraScore(level, point, normalFront = []) {
  const M = Math.max(0, Number(level?.difficulty) || 100);
  if (!point || !normalFront.length) return M + 100;
  const dominatedByNormal = normalFront.some(p =>
    p.cost <= point.cost && p.cmds <= point.cmds
  );
  if (dominatedByNormal) return score(level, point, normalFront);
  const breakthroughs = normalFront.filter(p =>
    point.cost <= p.cost && point.cmds <= p.cmds &&
    (point.cost < p.cost || point.cmds < p.cmds)
  );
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
  return [...list].sort((a, b) =>
    score(level, b, front) - score(level, a, front) ||
    a.cost - b.cost || a.cmds - b.cmds
  )[0];
}

function trackObject(list) {
  const obj = {};
  for (const p of pareto(list)) {
    obj[String(p.cost)] = {
      cost: p.cost,
      cmds: p.cmds,
      at: p.at || Date.now(),
      nick: p.nick || "",
      solution: p.solution || "",
      extraOps: cleanOps(p.extraOps),
      realScore: Number(p.realScore) || 0,
      virtualScore: Number(p.virtualScore) || 0,
      specialFullMark: !!p.specialFullMark,
    };
  }
  return obj;
}

export function watchPareto(levelId, cb, onError) {
  return onValue(
    ref(db, PARETO(levelId)),
    snap => cb(getTracks(snap.val())),
    onError || (e => console.error("读取 Pareto 失败", e))
  );
}

export async function submitPareto(levelId, cost, cmds, meta = {}) {
  const c = Number(cost), n = Number(cmds), solution = String(meta.solution || "");
  if (!Number.isInteger(c) || c < 0 || !Number.isInteger(n) || n < 1) {
    return { error: "Cost/Cmds 数值无效" };
  }
  if (!solution.trim()) return { error: "缺少解法" };
  if (solution.length > MAX_SOLUTION_LENGTH) {
    return { error: `解法过长（最多 ${MAX_SOLUTION_LENGTH} 个字符）` };
  }

  const candidate = {
    cost: c,
    cmds: n,
    at: Date.now(),
    nick: String(meta.nick || "").slice(0, 24),
    solution,
    extraOps: cleanOps(meta.extraOps),
    realScore: Number(meta.realScore) || 0,
    virtualScore: Number(meta.virtualScore) || 0,
    specialFullMark: !!meta.specialFullMark,
  };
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
      if (same) {
        reason = "duplicate";
        return;
      }
      if (rows.some(p =>
        p.cost <= c && p.cmds <= n &&
        (p.cost < c || p.cmds < n)
      )) {
        reason = "dominated";
        return;
      }

      reason = "";
      const next = [...rows.filter(p => !(c <= p.cost && n <= p.cmds)), candidate];

      return {
        normal: track === "normal" ? trackObject(next) : trackObject(tracks.normal),
        extra: track === "extra" ? trackObject(next) : trackObject(tracks.extra),
      };
    });

    const tracks = getTracks(result.snapshot.val());
    return {
      ok: result.committed,
      duplicate: reason === "duplicate",
      dominated: reason === "dominated",
      normalDominated: reason === "normal-dominated",
      track,
      list: tracks[track],
      ...tracks,
    };
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

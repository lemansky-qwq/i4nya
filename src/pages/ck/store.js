// src/pages/ck/store.js
// 云端 Pareto：普通解与 EXTRA 解分开保存。
// 数据库存储原始公式分；展示和总分计算时，再按当前普通 Pareto 动态归一化。

import { ref, onValue, runTransaction } from "firebase/database";
import { db } from "../../lib/firebase";

// ---- 计分参数 ----
export const W_CMD = 0.7;
export const W_COST = 0.3;
export const CMD_MAX = 8;
export const MAX_SOLUTION_LENGTH = 20000;

const PARETO = levelId => `levels/${levelId}/pareto`;

// Cost 满分基准
export function costBase(level) {
    const inputCount = Number(level?.tests?.[0]?.in?.length) || 0;
    const defaultSlots = Number(level?.defaultSlots) || 8;
    return Math.max(1, defaultSlots - inputCount);
}

// 原始公式分，范围由 level.difficulty 决定
export function score(level, cost, cmds) {
    const c0 = Number(cost);
    const n0 = Number(cmds);
    const c = Number.isFinite(c0) ? Math.max(0, c0) : 0;
    const n = Number.isFinite(n0) ? Math.max(1, n0) : 1;
    const base = costBase(level);
    const sc = base / (base + c);
    const sm = CMD_MAX / (CMD_MAX + n - 1);
    const d0 = Number(level?.difficulty);
    const difficulty = Number.isFinite(d0) && d0 > 0 ? d0 : 100;
    return Math.round(difficulty * (W_COST * sc + W_CMD * sm));
}

// EXTRA 的完整原始虚分：使用任意 EXTRA 指令，就取该解的完整公式分。
// 不再按 10% 折算；归一化和实虚差值在 totalScore 中统一计算。
export function extraScore(realScore, extraOps = []) {
    const hasExtra = Array.isArray(extraOps) && extraOps.some(
        op => typeof op === "string" && op.length > 0
    );
    if (!hasExtra) return 0;
    const n = Number(realScore);
    return Math.max(0, Number.isFinite(n) ? n : 0);
}

function roundScore(n) {
    return Math.round(n * 100) / 100;
}

function pointRawScore(point, level) {
    const saved = Number(point?.realScore);
    return Number.isFinite(saved) && saved > 0
        ? saved
        : score(level, point?.cost, point?.cmds);
}

// 原始对象 -> 排序数组。旧版虚分字段不再作为依据，按原始实分重建。
export function toList(value) {
    if (!value || typeof value !== "object") return [];

    return Object.keys(value)
        .map(key => {
            const item = value[key] && typeof value[key] === "object"
                ? value[key] : {};
            const extraOps = Array.isArray(item.extraOps)
                ? item.extraOps.filter(op => typeof op === "string")
                : [];
            const specialFullMark = !!item.specialFullMark;
            const realScore = Number(item.realScore);

            return {
                _key: key,
                cost: item.cost !== undefined ? Number(item.cost) : Number(key),
                cmds: Number(item.cmds),
                nick: typeof item.nick === "string" ? item.nick : "",
                at: Number(item.at) || 0,
                solution: typeof item.solution === "string" ? item.solution : "",
                extraOps,
                realScore: Number.isFinite(realScore) ? realScore : 0,
                // 旧数据可能存的是 10% 虚分；读取时直接恢复为完整原始虚分。
                virtualScore: !specialFullMark && extraOps.length && Number.isFinite(realScore)
                    ? Math.max(0, realScore)
                    : 0,
                specialFullMark,
            };
        })
        .filter(row =>
            Number.isFinite(row.cost) &&
            Number.isFinite(row.cmds) &&
            row.cost >= 0 &&
            row.cmds >= 1
        )
        .sort((a, b) => a.cost - b.cost || a.cmds - b.cmds);
}

// 二维 Pareto 前沿
export function pareto(list) {
    if (!Array.isArray(list)) return [];
    const sorted = [...list].sort(
        (a, b) => a.cost - b.cost || a.cmds - b.cmds
    );
    const out = [];
    for (const item of sorted) {
        if (out.some(old => old.cost <= item.cost && old.cmds <= item.cmds)) {
            continue;
        }
        out.push(item);
    }
    return out;
}

// 返回某个赛道中公式分最高的“计分解”。
// 特殊破格满分只记 Pareto，不计积分。
export function best(list, level) {
    if (!Array.isArray(list)) return null;
    let top = null;
    for (const item of list) {
        if (item.specialFullMark) continue;
        if (!top) {
            top = item;
            continue;
        }
        const s = pointRawScore(item, level);
        const t = pointRawScore(top, level);
        if (
            s > t ||
            (s === t && item.cost < top.cost) ||
            (s === t && item.cost === top.cost && item.cmds < top.cmds)
        ) {
            top = item;
        }
    }
    return top;
}

// 关卡理论满分（difficulty）
export function levelMaxScore(level) {
    const d = Number(level?.difficulty);
    return Number.isFinite(d) && d > 0 ? d : 100;
}

// 动态比例：当前普通 Pareto 的最高计分解映射为关卡满分。
// 没有普通计分解时不缩放，EXTRA 保留完整原始分。
export function scoreScale(tracks, level) {
    const normalBest = best(tracks?.normal, level);
    const rawBest = normalBest ? pointRawScore(normalBest, level) : 0;
    return rawBest > 0 ? levelMaxScore(level) / rawBest : 1;
}

// 将单个点按当前普通 Pareto 的比例换算。
export function normalizedScore(point, tracks, level) {
    if (!point || point.specialFullMark) return 0;
    return roundScore(pointRawScore(point, level) * scoreScale(tracks, level));
}

// 排行榜显示用副本，不修改 Firebase 中保存的原始分。
// 普通表：实分显示归一化后的分数。
// EXTRA 表：实分保留原始公式分，虚分显示完整归一化分（例如 212.35）。
export function normalizedTracks(tracks, level) {
    const scale = scoreScale(tracks, level);
    const convert = (list, lane) => (Array.isArray(list) ? list : []).map(point => {
        const raw = pointRawScore(point, level);
        const special = !!point.specialFullMark;
        return {
            ...point,
            rawScore: raw,
            realScore: lane === "normal" && !special
                ? roundScore(raw * scale)
                : raw,
            virtualScore: lane === "extra" && !special
                ? roundScore(raw * scale)
                : 0,
        };
    });

    return {
        normal: convert(tracks?.normal, "normal"),
        extra: convert(tracks?.extra, "extra"),
    };
}

// 总分规则：
// 1. 普通 Pareto 最高计分解 -> 关卡满分 M。
// 2. EXTRA 最高计分解按同一比例换算为 E。
// 3. 最终为 M + (E - M)i；没有普通解时 M=0、比例=1，因此为 0 + E i。
// 例如原始普通 162、EXTRA 172、关卡满分 200：E=212.35，总分 200+12.35i。
export function totalScore(tracks, level) {
    const normalBest = best(tracks?.normal, level);
    const extraBest = best(tracks?.extra, level);
    const scale = scoreScale(tracks, level);

    const rawReal = normalBest ? pointRawScore(normalBest, level) : 0;
    const rawExtra = extraBest ? pointRawScore(extraBest, level) : 0;
    const real = normalBest ? levelMaxScore(level) : 0;
    const extraFull = extraBest ? roundScore(rawExtra * scale) : 0;
    const virtual = extraBest ? roundScore(extraFull - real) : 0;

    return { real, virtual, extraFull, scale, rawReal, rawExtra };
}

// 兼容旧版 levels/{id}/pareto/{cost}
function getTracks(value) {
    if (!value || typeof value !== "object") {
        return { normal: [], extra: [] };
    }
    const legacy = {};
    for (const [key, item] of Object.entries(value)) {
        if (key !== "normal" && key !== "extra" && /^\d+$/.test(key)) {
            legacy[key] = item;
        }
    }
    return {
        normal: pareto([...toList(legacy), ...toList(value.normal)]),
        extra: pareto(toList(value.extra)),
    };
}

// 数组 -> Firebase 对象。保存原始公式分，不保存动态归一化结果。
function toTrackObject(list) {
    const obj = {};
    for (const point of pareto(list)) {
        const extraOps = Array.isArray(point.extraOps) ? point.extraOps : [];
        const realScore = Number(point.realScore) || 0;
        const specialFullMark = !!point.specialFullMark;
        const item = {
            cost: point.cost,
            cmds: point.cmds,
            at: point.at || Date.now(),
            solution: point.solution || "",
            extraOps,
            realScore,
            virtualScore: !specialFullMark ? extraScore(realScore, extraOps) : 0,
            specialFullMark,
        };
        if (point.nick) item.nick = String(point.nick).slice(0, 24);
        obj[String(point.cost)] = item;
    }
    return obj;
}

// 订阅当前关卡的两个 Pareto；回调格式 { normal: [], extra: [] }
export function watchPareto(levelId, cb, onError) {
    return onValue(
        ref(db, PARETO(levelId)),
        snapshot => cb(getTracks(snapshot.val())),
        typeof onError === "function"
            ? onError
            : error => console.error("读取 Pareto 失败：", error)
    );
}

// 上报一次解。meta.extraOps 由 index.jsx 根据章节规则筛选。
export async function submitPareto(levelId, cost, cmds, meta = {}) {
    meta = meta && typeof meta === "object" ? meta : {};

    const rawCost = Number(cost);
    const rawCmds = Number(cmds);
    if (!Number.isFinite(rawCost) || rawCost < 0 || rawCost > 9999) {
        return { ok: false, dominated: false, error: "Cost 必须是 0～9999 的有限数字" };
    }
    if (!Number.isFinite(rawCmds) || rawCmds < 1 || rawCmds > 500) {
        return { ok: false, dominated: false, error: "Cmds 必须是 1～500 的有限数字" };
    }

    const c = Math.floor(rawCost);
    const n = Math.floor(rawCmds);
    const solution = typeof meta.solution === "string" ? meta.solution : "";
    if (!solution.trim()) {
        return { ok: false, dominated: false, error: "缺少解法" };
    }
    if (solution.length > MAX_SOLUTION_LENGTH) {
        return {
            ok: false,
            dominated: false,
            error: `解法过长（最多 ${MAX_SOLUTION_LENGTH} 个字符）`,
        };
    }

    const extraOps = Array.isArray(meta.extraOps)
        ? [...new Set(meta.extraOps.filter(op => typeof op === "string" && op.length > 0))]
        : [];
    const track = extraOps.length ? "extra" : "normal";
    const nick = meta.nick ? String(meta.nick).slice(0, 24) : "";
    const rawRealScore = Number(meta.realScore);
    const realScore = Number.isFinite(rawRealScore) ? Math.max(0, rawRealScore) : 0;
    const specialFullMark = !!meta.specialFullMark;
    const virtualScore = specialFullMark ? 0 : extraScore(realScore, extraOps);

    const candidate = {
        cost: c,
        cmds: n,
        at: Date.now(),
        solution,
        extraOps,
        realScore,
        virtualScore,
        specialFullMark,
    };
    if (nick) candidate.nick = nick;

    const top = ref(db, PARETO(levelId));
    let res;
    let rejectReason = "duplicate";

    try {
        res = await runTransaction(top, current => {
            const tracks = getTracks(current);
            const rows = tracks[track];

            const strictDominator = rows.some(point =>
                point.cost <= c &&
                point.cmds <= n &&
                (point.cost < c || point.cmds < n)
            );
            if (strictDominator) {
                rejectReason = "dominated";
                return;
            }

            const exact = rows.find(point => point.cost === c && point.cmds === n);
            if (exact) {
                const betterReal = candidate.realScore > exact.realScore;
                const betterVirtual = candidate.virtualScore > (Number(exact.virtualScore) || 0);
                const fillsMissingSolution = !exact.solution;
                if (!betterReal && !betterVirtual && !fillsMissingSolution) {
                    rejectReason = "duplicate";
                    return;
                }
            }

            rejectReason = "";
            const nextRows = rows.filter(point => !(c <= point.cost && n <= point.cmds));
            nextRows.push(candidate);

            return {
                normal: track === "normal" ? toTrackObject(nextRows) : toTrackObject(tracks.normal),
                extra: track === "extra" ? toTrackObject(nextRows) : toTrackObject(tracks.extra),
            };
        });
    } catch (error) {
        return {
            ok: false,
            dominated: false,
            error: String(error?.message || error),
        };
    }

    const snapshotValue = res?.snapshot && typeof res.snapshot.val === "function"
        ? res.snapshot.val()
        : res?.snapshot;
    const finalTracks = getTracks(snapshotValue);

    if (!res?.committed) {
        return {
            ok: false,
            dominated: rejectReason === "dominated",
            duplicate: rejectReason === "duplicate",
            track,
            list: finalTracks[track],
            normal: finalTracks.normal,
            extra: finalTracks.extra,
        };
    }

    return {
        ok: true,
        dominated: false,
        duplicate: false,
        track,
        list: finalTracks[track],
        normal: finalTracks.normal,
        extra: finalTracks.extra,
    };
}
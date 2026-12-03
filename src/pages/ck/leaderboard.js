// src/pages/ck/leaderboard.js
// 排行榜统计只使用当前账号的个人云端成绩；本地数据必须先同步完成。
import { LEVELS, CHAPTERS } from "./levels";
import { mergePoints, pareto, score, toList } from "./store";

const round4 = n => Math.round((Number(n) || 0) * 10000) / 10000;
const isExtra = point => point?.track === "extra" || (Array.isArray(point?.extraOps) && point.extraOps.length > 0);

/**
 * 按当前关卡难度和公共普通 Pareto，重新计算某个用户的总榜数据。
 * 不采用个人记录里缓存的 realScore，避免 Pareto 更新后分数过期。
 */
export function calculateLeaderboardStats(personalByLevel = {}, paretoByLevel = {}) {
  const raw = {};

  // 先计算每关的当前最佳实分。EXTRA 解也有实分，但不贡献虚分。
  for (const level of LEVELS) {
    const points = toList(personalByLevel?.[level.id]);
    const normalPoints = points.filter(point => !isExtra(point));
    const normalFront = pareto(mergePoints(paretoByLevel?.[level.id]?.normal, normalPoints));

    let bestScore = 0;
    let bestIsExtra = false;
    for (const point of points) {
      // 破格满分只进入 Pareto，不计入排行榜积分，也不算通关。
      if (point.specialFullMark) continue;
      const value = score(level, point, normalFront);
      if (value > bestScore) {
        bestScore = value;
        bestIsExtra = isExtra(point);
      } else if (value === bestScore && value > 0 && isExtra(point)) {
        // 实分相同时，最佳解只要有 EXTRA 方案，就记作 EXTRA 最佳。
        bestIsExtra = true;
      }
    }
    raw[level.id] = { score: bestScore, extra: bestIsExtra };
  }

  // 再严格按章节和关卡解锁条件计入榜单，避免旧数据/锁定关记录混入。
  const passedIds = new Set();
  let totalScore = 0;
  let extraCount = 0;

  for (const chapter of CHAPTERS) {
    const chapterUnlocked = !!chapter.defaultUnlocked || !chapter.requires?.length || chapter.requires.every(req => {
      const requiredLevels = CHAPTERS.find(ch => ch.id === req.chapterId)?.levels || [];
      const count = requiredLevels.filter(id => passedIds.has(id)).length;
      return count >= (req.passed || requiredLevels.length);
    });
    if (!chapterUnlocked) continue;

    for (const id of chapter.levels || []) {
      const level = LEVELS.find(item => item.id === id);
      if (!level) continue;
      if (!(level.requires || []).every(requiredId => passedIds.has(requiredId))) continue;

      const result = raw[id] || { score: 0, extra: false };
      if (result.score <= 0) continue;
      passedIds.add(id);
      totalScore += result.score;
      if (result.extra) extraCount++;
    }
  }

  return {
    passed: passedIds.size,
    totalScore: round4(totalScore),
    extraCount,
  };
}

/**
 * mode='passed'：通关题数 > 总分 > EXTRA 最佳数。
 * mode='score'：总分 > EXTRA 最佳数 > 通关题数。
 */
export function rankLeaderboard(rows = [], mode = "score") {
  const normalized = (Array.isArray(rows) ? rows : [])
    .map(row => ({
      ...row,
      uid: String(row?.uid || ""),
      nickname: String(row?.nickname || "玩家"),
      passed: Math.max(0, Math.floor(Number(row?.passed) || 0)),
      totalScore: Math.max(0, Number(row?.totalScore) || 0),
      extraCount: Math.max(0, Math.floor(Number(row?.extraCount) || 0)),
    }))
    .filter(row => row.uid && row.passed > 0);

  normalized.sort((a, b) => {
    let d;
    if (mode === "passed") {
      d = b.passed - a.passed || b.totalScore - a.totalScore || b.extraCount - a.extraCount;
    } else {
      d = b.totalScore - a.totalScore || b.extraCount - a.extraCount || b.passed - a.passed;
    }
    return d || a.uid.localeCompare(b.uid);
  });

  return normalized.map((row, index) => ({ ...row, rank: index + 1 }));
}

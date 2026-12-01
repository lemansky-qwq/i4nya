
// src/pages/ck/levels.js

// 单输入测试
const unique = (arr) => {
  const seen = new Set();
  return arr.filter(t => {
    const k = JSON.stringify(t.in);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

const one = (f, [a, b] = [1, 100]) => {
  const r = [{ in: [1], out: [f(1)] }];
  for (let n = a; n <= b; n++)
    r.push({ in: [n], out: [f(n)] });
  return unique(r);
};

// 双输入测试
const two = (f, [a, b] = [1, 100]) => {
  const r = [{ in: [1, 1], out: [f(1, 1)] }];
  const L = b - a + 1;
  for (let i = 0; i < L; i++) {
    const n = a + i, m = a + (i * 7) % L;
    r.push({ in: [n, m], out: [f(n, m)] });
  }
  return unique(r);
};

// 章节
export const CHAPTERS = [
  {
    id: "ch1",
    name: "初响",
    desc: "唱片机的基础运算。",
    levels: ["sub", "add1", "homo", "homop"],
    extraOps: ["cmp", "if"],
  },
];

// 造关
const lv = (
  id, name, k, out, f,
  range = [1, 100],
  slots = 10,
  difficulty = 100,
  rules = {}
) => ({
  id, name,
  chapterId: "ch1",
  difficulty,
  desc: `输入 ${k}，输出 ${out}，${range[0]} <= ${k} <= ${range[1]}`,
  defaultSlots: slots,
  tests: k.includes(",") ? two(f, range) : one(f, range),
  ...rules,
});

export const LEVELS = [
  lv("sub", "1. Sub", "n, m", "n - m",
    (n, m) => n - m, [-100, 100], 4, 100),

  lv("add1", "2. Add 1", "n, m", "n + m + 1",
    (n, m) => n + m + 1, [1, 100], 6, 200),

  lv("homo", "3. Homo", "n", "114",
    () => 114, [1, 100], 10, 400, {
      specialRules: {
        id: "no-div",
        absentOps: ["/"],
        fullMark: true,
        paretoOnly: true,
      },
    }),

  lv("homop", "4. Homo Plus", "n", "n + 1145141919810",
    n => n + 1145141919810, [1, 100], 14, 400, {
      specialRules: {
        id: "no-div",
        absentOps: ["/"],
        fullMark: true,
        paretoOnly: true,
      },
    }),
];

export function getChapter(level) {
  return CHAPTERS.find(c => c.id === level.chapterId);
}

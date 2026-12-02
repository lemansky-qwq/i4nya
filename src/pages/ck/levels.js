// src/pages/ck/levels.js

const unique = arr => {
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
  for (let n = a; n <= b; n++) r.push({ in: [n], out: [f(n)] });
  return unique(r);
};

const two = (f, [a, b] = [1, 100]) => {
  const r = [{ in: [1, 1], out: [f(1, 1)] }];
  const L = b - a + 1;
  for (let i = 0; i < L; i++) {
    const n = a + i, m = a + (i * 7) % L;
    r.push({ in: [n, m], out: [f(n, m)] });
  }
  return unique(r);
};

export const CHAPTERS = [
  {
    id: "ch1",
    name: "朦胧的世界",
    desc: "制造常数",
    levels: ["sub", "add1", "homo", "homop"],
    requires: [],
    defaultUnlocked: true,
    // 第二章解锁后，cmp 在第一章作为 EXTRA 使用。
    extraOps: ["cmp"],
  },
  {
    id: "ch2",
    name: "迷茫地前行",
    desc: "比较运算",
    levels: ["sign"],
    requires: [{ chapterId: "ch1", passed: 3 }],
    extraOps: [],
  },
];

const lv = (id, name, chapterId, k, out, f, range = [1, 100], slots = 10, difficulty = 100, rules = {}) => ({
  id,
  name,
  chapterId,
  difficulty,
  range,
  desc: `输入 ${k}，输出 ${out}`,
  defaultSlots: slots,
  tests: k.includes(",") ? two(f, range) : one(f, range),
  requires: [],
  ...rules,
});

export const LEVELS = [
  lv("sub", "1. Sub", "ch1", "n, m", "n - m", (n, m) => n - m, [-100, 100], 4, 100),

  lv("add1", "2. Add 1", "ch1", "n, m", "n + m + 1", (n, m) => n + m + 1, [1, 100], 6, 200, {
    requires: ["sub"],
  }),

  lv("homo", "3. Homo", "ch1", "n", "114", () => 114, [1, 100], 10, 400, {
    requires: ["add1"],
    specialRules: { id: "no-div", absentOps: ["/"], fullMark: true, paretoOnly: true },
  }),

  lv("homop", "4. Homo Plus", "ch1", "n + 1145141919810", "n + 1145141919810", n => n + 1145141919810, [1, 100], 14, 400, {
    requires: ["add1"],
    specialRules: { id: "no-div", absentOps: ["/"], fullMark: true, paretoOnly: true },
  }),

  lv("sign", "1. Sign", "ch2", "n", "sign(n)", n => Math.sign(n), [-100, 100], 6, 100),
];

export const OPERATIONS = {
  "-": { name: "减法", requires: [] },
  "/": { name: "除法", requires: [] },
  cmp: { name: "比较", requires: ["ch2"], extraIn: ["ch1"] },
  if: { name: "条件跳转", hidden: true, requires: ["future-if"] },
};

export function getChapter(level) {
  return CHAPTERS.find(c => c.id === level?.chapterId);
}

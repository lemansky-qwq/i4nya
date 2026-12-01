// src/pages/ck/levels.js
// 单输入：n 取遍 [a, b]
const one = (f, [a, b] = [1, 100]) => {
  const r = [];
  r.push({ in: [1], out: [f(1)] });
  for (let n = a; n <= b; n++) r.push({ in: [n], out: [f(n)] });
  return r;
};

// 双输入：n、m 各自取遍 [a, b]（L 条，不重复配对）
const two = (f, [a, b] = [1, 100]) => {
  const r = [], L = b - a + 1;
  r.push({ in: [1,1], out: [f(1,1)] });
  for (let i = 0; i < L; i++) {
    const n = a + i, m = a + (i * 7) % L;
    r.push({ in: [n, m], out: [f(n, m)] });
  }
  return r;
};

// 造关：k = 输入变量，out = 表达式文字，r = 数据范围
const lv = (id, name, k, out, f, r = [1, 100], slots = 10) => ({
  id, name,
  desc: `输入 ${k}，输出 ${out}，${r[0]} <= ${k} <= ${r[1]}`,
  defaultSlots: slots,
  tests: k.includes(",") ? two(f, r) : one(f, r),
});

export const LEVELS = [
  lv("sub", "1. Sub", "n, m", "n - m", (n, m) => n - m, [-100, 100], 4),
  lv("add1", "2. Add 1", "n, m", "n + m + 1", (n, m) => n + m + 1, [1, 100], 6),
  lv("114", "3. 野兽先辈", "n", "114", () => 114, [1, 100], 10),
  lv("114p", "4. 野兽先辈 PLUS", "n", "n + 1145141919810", (n) => n + 1145141919810, [1, 100], 14),
];
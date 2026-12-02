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

const oneConst = (f, [a, b] = [1, 100]) => {
  const r = [];
  if (a <= 1 && 1 <= b) r.push({ in: [1, 1], out: [f(1)] });
  for (let n = a; n <= b; n++) r.push({ in: [n, 1], out: [f(n)] });
  return unique(r);
};

const makeRandom = seed => {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
};

const pair = (f, range, makeInput, seed) => {
  const [a, b] = range, L = b - a + 1;
  const r = [];
  const add = (n, m) => {
    const input = makeInput(n, m);
    r.push({ in: input, out: [f(...input)] });
  };
  const inside = x => x >= a && x <= b;

  // 全为 1
  if (inside(1)) add(1, 1);

  // 全为 0
  if (inside(0)) add(0, 0);

  // 含有 0
  if (inside(0)) {
    for (const x of [1, a, b]) {
      if (inside(x)) {
        add(0, x);
        add(x, 0);
      }
    }
  }

  // 极大、极小及交叉组合
  add(a, a);
  add(a, b);
  add(b, a);
  add(b, b);

  // 固定种子的伪随机数据
  const rnd = makeRandom(seed ^ Math.imul(a, 0x45d9f3b) ^ Math.imul(b, 0x119de1f3));
  const cnt = Math.max(100, Math.min(300, L));

  for (let i = 0; i < cnt; i++) {
    const n = a + Math.floor(rnd() * L);
    const m = a + Math.floor(rnd() * L);
    add(n, m);
  }

  return unique(r);
};

const two = (f, range = [1, 100]) =>
  pair(f, range, (n, m) => [n, m], 0x12345678);

const three = (f, range = [1, 100]) =>
  pair(f, range, (n, m) => [n, m, 1], 0x87654321);

export const CHAPTERS = [
  {
    id: "ch1",
    name: "朦胧的世界",
    desc: "制造常数",
    levels: ["sub", "double", "add1", "homo", "homop", "smul"],
    requires: [],
    defaultUnlocked: true,
    extraOps: ["cmp"],
  },
  {
    id: "ch2",
    name: "迷茫地前行",
    desc: "比较运算",
    levels: ["sign", "equ", "abs", "absd", "max"],
    requires: [{ chapterId: "ch1", passed: 4 }],
    extraOps: [],
  },
];

const lv = (id, name, chapterId, k, out, f, range = [1, 100], slots = 10, difficulty = 100, rules = {}) => {
  const { inputCount: count, testType, ...extraRules } = rules;
  const inputCount = count ?? (k.match(/[，,]/g) || []).length + 1;

  return {
    id,
    name,
    chapterId,
    difficulty,
    range,
    inputCount,
    desc: `输入 ${k}，输出 ${out}`,
    defaultSlots: slots,
    tests: testType === "oneConst"
      ? oneConst(f, range)
      : inputCount === 3
        ? three(f, range)
        : inputCount === 2
          ? two(f, range)
          : one(f, range),
    requires: [],
    ...extraRules,
  };
};

export const LEVELS = [
  lv("sub", "1. Sub", "ch1", "n, m", "n - m", (n, m) => n - m, [-100, 100], 3, 100),

  lv("double", "2. Double", "ch1", "n", "n * 2", n => n * 2, [-100, 100], 5, 150, {
    requires: ["sub"],
  }),

  lv("add1", "3. Add 1", "ch1", "n, m", "n + m + 1", (n, m) => n + m + 1, [1, 100], 3, 250, {
    requires: ["double"],
  }),

  lv("homo", "4. Homo", "ch1", "n", "114", () => 114, [1, 100], 10, 400, {
    requires: ["add1"],
    specialRules: { id: "no-div", absentOps: ["/"], fullMark: true, paretoOnly: true },
  }),

  lv("homop", "5. Homo ++", "ch1", "n", "n + 1145141919810", n => n + 1145141919810, [1, 100], 10, 500, {
    requires: ["homo"],
    specialRules: { id: "no-div", absentOps: ["/"], fullMark: true, paretoOnly: true },
  }),

  lv("smul", "6. Strange Mul", "ch1", "n，m 以及常数 1", "n * m", (n, m) => n * m, [-100, 100], 10, 400, {
    inputCount: 3,
    requires: ["add1"],
  }),

    lv("sign", "1. Sign", "ch2", "n", "sign(n)",
    n => Math.sign(n), [-100, 100], 3, 100),

  lv("zero", "2. Is Zero", "ch2", "n 以及常数 1", "[n = 0]（等于 0 为 1，否则为 0）",
    n => n === 0 ? 1 : 0, [-100, 100], 10, 400, {
		inputCount: 2,
      testType: "oneConst",
      requires: ["sign"],
    }),

  lv("abs", "3. Abs", "ch2", "n 以及常数 1", "|n|",
    n => Math.abs(n), [-100, 100], 10, 400, {
      inputCount: 2,
      testType: "oneConst",
      requires: ["zero"],
    }),

  lv("absd", "4. Abs Diff", "ch2", "n，m", "|n - m|",
    (n, m) => Math.abs(n - m), [1, 100], 10, 500, {
      requires: ["abs"],
    }),

  lv("max", "5. Max", "ch2", "n，m", "max(n, m)",
    (n, m) => Math.max(n, m), [1, 100], 10, 500, {
      requires: ["abs"],
    }),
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

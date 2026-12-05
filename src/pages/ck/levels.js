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

const makeRandom = seed => {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
};

/**
 * 通用测试数据生成器
 * @param {Function} f 目标函数
 * @param {Number} inputCount 输入参数个数
 * @param {Array} range 随机和边界范围 [a, b]
 * @param {Number} seed 随机种子
 * @param {Object} fixedParams 指定哪些位置的参数是固定的（不参与随机），如 { 2: 1 } 表示第 3 个参数固定为 1
 */
const generateTests = (f, inputCount, range, seed = 0x12345678, fixedParams = {}) => {
  const [a, b] = range;
  const r = [];
  
  const add = (args) => {
    const input = [];
    for (let i = 0; i < inputCount; i++) {
      // 如果有固定参数则直接使用，否则使用生成的值
      input.push(fixedParams[i] !== undefined ? fixedParams[i] : args[i]);
    }
    r.push({ in: input, out: [f(...input)] });
  };

  // 1. 默认测试点：单输入 1，双输入 1,2，三输入 1,2,3
const defaults = [1, 2, 3].slice(0, inputCount);
if (defaults.every(x => x >= a && x <= b)) add(defaults);

// 2. 收集关键边界值
const rawBounds = [a, b];
if (a <= 0 && b >= 0) rawBounds.push(0);
if (a <= 1 && b >= 1) rawBounds.push(1);
if (a <= -1 && b >= -1) rawBounds.push(-1);

const bounds = [...new Set(rawBounds)];

// 3. 生成所有边界值的全排列组合
const genBounds = cur => {
  if (cur.length === inputCount) {
    add(cur);
    return;
  }
  for (const v of bounds) genBounds([...cur, v]);
};
genBounds([]);

  // 3. 固定种子的伪随机数据
  const rnd = makeRandom(seed ^ Math.imul(a, 0x45d9f3b) ^ Math.imul(b, 0x119de1f3));
  const L = b - a + 1;
  // 动态调整随机数量，保证覆盖率，但不要太慢
  const cnt = Math.max(100, Math.min(300, L * inputCount)); 

  for (let i = 0; i < cnt; i++) {
    const args = [];
    for (let j = 0; j < inputCount; j++) {
      args.push(a + Math.floor(rnd() * L));
    }
    add(args);
  }

  return unique(r);
};

// 兼容旧命名
const one = (f, range = [1, 100]) => generateTests(f, 1, range);
const two = (f, range = [1, 100]) => generateTests(f, 2, range);
const three = (f, range = [1, 100], fixedParams = {}) => generateTests(f, 3, range, 0x87654321, fixedParams);
const oneConst = (f, range = [1, 100]) => generateTests(f, 2, range, 0x12345678, { 1: 1 });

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
    levels: ["sign", "equ", "absd", "max", "median"],
    requires: [{ chapterId: "ch1", passed: 4 }],
    extraOps: [],
  },
];

const lv = (id, name, chapterId, k, out, f, range = [1, 100], slots = 10, difficulty = 100, rules = {}) => {
  // 支持解构出 fixedParams 等特殊规则
  const { inputCount: count, testType, fixedParams, ...extraRules } = rules;
  const inputCount = count ?? (k.match(/[，,]/g) || []).length + 1;

  return {
    id,
    name,
    chapterId,
    difficulty,
    range,
    inputCount,
    desc: `输入 ${k}，数据范围 ${range[0]} ~ ${range[1]}，输出 ${out}`,
    defaultSlots: slots,
    // 使用最通用的 generateTests，并将 fixedParams 传入
    tests: generateTests(f, inputCount, range, 0x12345678, fixedParams),
    requires: [],
    ...extraRules,
  };
};

export const LEVELS = [
  // ========== 第一章 ==========
  lv("sub", "1. Sub", "ch1", "n, m", "n - m", (n, m) => n - m, [-100, 100], 3, 100),

  lv("double", "2. Double", "ch1", "n", "n * 2", n => n * 2, [-100, 100], 5, 150, {
    requires: ["sub"],
  }),

  lv("add1", "3. Add 1", "ch1", "n, m", "n + m + 1", (n, m) => n + m + 1, [1, 100], 3, 200, {
    requires: ["double"],
  }),

  lv("homo", "4. Homo", "ch1", "n", "114", () => 114, [1, 100], 10, 350, {
    requires: ["add1"],
    specialRules: { id: "no-div", absentOps: ["/"], fullMark: true, paretoOnly: true },
  }),

  lv("homop", "5. Homo Plus", "ch1", "n", "n + 1145141919810", n => n + 1145141919810, [1, 100], 10, 500, {
    requires: ["homo"],
    specialRules: { id: "no-div", absentOps: ["/"], fullMark: true, paretoOnly: true },
  }),

  lv("smul", "6. Strange Mul", "ch1", "n，m 以及常数 1", "n * m", (n, m) => n * m, [-100, 100], 10, 400, {
    inputCount: 3,
    fixedParams: { 2: 1 }, // 强制第 3 个参数为 1，不参与随机和边界排列
    requires: ["add1"],
  }),

  // ========== 第二章 ==========
  lv("sign", "1. Sign", "ch2", "n", "sign(n)", n => Math.sign(n), [-100, 100], 3, 250),

  lv("equ", "2. Equal", "ch2", "n，m", "[n = m]（相等为 1，否则为 0）",
	 (n, m) => n === m ? 1 : 0, [-100, 100], 10, 250,{requires: ["sign"],}),

  lv("absd", "3. Abs Diff", "ch2", "n，m", "|n - m|",
	 (n, m) => Math.abs(n - m), [-100, 100], 10, 350,{requires: ["sign"],}),

  lv("max", "4. Max", "ch2", "n，m", "max(n, m)", (n, m) => Math.max(n, m), [-100, 100], 10, 400),

  lv("median", "5. Median of 3", "ch2", "a，b，c", "三个数的中位数", (n, m, k) => {
    const arr = [n, m, k].sort((a, b) => a - b);
    return arr[1];
  }, [-100, 100], 10, 600, { inputCount: 3 ,requires: ["max"],}), // 三个数全排列随机
];

export const OPERATIONS = {
  "-": { name: "减法", requires: [] },
  "/": { name: "除法", requires: [] },
  cmp: { name: "比较（大于等于）", requires: ["ch2"], extraIn: ["ch1"] },
  if: { name: "条件跳转", hidden: true, requires: ["future-if"] },
};

export function getChapter(level) {
  return CHAPTERS.find(c => c.id === level?.chapterId);
}
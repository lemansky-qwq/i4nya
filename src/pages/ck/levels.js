// src/pages/ck/levels.js
export const LEVELS = [
  {
    id: "sub",
    name: "1. 基础减法",
    desc: "输入 n, m，输出 n - m",
    // 默认允许的最大槽位数，玩家可以在界面调整
    defaultSlots: 4, 
    // 每个测试用例包含 in (输入数组) 和 out (期望输出的单个数)
    tests: [
      { in: [5, 7], out: [-2] }, 
      { in: [7, 5], out: [2] }, 
      { in: [100, 5], out: [95] },
    ],
  },
  {
    id: "add1",
    name: "2. 制造常数",
    desc: "输入 n, m，输出 n + m + 1",
    defaultSlots: 6,
    tests: [
      { in: [5, 7], out: [13] }, 
      { in: [100, 100], out: [201] }, 
      { in: [5, 100], out: [106] },
    ],
  },
  {
    id: "114",
    name: "3. 114",
    desc: "输入 n，输出 114",
    defaultSlots: 10,
    tests: [
      { in: [5], out: [114] }, 
      { in: [42], out: [114] }, 
      { in: [100], out: [114] },
    ],
  }
];
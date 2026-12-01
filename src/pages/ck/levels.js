// src/pages/ck/levels.js
export const LEVELS = [
  {
    id: "sub",
    name: "1. 基础减法",
    desc: "输入 n, m，输出 n - m",
    slots: 4, inputs: 2, outputs: 1,
    tests: [
      { in: [5, 7], out: [-2] }, { in: [7, 5], out: [2] }, { in: [100, 5], out: [95] },
    ],
  },
  {
    id: "add1",
    name: "2. 制造常数",
    desc: "输入 n, m，输出 n + m + 1",
    slots: 6, inputs: 2, outputs: 1,
    tests: [
      { in: [5, 7], out: [13] }, { in: [100, 100], out: [201] }, { in: [5, 100], out: [106] },
    ],
  },
  {
    id: "114",
    name: "3. 114",
    desc: "输入 n，输出 114",
    slots: 10, inputs: 1, outputs: 1,
    tests: [
      { in: [5], out: [114] }, { in: [42], out: [114] }, { in: [100], out: [114] },
    ],
  }
];
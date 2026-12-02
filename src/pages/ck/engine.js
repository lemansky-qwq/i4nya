// src/lib/ck/engine.js

const V = 10n ** 18n; // 分子上限
const Q = 10n ** 18n; // 分母上限

function gcd(a, b) {
  a = a < 0n ? -a : a;
  while (b) [a, b] = [b, a % b];
  return a;
}

export function rat(n, d = 1n) {
  if (d === 0n) throw new Error("Division by zero");
  if (d < 0n) { n = -n; d = -d; }
  const g = gcd(n, d) || 1n;
  n /= g; d /= g;
  if (n > V || n < -V || d > Q) throw new Error("数值溢出");
  return { n, d };
}

export const ratZero = { n: 0n, d: 1n };
export const sub = (a, b) => rat(a.n * b.d - b.n * a.d, a.d * b.d);
export const div = (a, b) => {
  if (b.n === 0n) throw new Error("Dividing by zero");
  return rat(a.n * b.d, a.d * b.n);
};
export const eq = (a, b) => a.n === b.n && a.d === b.d;
export const cmp = (a, b) => {
  const l = a.n * b.d, r = b.n * a.d;
  return l > r ? 1n : l < r ? -1n : 0n;
};

// 解析器
export function parse(src, slots) {
  const errors = [];
  const raw = [];
  const labels = new Map();

  src.split(/\r?\n/).forEach((text, i) => {
    const t = text.replace(/#.*$/, "").trim(); // 去注释
    if (!t) return;
    const m = t.match(/^@([A-Za-z_]\w*):?$/);
    if (m) {
      if (labels.has(m[1])) errors.push(`行 ${i + 1}: 重复标签 @${m[1]}`);
      labels.set(m[1], raw.length);
      return;
    }
       const op = t.split(/\s+/)[0];
    if (!["-", "/", "cmp", "if"].includes(op)) {
      errors.push(`行 ${i + 1}: 未知指令 "${op}"`);
      return;
    }
    raw.push({ text: t, line: i + 1 });
  });

  if (errors.length > 0) return { code: [], labels, errors };

  const code = [];
  for (const { text, line } of raw) {
    const tok = text.split(/\s+/);
    const op = tok[0];
    
    const getNum = (s) => {
      if (/^\d+$/.test(s)) return Number(s);
      const lbl = labels.get(s.replace(/^@/, ""));
      if (lbl !== undefined) return lbl;
      throw new Error(`非法操作数 "${s}"`);
    };

    try {
      if (op === "-" || op === "/") {
        if (tok.length !== 4) throw new Error(`参数数量错误`);
        const x = getNum(tok[1]), y = getNum(tok[2]), z = getNum(tok[3]);
        if ([x, y, z].some(v => v < 0 || v >= slots)) throw new Error(`槽位越界`);
        code.push({ op, x, y, z, line });
      } else if (op === "cmp") {
        if (tok.length !== 4) throw new Error(`参数数量错误`);
        const x = getNum(tok[1]), y = getNum(tok[2]), z = getNum(tok[3]);
        if ([x, y, z].some(v => v < 0 || v >= slots)) throw new Error(`槽位越界`);
        code.push({ op, x, y, z, line });
      } else if (op === "if") {
        if (tok.length !== 4) throw new Error(`参数数量错误`);
        const x = getNum(tok[1]), y = getNum(tok[2]), l = getNum(tok[3]);
        if ([x, y].some(v => v < 0 || v >= slots)) throw new Error(`槽位越界`);
        if (l >= code.length + 1) throw new Error(`跳转目标未定义或在后方`);
        code.push({ op, x, y, l, line });
      }
    } catch (e) {
      errors.push(`行 ${line}: ${e.message}`);
      break; // 只报第一个错
    }
  }
  return { code, labels, errors };
}

export function run(code, slots, inputsCount, outputSlot, inputValues) {
  const p = Array.from({ length: slots }, () => ratZero);

  if (!Array.isArray(inputValues) ||
      inputValues.length !== inputsCount ||
      inputsCount > slots) {
    return { ok: false, error: "输入数量不匹配", steps: 0, p, trace };
  }

  try {
    for (let i = 0; i < inputValues.length; i++) {
      p[i] = rat(BigInt(inputValues[i]));
    }
  } catch (e) {
    return { ok: false, error: `输入错误：${e.message}`, steps: 0, p, trace };
  }

  const maxSteps = (code.length * (code.length + 1)) / 2 + 1;
  let steps = 0;
  const stack = [0]; // 初始指向第 0 行
  const trace = [];

  while (stack.length) {
    const i = stack.pop();
    
    // 如果超过代码长度（比如顺序执行到了末尾的下一行），直接跳过
    if (i >= code.length) continue;

    if (++steps > maxSteps) return { ok: false, error: "步数超限", steps, p, trace };

    const ins = code[i];
    try {
      switch (ins.op) {
        case "-": 
          p[ins.x] = sub(p[ins.y], p[ins.z]); 
          stack.push(i + 1); // 【修复】顺序执行下一行
          break;
        case "/": 
          p[ins.x] = div(p[ins.y], p[ins.z]); 
          stack.push(i + 1); // 【修复】顺序执行下一行
          break;
        case "cmp": 
          p[ins.x] = rat(cmp(p[ins.y], p[ins.z])); 
          stack.push(i + 1); // 【修复】顺序执行下一行
          break;
        case "if": 
          if (eq(p[ins.x], p[ins.y])) {
            stack.push(i + 1); // 记录返回地址（执行完跳转后回来继续往下）
            stack.push(ins.l); // 跳转到目标行
          } else {
            stack.push(i + 1); // 不满足条件，正常顺序执行
          }
          break;
      }
      trace.push({ pc: i, line: ins.line, p: p.map(v => ({ n: v.n, d: v.d })), steps });
    } catch (e) {
      return { ok: false, error: `行 ${ins.line}: ${e.message}`, steps, p, trace };
    }
  }

  const v = p[outputSlot];
  if (v.d !== 1n) return { ok: false, error: `输出槽 ${outputSlot} 不是整数`, steps, p, trace };
  
  return { ok: true, steps, output: v.n, p, trace };
}
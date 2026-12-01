
// src/pages/ck/store.js
// 云端帕累托前沿：匿名可读可写（不登录也能刷新最优解）。
// 用户个人分数（需登录）先不实现，接口与规则预留，见文末 AUTH 段。

// db 来源只有这一行。你项目别处已有 Firebase 初始化的话，把它换成那边的路径就行，
// 本文件其余代码与 Firebase 配置项再无耦合。
import { get, ref, onValue, runTransaction } from "firebase/database";
import { db, auth } from '../../lib/firebase';

// ---- 计分权重：Cmds 更重要，Cost 次要。想再调只改这两行（加起来保持 1 即可）----
export const W_CMD = 0.7;
export const W_COST = 0.3;
export const CMD_MAX = 8;    // 行数达到 8 时该维度只剩一半分；调大对长代码更宽容

// 路径前缀。若要写进你库里已有的 scores 节点，只改这一行。
const PARETO = (levelId) => `levels/${levelId}/pareto`;


// Cost 的满分基准：关卡默认槽位减去输入槽数
export function costBase(level) {
  const k = level.tests[0].in.length;
  return Math.max(1, (level.defaultSlots || 8) - k);
}

// 单值分数（仅用于展示与排序）。两维都用不截断的衰减式归一，
// 保证严格单调：任何一维变差、另一维不变好，分数必定更低（clamp 截断会让超出基准的差距全部抹平）。
export function score(level, cost, cmds) {
  const c = Math.max(0, cost), n = Math.max(1, cmds);
  const sc = costBase(level) / (costBase(level) + c);      // 0 槽=1，用到基准值=0.5
  const sm = CMD_MAX / (CMD_MAX + n - 1);                   // 1 行=1，20 行=0.5
  return Math.round(1000 * (W_COST * sc + W_CMD * sm));
}

// 原始对象 -> 排序数组，顺手过滤脏 key / 脏值
export function toList(val) {
  if (!val) return [];
  return Object.keys(val)
    .map((k) => {
      const item = val[k] || {};
      // 优先读取对象内的 cost 属性；如果不存在，才尝试把键名当做数字
      const cost = item.cost !== undefined ? Number(item.cost) : Number(k);
      return {
        _key: k, // 保存真实的键名，用于后续的删除操作
        cost: cost,
        cmds: Number(item.cmds),
        nick: item.nick || "",
        at: Number(item.at || 0),
      };
    })
    // 只保留 cost 和 cmds 均为有效数字的记录
    .filter((r) => Number.isFinite(r.cost) && Number.isFinite(r.cmds) && r.cmds >= 1)
    .sort((a, b) => a.cost - b.cost || a.cmds - b.cmds);
}

// 去支配，返回帕累托前沿（本地分数与云端数据都能用）
export function pareto(list) {
	if (!Array.isArray(list)) return [];
  const out = [];
  for (const s of list) {
    // 已有解支配它（含完全相同的重复点）-> 丢弃新点
    if (out.some((o) => o.cost <= s.cost && o.cmds <= s.cmds)) continue;
    // 反过来把被新点支配的旧点删掉，否则前沿里会残留被支配项
    for (let i = out.length - 1; i >= 0; i--) {
      if (s.cost <= out[i].cost && s.cmds <= out[i].cmds) out.splice(i, 1);
    }
    out.push(s);
  }
  out.sort((a, b) => a.cost - b.cost || a.cmds - b.cmds);
  return out;
}

// 前沿里得分最高的那个点（前沿内各点互不支配，得分最高者即展示用的最佳）
export function best(list, level) {
	if (!Array.isArray(list)) return null;
  let top = null;
  for (const s of list) {
    if (!top || score(level, s.cost, s.cmds) > score(level, top.cost, top.cmds)) top = s;
  }
  return top;
}

// 订阅当前关卡的全局前沿；返回取消订阅函数
export function watchPareto(levelId, cb) {
  return onValue(ref(db, PARETO(levelId)), (snap) => cb(pareto(toList(snap.val()))));
}

// 上报一次解。事务锁整个 pareto 节点，保证并发下前沿仍是前沿。
// 返回 { ok, dominated, list, error? }
// 原始对象 -> 排序数组，顺手过滤脏 key / 脏值


// 上报一次解。事务锁整个 pareto 节点，保证并发下前沿仍是前沿。
// 上报一次解。事务锁整个 pareto 节点，保证并发下前沿仍是前沿。
// 安全提取当前值的辅助函数
function getSafeVal(cur) {
  if (!cur) return null;
  // 如果是 DataSnapshot，它会有 val 方法
  if (typeof cur.val === "function") return cur.val();
  // 如果是重试时传入的纯对象，直接返回
  return cur;
}

// 上报一次解。事务锁整个 pareto 节点，保证并发下前沿仍是前沿。
export async function submitPareto(levelId, cost, cmds, meta = {}) {
  const c = Math.max(0, Math.floor(cost));
  const n = Math.max(1, Math.floor(cmds));
  const top = ref(db, PARETO(levelId));

  let res;
  try {
    res = await runTransaction(top, (cur) => {
      // 使用安全提取函数，解决 .val is not a function
      const rows = toList(getSafeVal(cur));

      // 已有解支配新解 -> 取消写入
      if (rows.some((s) => s.cost <= c && s.cmds <= n)) return;

      // 新解支配的旧解置 null 删除
      const patch = {};
      for (const s of rows) {
        if (c <= s.cost && n <= s.cmds) {
          patch[s._key] = null;
        }
      }
      // 写入新解
      patch[c] = { cost: c, cmds: n, at: Date.now() };
      if (meta.nick) patch[c].nick = String(meta.nick).slice(0, 24);
      
      return patch;
    });
  } catch (e) {
    return { ok: false, dominated: false, error: String(e && e.message ? e.message : e) };
  }

  if (!res.committed) {
    if (res.error) {
      return { ok: false, dominated: false, error: res.error.message || String(res.error) };
    }
    // 被支配时，安全读取当前快照
    const currentVal = getSafeVal(res.snapshot);
    return { ok: false, dominated: true, list: pareto(toList(currentVal)) };
  }
  
  // 写入成功时，安全读取最新快照
  const finalVal = getSafeVal(res.snapshot);
  return { ok: true, dominated: false, list: pareto(toList(finalVal)) };
}


// ---- AUTH（预留，本轮不实现）----
// 登录版只需再接 firebase/auth，路径改成：
//   users/{uid}/best/{levelId} = { cost, cmds, at }        各自独立，不会互相覆盖
//   rules: users/$uid ".write": "auth.uid === $uid"
// 前沿节点保持匿名可写，个人分数保持登录可写，两套权限互不影响。
// 注意 signInAnonymously 必须依赖已填写的 apiKey 与 appId。
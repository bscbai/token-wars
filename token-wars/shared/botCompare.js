'use strict';

/**
 * 「我的 bot vs 五个参考策略」对比（沙盒 Compare 按钮与 CLI --compare 共用）
 *
 * 参考策略来自 shared/strategyCatalog.js；这里只做结果合并与排名摘要，
 * 实际对局由调用方用 agentSimulator.simulateMatchesBetween 跑。
 */

/**
 * 合并正反两轮结果（抵消出生点/先手偏差）。
 * @param {{ aWins:number, bWins:number, draws:number }} fwd A 先手那轮
 * @param {{ aWins:number, bWins:number, draws:number }} rev B 先手那轮（角色互换）
 * @returns {{ aWins:number, bWins:number, draws:number, rate:number, decided:number }}
 */
function combinePair(fwd = {}, rev = {}) {
  const aWins = (fwd.aWins || 0) + (rev.bWins || 0);
  const bWins = (fwd.bWins || 0) + (rev.aWins || 0);
  const draws = (fwd.draws || 0) + (rev.draws || 0);
  const decided = aWins + bWins;
  return { aWins, bWins, draws, decided, rate: decided ? Math.round((aWins / decided) * 100) : 0 };
}

/**
 * 排名摘要：赢过几个参考策略、最难打的是哪个。
 * @param {Array<{ id:string, rate:number }>} rows
 */
function summarizeCompare(rows = []) {
  const beaten = rows.filter((r) => r.rate > 50).length;
  const hardest = rows.length
    ? rows.reduce((a, b) => (b.rate < a.rate ? b : a), rows[0])
    : null;
  return { beaten, total: rows.length, hardestId: hardest ? hardest.id : null };
}

module.exports = { combinePair, summarizeCompare };

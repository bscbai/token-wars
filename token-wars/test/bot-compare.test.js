/**
 * 「我的 bot 对比五个参考策略」的合并逻辑（shared/botCompare.js）
 *
 * 关注点：正反两轮合并（先手偏差）、胜率取整、平局不计入分母、排名摘要。
 */

const { combinePair, summarizeCompare } = require('../shared/botCompare');

describe('对比参考策略', () => {
  it('正反两轮合并为同一视角的胜负', () => {
    const merged = combinePair({ aWins: 6, bWins: 3, draws: 1 }, { aWins: 4, bWins: 5, draws: 1 });
    // A 赢 6 + 第二轮里 B（换位后的 A）赢 5 = 11；对手赢 3 + 4 = 7
    expect(merged.aWins).toBe(11);
    expect(merged.bWins).toBe(7);
    expect(merged.draws).toBe(2);
    expect(merged.decided).toBe(18);
    expect(merged.rate).toBe(61);
  });

  it('全是平局时胜率为 0 而不是 NaN', () => {
    const merged = combinePair({ aWins: 0, bWins: 0, draws: 10 }, { aWins: 0, bWins: 0, draws: 10 });
    expect(merged.decided).toBe(0);
    expect(merged.rate).toBe(0);
    expect(Number.isFinite(merged.rate)).toBe(true);
  });

  it('空输入按 0 处理（缺少字段也不崩）', () => {
    const merged = combinePair({}, {});
    expect(merged).toEqual({ aWins: 0, bWins: 0, draws: 0, decided: 0, rate: 0 });
  });

  it('排名摘要：赢过几个、最难打的是谁', () => {
    const rows = [
      { id: 'balanced', rate: 70 },
      { id: 'hunter', rate: 40 },
      { id: 'turtle', rate: 10 },
      { id: 'zoner', rate: 50 },
      { id: 'rusher', rate: 100 },
    ];
    const summary = summarizeCompare(rows);
    expect(summary.beaten).toBe(2); // 70 与 100；50 算平手，不算赢过
    expect(summary.total).toBe(5);
    expect(summary.hardestId).toBe('turtle');
    expect(summarizeCompare([])).toEqual({ beaten: 0, total: 0, hardestId: null });
  });
});

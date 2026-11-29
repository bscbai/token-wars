/**
 * 策略图鉴（shared/strategyCatalog.js）
 *
 * 关注点：五个示例策略都能编译成 decide(state)、在真实规则下不产生非法动作，
 * 并且确实在行动（不是一直 idle）。页面上的数据来自同一套模拟器。
 */

const { STRATEGIES, strategyById, BALANCED, TURTLE } = require('../shared/strategyCatalog');
const { simulateMatch } = require('../server/game/agentSimulator');
const { AI_MAPS } = require('../shared/arenaMaps');

const compile = (code) => new Function(`${code}\n;return decide;`)();

describe('策略图鉴数据', () => {
  it('五个策略，id 唯一，且都带中英名称与说明', () => {
    expect(STRATEGIES).toHaveLength(5);
    expect(new Set(STRATEGIES.map((s) => s.id)).size).toBe(5);
    for (const s of STRATEGIES) {
      expect(typeof s.code).toBe('string');
      expect(s.code).toContain('function decide(state)');
      for (const key of ['name', 'nameZh', 'blurb', 'blurbZh']) {
        expect(typeof s[key]).toBe('string');
        expect(s[key].length).toBeGreaterThan(0);
      }
    }
  });

  it('每个策略都能编译为 decide(state)', () => {
    for (const s of STRATEGIES) {
      const fn = compile(s.code);
      expect(typeof fn).toBe('function');
      expect(strategyById(s.id).code).toBe(s.code);
    }
    expect(strategyById('nope')).toBeNull();
  });

  it('沙盒导出的两个常量与图鉴一致（单一来源）', () => {
    expect(strategyById('balanced').code).toBe(BALANCED);
    expect(strategyById('turtle').code).toBe(TURTLE);
  });

  it('每个策略在真实规则下都不产生非法动作，并且在行动', () => {
    for (const s of STRATEGIES) {
      const out = simulateMatch(compile(s.code), { map: AI_MAPS.DATA_MINE });
      expect(out.invalid).toBe(0);
      expect(out.decisions).toBeGreaterThan(100);
      expect(['win', 'loss', 'draw']).toContain(out.result);
      expect(out.ticks).toBeGreaterThan(20);
    }
  });
});

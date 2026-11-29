/**
 * 守门 AI 阶梯（shared/gatekeeperLadder.js）
 *
 * 关注点：五档数据自洽（地图存在/规则键合法）、难度递增、解锁链正确。
 */

const {
  LADDER, LADDER_STORAGE_KEY, tierById, isTierUnlocked, nextTier,
} = require('../shared/gatekeeperLadder');
const { AI_MAPS } = require('../shared/arenaMaps');

const RULE_KEYS = ['hp', 'youHp', 'enemyShield', 'enemyAtkMult', 'maxMs'];

describe('守门 AI 阶梯数据', () => {
  it('五档、id 与地图都不重复，且地图都真实存在', () => {
    expect(LADDER).toHaveLength(5);
    expect(new Set(LADDER.map((t) => t.id)).size).toBe(5);
    expect(new Set(LADDER.map((t) => t.mapId)).size).toBe(5);
    const ids = Object.values(AI_MAPS).map((m) => m.id);
    for (const tier of LADDER) expect(ids).toContain(tier.mapId);
  });

  it('规则键都是 applySimRules 认识的，且带中英名称与提示', () => {
    for (const tier of LADDER) {
      for (const key of Object.keys(tier.rules)) expect(RULE_KEYS).toContain(key);
      expect(typeof tier.name).toBe('string');
      expect(typeof tier.nameZh).toBe('string');
      expect(typeof tier.hint).toBe('string');
      expect(typeof tier.hintZh).toBe('string');
      expect(tier.name.length).toBeGreaterThan(0);
      expect(tier.nameZh.length).toBeGreaterThan(0);
    }
  });

  it('难度单调：攻击倍率不降、玩家血量不升、护盾从第二档起常开', () => {
    const atk = LADDER.map((t) => t.rules.enemyAtkMult || 1);
    const youHp = LADDER.map((t) => t.rules.youHp || 100);
    for (let i = 1; i < LADDER.length; i++) {
      expect(atk[i]).toBeGreaterThanOrEqual(atk[i - 1]);
      expect(youHp[i]).toBeLessThanOrEqual(youHp[i - 1]);
      if (i >= 1) expect(LADDER[i].rules.enemyShield).toBe(true);
    }
    expect(atk[0]).toBe(1);
    expect(youHp[0]).toBe(100);
    expect(atk[LADDER.length - 1]).toBeGreaterThan(atk[0]);
    expect(youHp[LADDER.length - 1]).toBeLessThan(100);
  });

  it('首档常开，其余必须通关上一档', () => {
    expect(isTierUnlocked(0, [])).toBe(true);
    expect(isTierUnlocked(1, [])).toBe(false);
    expect(isTierUnlocked(1, ['sparring'])).toBe(true);
    expect(isTierUnlocked(2, ['sparring'])).toBe(false);
    expect(isTierUnlocked(2, ['sparring', 'bunker'])).toBe(true);
  });

  it('nextTier 顺着链走，末档与未知 id 返回 null', () => {
    expect(nextTier('sparring').id).toBe('bunker');
    expect(nextTier(LADDER[LADDER.length - 1].id)).toBeNull();
    expect(nextTier('nope')).toBeNull();
    expect(tierById('blackout').nameZh).toBe('断电');
    expect(tierById('nope')).toBeNull();
  });

  it('进度存储键稳定（升级后老存档仍可读）', () => {
    expect(LADDER_STORAGE_KEY).toBe('tw-gatekeeper-ladder-v1');
  });
});

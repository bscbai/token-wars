/**
 * 机器可读 bot 契约（shared/botContract.js）
 *
 * 关注点：契约数值必须与实现（BotProtocol / constants）一致，否则 agent 会照着旧文档写错。
 */

const { buildBotContract } = require('../shared/botContract');
const { ACTION_TYPES, BOT_SKILL_IDS } = require('../server/game/BotProtocol');
const { AI_ARENA_TIMING, BOT_PROTOCOL } = require('../shared/constants');

describe('机器可读 bot 契约', () => {
  const contract = buildBotContract({ origin: 'https://example.test' });

  it('版本 / 状态频率 / 决策截止 / token 预算与实现一致', () => {
    expect(contract.protocolVersion).toBe(BOT_PROTOCOL.VERSION);
    expect(contract.stateHz).toBe(Math.round(1000 / AI_ARENA_TIMING.MATCH_TICK_MS));
    expect(contract.stateHz).toBe(20);
    expect(contract.decisionDeadlineMs).toBe(BOT_PROTOCOL.DECISION_DEADLINE_MS);
    expect(contract.tokenBudgetDefault).toBe(BOT_PROTOCOL.TOKEN_BUDGET_DEFAULT);
    expect(contract.match.timeLimitSeconds).toBe(Math.round(AI_ARENA_TIMING.MATCH_MAX_TIME_MS / 1000));
  });

  it('动作类型与 BotProtocol.ACTION_TYPES 完全一致，且每个都有 schema', () => {
    expect(contract.actions.map((a) => a.type).sort()).toEqual([...ACTION_TYPES].sort());
    for (const action of contract.actions) {
      expect(Array.isArray(action.required)).toBe(true);
      expect(typeof action.note).toBe('string');
      expect(action.note.length).toBeGreaterThan(0);
    }
  });

  it('技能 id 与 BotProtocol 一致', () => {
    expect([...contract.skills].sort()).toEqual([...BOT_SKILL_IDS].sort());
  });

  it('判负阈值与沙盒 / 服务端一致', () => {
    expect(contract.match.losesWhen).toEqual({ consecutiveTimeouts: 3, invalidActionsOver: 10 });
    expect(contract.policySignature).toBe('function decide(state) { return action }');
  });

  it('传入 origin 时附带入口链接与分享格式，不传时不出现 links', () => {
    expect(contract.links.sandbox).toBe('https://example.test/sandbox.html');
    expect(contract.links.llms).toBe('https://example.test/llms.txt');
    expect(contract.shareLinks.policy).toContain('#code=');
    expect(contract.shareLinks.opponent).toContain('#vs=');
    expect(contract.shareLinks.duel).toContain('&duel=1');
    expect(contract.shareLinks.challenge).toContain('&chal=1');
    expect(contract.shareLinks.compare).toContain('&cmp=1');
    expect(buildBotContract().links).toBeUndefined();
  });
});

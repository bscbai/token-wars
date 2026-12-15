'use strict';

/**
 * 机器可读的 bot 协议契约（构建静态站 bot-protocol.json 用，也供测试）
 *
 * 目的：让 agent / 工具不必解析 markdown 就能拿到动作清单、时限与判负阈值。
 * 数值全部来自 shared/constants 与 server/game/BotProtocol，避免文档和实现漂移。
 */

const { SKILLS, BOT_PROTOCOL, AI_ARENA_TIMING } = require('./constants');

/** 与 server/game/BotProtocol.ACTION_TYPES 保持一致（该文件依赖 server 目录，这里只放纯数据） */
const ACTION_TYPES = ['move', 'attack', 'skill', 'shield', 'idle'];

const ACTION_SCHEMAS = {
  move: { required: ['x', 'y'], types: { x: 'integer', y: 'integer' }, note: 'one orthogonal step, inside the map, not into an obstacle' },
  attack: { required: [], types: {}, note: 'basic attack, Manhattan distance <= 2' },
  skill: { required: ['id'], types: { id: 'string' }, note: 'id must be one of the skill ids listed below and off cooldown' },
  shield: { required: [], types: {}, note: 'raises a shield, only when it is not already active' },
  idle: { required: [], types: {}, note: 'do nothing this tick' },
};

/**
 * @param {{ origin?: string }} [options] 传入站点 origin 时附带可点击链接
 */
function buildBotContract(options = {}) {
  const origin = options.origin || '';
  const skills = Object.values(SKILLS).map((s) => s.id);
  const contract = {
    name: 'Token Wars bot protocol',
    protocolVersion: BOT_PROTOCOL.VERSION,
    stateHz: Math.round(1000 / AI_ARENA_TIMING.MATCH_TICK_MS),
    decisionDeadlineMs: BOT_PROTOCOL.DECISION_DEADLINE_MS,
    tokenBudgetDefault: BOT_PROTOCOL.TOKEN_BUDGET_DEFAULT,
    match: {
      grid: 'square, integer cell coordinates starting at 0',
      timeLimitSeconds: Math.round(AI_ARENA_TIMING.MATCH_MAX_TIME_MS / 1000),
      losesWhen: { consecutiveTimeouts: 3, invalidActionsOver: 10 },
    },
    state: {
      fields: ['tick', 'timeLeftMs'],
      you: ['x', 'y', 'hp', 'maxHp', 'shield', 'shieldActive', 'skills[{id,cooldownRemaining}]'],
      enemy: ['x', 'y', 'hp', 'maxHp', 'visible'],
      map: ['width', 'height', 'obstacles[[x,y]]'],
    },
    actions: ACTION_TYPES.map((type) => ({ type, ...ACTION_SCHEMAS[type] })),
    skills,
    policySignature: 'function decide(state) { return action }',
  };
  if (origin) {
    contract.links = {
      sandbox: `${origin}/sandbox.html`,
      play: `${origin}/play.html`,
      quickstart: `${origin}/quickstart.html`,
      strategyLab: `${origin}/strategies.html`,
      llms: `${origin}/llms.txt`,
      protocolDoc: 'https://github.com/bscbai/token-wars/blob/main/token-wars/docs/bot-protocol.en.md',
      examples: 'https://github.com/bscbai/token-wars/tree/main/token-wars/examples',
    };
    contract.shareLinks = {
      policy: `${origin}/sandbox.html#code=<compressed policy>`,
      opponent: `${origin}/sandbox.html#vs=<compressed policy>`,
      duel: `${origin}/sandbox.html#code=<compressed policy>&vs=<compressed policy>&map=<map id>&duel=1`,
      challenge: `${origin}/sandbox.html#vs=<compressed policy>&map=<map id>&chal=1`,
      compare: `${origin}/sandbox.html#code=<compressed policy>&map=<map id>&cmp=1`,
    };
  }
  return contract;
}

module.exports = { buildBotContract, ACTION_TYPES };

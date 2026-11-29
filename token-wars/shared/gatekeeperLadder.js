'use strict';

/**
 * 守门 AI 阶梯：5 档离线挑战（沙盒 / 静态站用）
 *
 * 每档换一张竞技场地图，并给内置守门 AI 加一点优势，形成难度曲线；
 * 通关进度只存在浏览器 localStorage，不上传任何东西。
 * rules 的键与 server/game/agentSimulator.applySimRules 一致：
 *   hp          双方血量（慎用：会把你也削弱）
 *   youHp       只削玩家血量
 *   enemyShield 守门 AI 开局自带护盾
 *   enemyAtkMult 守门 AI 攻击倍率
 */

const LADDER = [
  {
    id: 'sparring',
    mapId: 'data_mine',
    name: 'Sparring',
    nameZh: '热身',
    rules: {},
    hint: 'Stock gatekeeper — 100 HP, no buffs.',
    hintZh: '原版守门 AI——100 血，无加成。',
  },
  {
    id: 'bunker',
    mapId: 'compute_square',
    name: 'Bunker',
    nameZh: '碉堡',
    rules: { enemyShield: true },
    hint: 'The gatekeeper opens with a 20-point shield.',
    hintZh: '守门 AI 开局自带 20 点护盾。',
  },
  {
    id: 'overclock',
    mapId: 'cache_maze',
    name: 'Overclock',
    nameZh: '超频',
    rules: { enemyShield: true, enemyAtkMult: 1.25 },
    hint: '+25% attack on top of the shield — trade on your terms.',
    hintZh: '护盾之外攻击再 +25%——换血要挑时机。',
  },
  {
    id: 'attrition',
    mapId: 'arena_dome',
    name: 'Attrition',
    nameZh: '消耗战',
    rules: { enemyShield: true, enemyAtkMult: 1.25, youHp: 80 },
    hint: 'You start at 80 HP against the same buffed gatekeeper.',
    hintZh: '你只有 80 血，对手仍是加强版。',
  },
  {
    id: 'blackout',
    mapId: 'data_torrent',
    name: 'Blackout',
    nameZh: '断电',
    rules: { enemyShield: true, enemyAtkMult: 1.5, youHp: 60 },
    hint: 'You start at 60 HP and the gatekeeper hits 50% harder.',
    hintZh: '你只有 60 血，对手攻击 +50%。',
  },
];

const LADDER_STORAGE_KEY = 'tw-gatekeeper-ladder-v1';

function tierById(id) {
  return LADDER.find((t) => t.id === id) || null;
}

/** 第 index 档是否已解锁：首档常开，其余要求上一档已通关 */
function isTierUnlocked(index, clearedIds = []) {
  if (index <= 0) return true;
  const prev = LADDER[index - 1];
  return !!prev && clearedIds.includes(prev.id);
}

/** 下一档（最后一档返回 null） */
function nextTier(id) {
  const i = LADDER.findIndex((t) => t.id === id);
  return i >= 0 && i + 1 < LADDER.length ? LADDER[i + 1] : null;
}

module.exports = { LADDER, LADDER_STORAGE_KEY, tierById, isTierUnlocked, nextTier };

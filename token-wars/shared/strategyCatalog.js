'use strict';

/**
 * 策略图鉴（shared）：站内示例策略的唯一来源
 *
 * 同一份代码同时用于：
 *   - 沙盒的预设下拉（PRESETS）
 *   - 构建静态站「策略图鉴」页（strategies.html / strategies.zh.html）
 *     —— 构建时用真实模拟器跑分，页面上展示实测胜率与一键载入链接
 * 代码是纯 `function decide(state) { ... }`，沙盒与构建脚本都用 new Function 编译。
 */

const BALANCED = `// 追近 → 进入射程先放爆发再普攻 → 残血举盾
function decide(state) {
  const me = state.you, foe = state.enemy;
  const cd = (id) => {
    const s = me.skills.find((k) => k.id === id);
    return s ? s.cooldownRemaining : 0;
  };
  const dist = Math.abs(me.x - foe.x) + Math.abs(me.y - foe.y);

  if (dist <= 2) {
    if (cd('token_burst') === 0) return { type: 'skill', id: 'token_burst' };
    if (cd('basic_attack') === 0) return { type: 'attack' };
  }
  if (me.hp < 40 && !me.shieldActive && cd('shield') === 0) {
    return { type: 'shield' };
  }

  const blocked = new Set(state.map.obstacles.map(([x, y]) => x + ',' + y));
  const step = (dx, dy) => {
    if (dx === 0 && dy === 0) return null;
    const x = me.x + dx, y = me.y + dy;
    if (x < 0 || y < 0 || x >= state.map.width || y >= state.map.height) return null;
    if (blocked.has(x + ',' + y)) return null;
    return { type: 'move', x, y };
  };
  const dx = Math.sign(foe.x - me.x);
  const dy = Math.sign(foe.y - me.y);
  if (dx === 0 && dy === 0) return { type: 'idle' };
  const go = Math.abs(foe.y - me.y) > Math.abs(foe.x - me.x)
    ? (step(0, dy) || step(dx, 0))
    : (step(dx, 0) || step(0, dy));
  if (go) return go;
  const side = me.y > 0 ? -1 : 1;
  return step(0, side) || step(0, -side) || { type: 'idle' };
}`;

const TURTLE = `// 先举盾再换血：护盾吸收 20 点，冷却好了就补
function decide(state) {
  const me = state.you, foe = state.enemy;
  const cd = (id) => {
    const s = me.skills.find((k) => k.id === id);
    return s ? s.cooldownRemaining : 0;
  };
  const dist = Math.abs(me.x - foe.x) + Math.abs(me.y - foe.y);

  if (!me.shieldActive && cd('shield') === 0 && me.hp < 80) {
    return { type: 'shield' };
  }
  if (dist <= 2 && cd('basic_attack') === 0) return { type: 'attack' };
  if (dist <= 2 && cd('token_burst') === 0) return { type: 'skill', id: 'token_burst' };

  const blocked = new Set(state.map.obstacles.map(([x, y]) => x + ',' + y));
  const dx = Math.sign(foe.x - me.x);
  const dy = Math.sign(foe.y - me.y);
  const tries = Math.abs(dy) > Math.abs(dx)
    ? [[0, dy], [dx, 0], [dx, dy]]
    : [[dx, 0], [0, dy], [dx, dy]];
  for (const [sx, sy] of tries) {
    const x = me.x + sx, y = me.y + sy;
    if (x < 0 || y < 0 || x >= state.map.width || y >= state.map.height) continue;
    if (blocked.has(x + ',' + y)) continue;
    if (Math.abs(sx) + Math.abs(sy) !== 1) continue;
    return { type: 'move', x, y };
  }
  const side = me.y > 0 ? -1 : 1;
  for (const sy of [side, -side]) {
    const y = me.y + sy;
    if (y < 0 || y >= state.map.height) continue;
    if (blocked.has(me.x + ',' + y)) continue;
    return { type: 'move', x: me.x, y };
  }
  return { type: 'idle' };
}`;

const HUNTER = `// BFS 绕开障碍追人：贪心会被墙卡死，最短路不会（与 examples/sample-bot-node 同思路）
function decide(state) {
  const me = state.you, foe = state.enemy, map = state.map;
  const cd = (id) => {
    const s = me.skills.find((k) => k.id === id);
    return s ? s.cooldownRemaining : 0;
  };
  const dist = Math.abs(me.x - foe.x) + Math.abs(me.y - foe.y);
  if (dist <= 2) {
    if (cd('token_burst') === 0) return { type: 'skill', id: 'token_burst' };
    if (cd('basic_attack') === 0) return { type: 'attack' };
    // 贴脸时也要记得补盾：否则冷却间隙只会站着挨打
    if (!me.shieldActive && me.hp / me.maxHp < 0.5 && cd('shield') === 0) {
      return { type: 'shield' };
    }
    return { type: 'idle' };
  }
  if (me.hp / me.maxHp < 0.35 && !me.shieldActive && cd('shield') === 0) {
    return { type: 'shield' };
  }

  const obs = new Set(map.obstacles.map(([x, y]) => x + ',' + y));
  const prev = new Map([[(me.x) + ',' + (me.y), null]]);
  const queue = [{ x: me.x, y: me.y }];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    if (cur.x === foe.x && cur.y === foe.y) {
      let node = cur;
      let parent = prev.get(node.x + ',' + node.y);
      if (!parent) return { type: 'idle' };
      while (prev.get(parent.x + ',' + parent.y)) {
        node = parent;
        parent = prev.get(node.x + ',' + node.y);
      }
      return { type: 'move', x: node.x, y: node.y };
    }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cur.x + dx, ny = cur.y + dy;
      const key = nx + ',' + ny;
      if (nx < 0 || ny < 0 || nx >= map.width || ny >= map.height) continue;
      if (obs.has(key) && !(nx === foe.x && ny === foe.y)) continue;
      if (prev.has(key)) continue;
      prev.set(key, cur);
      queue.push({ x: nx, y: ny });
    }
  }
  return { type: 'idle' };
}`;

const RUSHER = `// 全力压上：只要有爆发就交，不做防守——用血量换节奏
function decide(state) {
  const me = state.you, foe = state.enemy;
  const cd = (id) => {
    const s = me.skills.find((k) => k.id === id);
    return s ? s.cooldownRemaining : 0;
  };
  const dist = Math.abs(me.x - foe.x) + Math.abs(me.y - foe.y);
  if (dist <= 2) {
    if (cd('token_burst') === 0) return { type: 'skill', id: 'token_burst' };
    if (cd('basic_attack') === 0) return { type: 'attack' };
    if (cd('dodge_roll') === 0) return { type: 'skill', id: 'dodge_roll' };
  }
  const blocked = new Set(state.map.obstacles.map(([x, y]) => x + ',' + y));
  const dx = Math.sign(foe.x - me.x), dy = Math.sign(foe.y - me.y);
  const order = Math.abs(foe.x - me.x) >= Math.abs(foe.y - me.y)
    ? [[dx, 0], [0, dy]]
    : [[0, dy], [dx, 0]];
  for (const [sx, sy] of order) {
    const x = me.x + sx, y = me.y + sy;
    if (!sx && !sy) continue;
    if (x < 0 || y < 0 || x >= state.map.width || y >= state.map.height) continue;
    if (blocked.has(x + ',' + y)) continue;
    return { type: 'move', x, y };
  }
  return { type: 'idle' };
}`;

const ZONER = `// 风筝流：始终维持 2 格距离打输出，被贴脸就后撤，血量过半才考虑补盾
function decide(state) {
  const me = state.you, foe = state.enemy;
  const cd = (id) => {
    const s = me.skills.find((k) => k.id === id);
    return s ? s.cooldownRemaining : 0;
  };
  const dx = foe.x - me.x, dy = foe.y - me.y;
  const dist = Math.abs(dx) + Math.abs(dy);

  if (dist <= 2 && cd('basic_attack') === 0) return { type: 'attack' };
  if (dist <= 2 && cd('token_burst') === 0) return { type: 'skill', id: 'token_burst' };
  if (me.hp / me.maxHp < 0.5 && !me.shieldActive && cd('shield') === 0) {
    return { type: 'shield' };
  }

  const blocked = new Set(state.map.obstacles.map(([x, y]) => x + ',' + y));
  const walk = (x, y) => x >= 0 && y >= 0 && x < state.map.width && y < state.map.height
    && !blocked.has(x + ',' + y);
  // 贴脸（dist 1）先退开；否则往 2 格处靠
  const want = dist < 2 ? -1 : 1;
  const stepX = Math.sign(dx) * want, stepY = Math.sign(dy) * want;
  const order = Math.abs(dy) >= Math.abs(dx)
    ? [[0, stepY], [stepX, 0]]
    : [[stepX, 0], [0, stepY]];
  for (const [sx, sy] of order) {
    if (!sx && !sy) continue;
    if (walk(me.x + sx, me.y + sy)) return { type: 'move', x: me.x + sx, y: me.y + sy };
  }
  // 退不开就往侧向绕（避免贴墙卡住）
  for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (walk(me.x + sx, me.y + sy)) return { type: 'move', x: me.x + sx, y: me.y + sy };
  }
  return { type: 'idle' };
}`;

const STRATEGIES = [
  {
    id: 'balanced',
    name: 'Balanced',
    nameZh: '均衡型',
    blurb: 'Chase, spend token_burst first, basic-attack in between, shield under 40 HP. The safest default.',
    blurbZh: '追击、优先放爆发、中间补普攻、40 血以下举盾。最稳的默认解。',
    code: BALANCED,
  },
  {
    id: 'hunter',
    name: 'BFS Hunter',
    nameZh: 'BFS 猎手',
    blurb: 'Same plan, but pathfinding goes around walls — greedy chasing gets stuck on maze maps.',
    blurbZh: '思路相同，但走 BFS 最短路绕墙——贪心追击在迷宫图会被卡住。',
    code: HUNTER,
  },
  {
    id: 'turtle',
    name: 'Turtle',
    nameZh: '先盾型',
    blurb: 'Shield before trading: spend 20 shield points instead of HP, then attack.',
    blurbZh: '先举盾再换血：用 20 点护盾顶伤害，然后反打。',
    code: TURTLE,
  },
  {
    id: 'zoner',
    name: 'Kiter',
    nameZh: '风筝流',
    blurb: 'Hold distance 2, poke, back off when the enemy closes in. Punishes melee-only bots.',
    blurbZh: '保持 2 格距离消耗，被贴脸就后撤。专治只会贴脸的 bot。',
    code: ZONER,
  },
  {
    id: 'rusher',
    name: 'Rusher',
    nameZh: '莽夫',
    blurb: 'All-in: burst on cooldown, never shields. Fast wins, fast losses.',
    blurbZh: '全力压上：冷却好就交爆发，从不防守。赢得快，输得也快。',
    code: RUSHER,
  },
];

function strategyById(id) {
  return STRATEGIES.find((s) => s.id === id) || null;
}

module.exports = {
  STRATEGIES, BALANCED, TURTLE, HUNTER, RUSHER, ZONER, strategyById,
};

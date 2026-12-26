'use strict';

/**
 * Token Wars MCP tools: let AI assistants (Claude, Cursor, VS Code Copilot, etc.)
 * discover the bot contract, write `decide(state)` policies, benchmark them on the
 * exact arena rules, and produce shareable browser duel / challenge links.
 */

const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { AI_MAPS } = require('../shared/arenaMaps');
const { STRATEGIES, strategyById } = require('../shared/strategyCatalog');
const { buildBotContract } = require('../shared/botContract');
const { buildDuelShareUrl, buildChallengeShareUrl } = require('../shared/duelShare');
const { encodePolicy } = require('../shared/policyLink');

const VERSION = require('../package.json').version;
const PUBLIC_ORIGIN = 'https://bscbai.github.io/token-wars';
const SANDBOX_URL = `${PUBLIC_ORIGIN}/sandbox.html`;
const MAX_CODE_LENGTH = 20000;
const DEFAULT_SIM_TIMEOUT_MS = 25000;

const strategyIds = STRATEGIES.map((s) => s.id);
const mapIds = Object.values(AI_MAPS).map((m) => m.id);

const TOOLS = [
  {
    name: 'get_bot_guide',
    description:
      'Get the Token Wars bot-writing guide: exact `function decide(state)` contract, legal actions/skills, rules (20 Hz, 500 ms decision deadline, >10 invalid actions or 3 timeouts lose), LLM prompt (EN/ZH), and reference strategies. Call this first before writing a bot.',
    inputSchema: {
      type: 'object',
      properties: {
        strategyId: {
          type: 'string',
          enum: strategyIds,
          description: 'Optional reference strategy id to include full source code for.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_maps',
    description: 'List the 5 Token Wars arena maps with ids, dimensions, obstacle counts, and spawn points.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'benchmark_policy',
    description:
      'Run N headless matches of your `decide(state)` policy against the built-in Gatekeeper AI using the real game rules and protocol validation. Returns win rate, invalid action reasons, timeouts, latency stats, and browser links. Runs in an isolated worker with a hard timeout.',
    inputSchema: {
      type: 'object',
      required: ['code'],
      properties: {
        code: {
          type: 'string',
          description: 'JavaScript source defining `function decide(state) { return action }`. Markdown code fences are stripped automatically.',
        },
        mapId: {
          type: 'string',
          enum: mapIds,
          description: 'Map id (default data_mine).',
        },
        count: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Number of matches to simulate (1-200, default 20).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'duel_policy',
    description:
      'Run spawn-balanced head-to-head matches between your policy and a reference strategy (default balanced). Returns W/L/D record, winRateA, invalid/timeout stats, and a one-click browser URL that auto-replays the duel visually.',
    inputSchema: {
      type: 'object',
      required: ['code'],
      properties: {
        code: {
          type: 'string',
          description: 'JavaScript source defining `function decide(state)`.',
        },
        opponentStrategyId: {
          type: 'string',
          enum: strategyIds,
          description: 'Reference opponent strategy id (default balanced).',
        },
        mapId: {
          type: 'string',
          enum: mapIds,
          description: 'Map id (default data_mine).',
        },
        count: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Total matches, split across both spawns (1-200, default 20).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_challenge_link',
    description:
      'Generate shareable browser links for a `decide(state)` policy: a one-way challenge link (visitors keep their own bot and auto-fight yours) and a sandbox URL that loads your code directly.',
    inputSchema: {
      type: 'object',
      required: ['code'],
      properties: {
        code: {
          type: 'string',
          description: 'JavaScript source defining `function decide(state)`.',
        },
        mapId: {
          type: 'string',
          enum: mapIds,
          description: 'Map id (default data_mine).',
        },
      },
      additionalProperties: false,
    },
  },
];

function stripCodeFences(code) {
  let s = String(code == null ? '' : code).trim();
  if (s.startsWith('```')) {
    s = s.replace(/^```[a-zA-Z0-9_-]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim();
  }
  return s;
}

function validatePolicyCode(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('`code` is required and must be a non-empty string defining decide(state).');
  }
  const cleaned = stripCodeFences(raw);
  if (cleaned.length > MAX_CODE_LENGTH) {
    throw new Error(`Policy code exceeds ${MAX_CODE_LENGTH} characters.`);
  }
  // Syntax-only compile in parent (never execute user top-level code here).
  // eslint-disable-next-line no-new-func
  new Function(cleaned);
  return cleaned;
}

function resolveMap(mapId) {
  if (mapId == null || mapId === '') return AI_MAPS.DATA_MINE;
  const needle = String(mapId).toLowerCase();
  const map = Object.values(AI_MAPS).find(
    (m) => m.id.toLowerCase() === needle || String(m.nameEn || '').toLowerCase() === needle,
  );
  if (!map) {
    throw new Error(`Unknown mapId "${mapId}". Valid map ids: ${mapIds.join(', ')}`);
  }
  return map;
}

function clampCount(count, fallback = 20) {
  if (count == null) return fallback;
  const n = Number(count);
  if (!Number.isFinite(n)) throw new Error('`count` must be an integer between 1 and 200.');
  return Math.max(1, Math.min(200, Math.trunc(n)));
}

function selfLoadUrl(cleanCode, mapId) {
  return `${SANDBOX_URL}?map=${encodeURIComponent(mapId)}#code=${encodePolicy(cleanCode)}`;
}

function runSimulationInWorker(payload, timeoutMs = DEFAULT_SIM_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'simWorker.js'), {
      workerData: payload,
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate().catch(() => {});
      reject(new Error(
        `Simulation timed out after ${timeoutMs} ms. Check for infinite loops (` +
        'while/for without exit) or policies that do heavy work every tick.',
      ));
    }, timeoutMs);

    worker.on('message', (msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      if (msg && msg.ok) resolve(msg.result);
      else reject(new Error((msg && msg.error) || 'Simulation failed'));
    });
    worker.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Simulation worker error: ${err.message}`));
    });
    worker.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`Simulation worker exited unexpectedly (code ${code}).`));
    });
  });
}

async function runTool(name, args = {}, options = {}) {
  const timeoutMs = options.timeoutMs || DEFAULT_SIM_TIMEOUT_MS;

  if (name === 'get_bot_guide') {
    const contract = buildBotContract({ origin: PUBLIC_ORIGIN });
    const strategies = STRATEGIES.map(({ id, name: sName, nameZh, blurb, blurbZh }) => ({
      id, name: sName, nameZh, blurb, blurbZh,
    }));
    const selected = args.strategyId ? strategyById(args.strategyId) : null;
    if (args.strategyId && !selected) {
      throw new Error(`Unknown strategyId "${args.strategyId}". Valid ids: ${strategyIds.join(', ')}`);
    }
    return {
      summary: 'Write `function decide(state)` returning one legal action object. Call benchmark_policy or duel_policy with the code to test it on real arena rules, then create_challenge_link to get a shareable URL.',
      contract,
      llmPrompt: {
        en: `Write a Token Wars bot policy as pure JavaScript defining function decide(state). Return ONLY code (or explain briefly then give a single js code block). Legal actions: {type:'move',x,y} (one orthogonal step, in bounds, not into obstacles), {type:'attack'} (Manhattan distance <=2), {type:'skill',id:'token_burst'|'dodge_roll'} (respect cooldowns in state.you.skills), {type:'shield'} (only when !state.you.shieldActive and off cooldown), {type:'idle'}. State fields: state.you {x,y,hp,maxHp,shield,shieldActive,skills:[{id,cooldownRemaining}]}, state.enemy {x,y,hp,maxHp}, state.map {width,height,obstacles:[[x,y]]}. Rules: 500ms decision deadline, 3 consecutive timeouts or >10 invalid actions lose. Use BFS or obstacle-aware stepping so you do not get stuck on walls.`,
        zh: '编写 Token Wars 的 JavaScript 策略 `function decide(state)`，返回合法动作对象：move（上下左右一格、不出界、不撞障碍）、attack（曼哈顿距离<=2）、skill（id 为 token_burst 或 dodge_roll，需冷却为 0）、shield（未开盾且冷却为 0 时）、idle。常用状态：state.you（含 skills[{id,cooldownRemaining}]）、state.enemy、state.map.obstacles。注意 500ms 决策超时与非法动作判负（>10 次或连续 3 次超时直接输）。建议用 BFS 或绕障移动避免卡墙。',
      },
      strategies,
      ...(selected ? { exampleStrategy: { id: selected.id, name: selected.name, code: selected.code } } : {}),
      sandbox: SANDBOX_URL,
    };
  }

  if (name === 'list_maps') {
    return {
      maps: Object.values(AI_MAPS).map((m) => ({
        id: m.id,
        name: m.name,
        nameEn: m.nameEn,
        width: m.width,
        height: m.height,
        obstacleCount: Array.isArray(m.obstacles) ? m.obstacles.length : 0,
        spawnA: m.spawnA,
        spawnB: m.spawnB,
        weightMods: m.weightMods,
      })),
    };
  }

  if (name === 'benchmark_policy') {
    const code = validatePolicyCode(args.code);
    const map = resolveMap(args.mapId);
    const count = clampCount(args.count, 20);
    const result = await runSimulationInWorker(
      { mode: 'benchmark', policyCode: code, mapId: map.id, count },
      timeoutMs,
    );
    return {
      ...result,
      summary: `${result.wins}W-${result.losses}L-${result.draws}D vs Gatekeeper on ${map.nameEn} (${result.winRate}% win rate across ${result.matches} matches; invalid=${result.invalid}, timeouts=${result.timeouts}).`,
      links: {
        sandboxLoadUrl: selfLoadUrl(code, map.id),
        oneWayChallengeUrl: buildChallengeShareUrl(SANDBOX_URL, code, map.id),
      },
    };
  }

  if (name === 'duel_policy') {
    const code = validatePolicyCode(args.code);
    const opponentId = args.opponentStrategyId || 'balanced';
    const opponent = strategyById(opponentId);
    if (!opponent) {
      throw new Error(`Unknown opponentStrategyId "${opponentId}". Valid ids: ${strategyIds.join(', ')}`);
    }
    const map = resolveMap(args.mapId);
    const count = clampCount(args.count, 20);
    const result = await runSimulationInWorker(
      {
        mode: 'duel',
        policyCode: code,
        opponentCode: opponent.code,
        mapId: map.id,
        count,
      },
      timeoutMs,
    );
    delete result.opponentPolicyCode;
    return {
      ...result,
      opponentStrategy: { id: opponent.id, name: opponent.name },
      summary: `Your bot ${result.aWins}W-${result.bWins}L-${result.draws}D (${result.winRateA}% win rate) vs ${opponent.name} over ${result.matches} spawn-balanced matches on ${map.nameEn}.`,
      links: {
        duelReplayUrl: buildDuelShareUrl(SANDBOX_URL, code, opponent.code, map.id),
        oneWayChallengeUrl: buildChallengeShareUrl(SANDBOX_URL, code, map.id),
        sandboxLoadUrl: selfLoadUrl(code, map.id),
      },
    };
  }

  if (name === 'create_challenge_link') {
    const code = validatePolicyCode(args.code);
    const map = resolveMap(args.mapId);
    return {
      mapId: map.id,
      challengeUrl: buildChallengeShareUrl(SANDBOX_URL, code, map.id),
      sandboxLoadUrl: selfLoadUrl(code, map.id),
      hint: 'Share challengeUrl: recipients keep their own bot in the sandbox and auto-run matches against yours. Share sandboxLoadUrl to let someone edit your policy directly.',
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

module.exports = { TOOLS, runTool, stripCodeFences, runSimulationInWorker, PUBLIC_ORIGIN, VERSION };

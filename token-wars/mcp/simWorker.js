'use strict';

/**
 * Isolated worker for MCP policy simulations so untrusted policies can run without
 * blocking the HTTP / stdio event loop. Terminated hard by the parent on timeout.
 */

const { parentPort, workerData } = require('node:worker_threads');
const {
  simulateMatches,
  simulateMatchesBetweenBalanced,
} = require('../server/game/agentSimulator');
const { AI_MAPS } = require('../shared/arenaMaps');

function compilePolicy(code) {
  const fn = new Function(`${code}\n;return (typeof decide === 'function') ? decide : null;`)();
  if (typeof fn !== 'function') {
    throw new Error('Policy code must define `function decide(state) { ... }`');
  }
  return fn;
}

function main() {
  const { policyCode, opponentCode, mapId, count } = workerData;
  const map = Object.values(AI_MAPS).find((m) => m.id === mapId) || AI_MAPS.DATA_MINE;
  const policy = compilePolicy(policyCode);
  if (workerData.mode === 'duel') {
    const opponent = compilePolicy(opponentCode);
    const summary = simulateMatchesBetweenBalanced(policy, opponent, { map, count });
    return { mode: 'duel', mapId: map.id, opponentPolicyCode: opponentCode, ...summary };
  }
  const summary = simulateMatches(policy, { map, count });
  return { mode: 'benchmark', mapId: map.id, opponent: 'BuiltinBrain (house gatekeeper)', ...summary };
}

try {
  parentPort.postMessage({ ok: true, result: main() });
} catch (err) {
  parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
}

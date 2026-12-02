'use strict';

const RUNS_KEY = 'tw-sandbox-runs-v1';
const MAX_RUNS = 12;
const MAX_CODE_CHARS = 200000;

function isCount(value) {
  return Number.isInteger(value) && value >= 0;
}

function validStats(stats) {
  return stats && isCount(stats.matches) && stats.matches > 0 && stats.matches <= 200
    && isCount(stats.wins) && isCount(stats.losses) && isCount(stats.draws)
    && stats.wins + stats.losses + stats.draws === stats.matches
    && isCount(stats.invalid) && isCount(stats.timeouts)
    && Number.isFinite(stats.avgTicks) && stats.avgTicks >= 0
    && Number.isFinite(stats.avgDecisionMs) && stats.avgDecisionMs >= 0
    && stats.winRate === Math.round((stats.wins / stats.matches) * 100);
}

function validRun(run, mapIds) {
  return run && typeof run.id === 'string' && run.id.length > 0 && run.id.length <= 80
    && Number.isFinite(run.savedAt) && run.savedAt >= 0 && run.savedAt <= 8640000000000000
    && typeof run.code === 'string'
    && run.code.length <= MAX_CODE_CHARS && mapIds.includes(run.mapId)
    && validStats(run.stats);
}

function readRuns(storage, mapIds) {
  try {
    const runs = JSON.parse(storage.getItem(RUNS_KEY) || '[]');
    if (!Array.isArray(runs)) return [];
    return runs.filter((run) => validRun(run, mapIds)).slice(0, MAX_RUNS);
  } catch {
    return [];
  }
}

function saveRuns(storage, runs, mapIds) {
  if (!Array.isArray(runs) || runs.length > MAX_RUNS || !runs.every((run) => validRun(run, mapIds))) return false;
  try {
    storage.setItem(RUNS_KEY, JSON.stringify(runs));
    return true;
  } catch {
    return false;
  }
}

function recordRun(storage, run, mapIds) {
  const current = readRuns(storage, mapIds);
  const savedAt = Number.isFinite(run && run.savedAt) ? run.savedAt : Date.now();
  const id = run && typeof run.id === 'string' && run.id ? run.id : `${savedAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const next = [{ ...run, id, savedAt }, ...current].slice(0, MAX_RUNS);
  if (!next.every((entry) => validRun(entry, mapIds))) return { runs: current, saved: false };
  const saved = saveRuns(storage, next, mapIds);
  return { runs: saved ? next : current, saved };
}

function removeRun(storage, id, mapIds) {
  const current = readRuns(storage, mapIds);
  const next = current.filter((run) => run.id !== id);
  if (next.length === current.length) return { runs: current, saved: true };
  const saved = saveRuns(storage, next, mapIds);
  return { runs: saved ? next : current, saved };
}

module.exports = { RUNS_KEY, MAX_RUNS, readRuns, saveRuns, recordRun, removeRun };

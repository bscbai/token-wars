'use strict';

const { RUNS_KEY, MAX_RUNS, readRuns, saveRuns, recordRun, removeRun } = require('../shared/sandboxRuns');

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, value),
  };
}

function run(overrides = {}) {
  return {
    code: 'function decide(state) { return { type: "attack" }; }',
    mapId: 'data_mine',
    stats: { matches: 50, wins: 30, losses: 18, draws: 2, winRate: 60, invalid: 4, timeouts: 1, avgTicks: 120, avgDecisionMs: 0.02 },
    ...overrides,
  };
}

describe('沙盒模拟历史', () => {
  const mapIds = ['data_mine', 'cache_maze'];

  it('保存代码、地图和战绩，最新记录排在最前', () => {
    const storage = memoryStorage();
    const first = recordRun(storage, run({ savedAt: 1000 }), mapIds);
    const second = recordRun(storage, run({ savedAt: 2000, code: 'new code' }), mapIds);
    expect(first.saved).toBe(true);
    expect(second.runs).toHaveLength(2);
    expect(second.runs[0].code).toBe('new code');
    expect(second.runs[0].savedAt).toBe(2000);
    expect(second.runs[0].id).toBeTruthy();
    expect(readRuns(storage, mapIds)).toEqual(second.runs);
  });

  it('最多保留十二条历史', () => {
    const storage = memoryStorage();
    for (let i = 0; i < MAX_RUNS + 3; i++) recordRun(storage, run({ savedAt: i + 1 }), mapIds);
    const runs = readRuns(storage, mapIds);
    expect(runs).toHaveLength(MAX_RUNS);
    expect(runs[0].savedAt).toBe(MAX_RUNS + 3);
    expect(runs[MAX_RUNS - 1].savedAt).toBe(4);
  });

  it('按 id 删除记录并保留其他版本', () => {
    const storage = memoryStorage();
    const { runs } = recordRun(storage, run(), mapIds);
    const result = removeRun(storage, runs[0].id, mapIds);
    expect(result).toEqual({ runs: [], saved: true });
    expect(readRuns(storage, mapIds)).toEqual([]);
    expect(removeRun(storage, 'missing', mapIds).saved).toBe(true);
  });

  it('忽略损坏 JSON、非数组和无效地图', () => {
    const storage = memoryStorage();
    storage.setItem(RUNS_KEY, '{broken');
    expect(readRuns(storage, mapIds)).toEqual([]);
    storage.setItem(RUNS_KEY, '{}');
    expect(readRuns(storage, mapIds)).toEqual([]);
    storage.setItem(RUNS_KEY, JSON.stringify([run({ mapId: 'missing' })]));
    expect(readRuns(storage, mapIds)).toEqual([]);
  });

  it('过滤无效代码和互相矛盾的战绩', () => {
    const storage = memoryStorage();
    const stats = run().stats;
    storage.setItem(RUNS_KEY, JSON.stringify([
      run({ code: 42 }),
      run({ code: 'x'.repeat(200001) }),
      run({ stats: { ...stats, wins: 31 } }),
      run({ stats: { ...stats, winRate: 61 } }),
      run({ stats: { ...stats, invalid: -1 } }),
      run({ savedAt: -1 }),
      run({ savedAt: 8640000000000001 }),
    ]));
    expect(readRuns(storage, mapIds)).toEqual([]);
  });

  it('写入失败时保留内存中的旧历史并返回 false', () => {
    const storage = memoryStorage();
    const current = recordRun(storage, run(), mapIds).runs;
    const blocked = { getItem: storage.getItem, setItem: () => { throw new Error('quota'); } };
    expect(recordRun(blocked, run({ code: 'changed' }), mapIds)).toEqual({ runs: current, saved: false });
    expect(saveRuns(blocked, [], mapIds)).toBe(false);
  });

  it('拒绝无效历史数组，清空历史可以持久化', () => {
    const storage = memoryStorage();
    expect(saveRuns(storage, [run({ stats: {} })], mapIds)).toBe(false);
    expect(saveRuns(storage, [], mapIds)).toBe(true);
    expect(readRuns(storage, mapIds)).toEqual([]);
  });
});

'use strict';

const { DRAFT_KEY, readDraft, writeDraft } = require('../shared/sandboxDraft');

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, value),
  };
}

describe('沙盒本地草稿', () => {
  const mapIds = ['data_mine', 'cache_maze'];

  it('保存并恢复代码、地图和时间戳', () => {
    const storage = memoryStorage();
    expect(writeDraft(storage, { code: 'function decide(state) {}', mapId: 'cache_maze' }, mapIds)).toBe(true);
    const draft = readDraft(storage, mapIds);
    expect(draft.code).toBe('function decide(state) {}');
    expect(draft.mapId).toBe('cache_maze');
    expect(Number.isFinite(draft.savedAt)).toBe(true);
    expect(storage.getItem(DRAFT_KEY)).toContain('cache_maze');
  });

  it('忽略损坏的 JSON 和无效地图', () => {
    const storage = memoryStorage();
    storage.setItem(DRAFT_KEY, '{broken');
    expect(readDraft(storage, mapIds)).toBeNull();
    storage.setItem(DRAFT_KEY, JSON.stringify({ code: 'x', mapId: 'missing', savedAt: Date.now() }));
    expect(readDraft(storage, mapIds)).toBeNull();
  });

  it('拒绝无效草稿并标记存储失败', () => {
    const storage = memoryStorage();
    expect(writeDraft(storage, { code: 42, mapId: 'data_mine' }, mapIds)).toBe(false);
    expect(writeDraft(storage, { code: 'x', mapId: 'missing' }, mapIds)).toBe(false);
    const blocked = { setItem: () => { throw new Error('quota'); } };
    expect(writeDraft(blocked, { code: 'x', mapId: 'data_mine' }, mapIds)).toBe(false);
  });
});

/**
 * JSON 存储驱动（Node 20 兼容层）
 *
 * 关注点：与 node:sqlite 驱动相同的 Store 行为（write-through / dirty /
 * 迁移导入 / 对局归档 / 修剪），以及 ':memory:' 不落盘、损坏存档按空库恢复。
 */

const path = require('path');
const os = require('os');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { Store, getStore, closeStore } = require('../server/data/Store');
const { JsonDatabase } = require('../server/data/jsonDatabase');
const Player = require('../server/models/Player');

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-json-'));
  return { dir, dbPath: path.join(dir, 'p.db') };
}

function readPlayerJson(dbPath, id) {
  const raw = JSON.parse(fs.readFileSync(`${dbPath}.json`, 'utf8'));
  const row = raw.players.find((r) => r.id === id);
  return row ? JSON.parse(row.data) : null;
}

describe('Store with the JSON driver', () => {
  let store, ctx;

  beforeEach(() => {
    ctx = tmpDb();
    store = new Store(ctx.dbPath, { migrate: false, driver: 'json' });
  });

  afterEach(() => {
    store.close();
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  });

  it('write-through 立即落盘，未 dirty 的玩家不写', () => {
    const a = new Player('alice');
    const b = new Player('bob');
    store.addPlayer(a);
    store.addPlayer(b);
    expect(store.dirty.size).toBe(0);

    a.credits = 777;
    b.credits = 888;
    store.markDirty(a);
    expect(store.flushDirty()).toBe(1);
    expect(store.dirty.size).toBe(0);

    expect(readPlayerJson(ctx.dbPath, a.id).credits).toBe(777);
    expect(readPlayerJson(ctx.dbPath, b.id).credits).not.toBe(888);
  });

  it('persist / savePlayer / save 全量刷新', () => {
    const p = new Player('carol');
    store.addPlayer(p);
    p.unstableTokens = 42;
    expect(store.persist(p)).toBe(true);
    expect(readPlayerJson(ctx.dbPath, p.id).unstableTokens).toBe(42);

    const a = new Player('gina');
    const b = new Player('hank');
    store.addPlayer(a);
    store.addPlayer(b);
    a.credits = 11;
    b.credits = 22;
    store.markDirty(a);
    expect(store.save()).toBe(3); // carol + gina + hank
    expect(store.dirty.size).toBe(0);
    expect(readPlayerJson(ctx.dbPath, b.id).credits).toBe(22);
  });

  it('重启后 load() 恢复玩家与用户名索引', () => {
    const p = new Player('dave');
    p.credits = 500;
    store.addPlayer(p);
    store.close();

    const reopened = new Store(ctx.dbPath, { migrate: false, driver: 'json' });
    reopened.load();
    const back = reopened.getPlayerByUsername('dave');
    expect(back).not.toBeNull();
    expect(back.credits).toBe(500);
    reopened.close();
  });

  it('对局归档：保存、按时间倒序读回、修剪到最新 keep 行', () => {
    for (let i = 0; i < 12; i++) {
      store.saveMatch({ id: `m${i}`, saved: i + 1, data: { i } }); // saved 不会为 0（Store 会兜底 Date.now()）
    }
    const matches = store.loadMatches(5);
    expect(matches).toHaveLength(5);
    expect(matches[0].id).toBe('m11');
    expect(matches[4].id).toBe('m7');

    const removed = store.pruneMatches(10);
    expect(removed).toBe(2);
    expect(store.loadMatches(100)).toHaveLength(10);
  });

  it(':memory: 不产生文件，getStore 测试默认仍走内存', () => {
    const mem = new Store(':memory:', { migrate: false, driver: 'json' });
    mem.addPlayer(new Player('mem'));
    expect(mem.loadMatches(5)).toEqual([]);
    mem.close();

    closeStore();
    const s = getStore(); // NODE_ENV=test → :memory:
    expect(s.dbPath).toBe(':memory:');
    expect(s.isOpen).toBe(true);
    closeStore();
  });

  it('损坏的存档按空库处理，不抛错', () => {
    fs.writeFileSync(`${ctx.dbPath}.json`, '{not json');
    const reopened = new Store(ctx.dbPath, { migrate: false, driver: 'json' });
    reopened.load();
    expect(reopened.players.size).toBe(0);
    reopened.close();
  });
});

describe('JsonDatabase driver selection', () => {
  it('node:sqlite 不存在时（Node 20）自动回退到 JSON 驱动', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-fallback-'));
    const preload = path.join(dir, 'no-sqlite.cjs');
    const storePath = require.resolve('../server/data/Store');
    const jsonPath = require.resolve('../server/data/jsonDatabase');
    // 模拟 Node 20：内置模块 node:sqlite 不存在 → require 抛 MODULE_NOT_FOUND
    fs.writeFileSync(preload, [
      "const Module = require('module');",
      'const load = Module._load;',
      'Module._load = function (request, ...rest) {',
      "  if (request === 'node:sqlite') {",
      '    const err = new Error("Cannot find module \'node:sqlite\'");',
      "    err.code = 'MODULE_NOT_FOUND';",
      '    throw err;',
      '  }',
      '  return load.call(this, request, ...rest);',
      '};',
      `const { Store } = require(${JSON.stringify(storePath)});`,
      `const { JsonDatabase } = require(${JSON.stringify(jsonPath)});`,
      "const s = new Store(':memory:', { migrate: false });",
      'const payload = JSON.stringify({',
      '  driver: s.db.constructor.name,',
      '  isJson: s.db instanceof JsonDatabase,',
      '});',
      's.close();',
      "process.stdout.write('__RESULT__' + payload + '\\n');",
    ].join('\n'));

    const env = { ...process.env };
    delete env.TW_STORE_DRIVER;
    const out = execFileSync(process.execPath, ['--require', preload, '-e', '0'], {
      encoding: 'utf8',
      env,
    });
    const marker = out.lastIndexOf('__RESULT__');
    expect(marker).toBeGreaterThanOrEqual(0);
    const resultLine = out.slice(marker + '__RESULT__'.length).split(/\r?\n/, 1)[0];
    const parsed = JSON.parse(resultLine);
    expect(parsed.driver).toBe('JsonDatabase');
    expect(parsed.isJson).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('TW_STORE_DRIVER=json 强制 Store 使用 JSON 驱动', () => {
    process.env.TW_STORE_DRIVER = 'json';
    try {
      const modPath = require.resolve('../server/data/Store');
      delete require.cache[modPath];
      delete require.cache[require.resolve('../server/data/jsonDatabase')];
      const mod = require('../server/data/Store');
      const ctx = tmpDb();
      const s = new mod.Store(ctx.dbPath, { migrate: false });
      s.addPlayer(new Player('forced'));
      expect(s.db.constructor.name).toBe('JsonDatabase');
      s.close();
      fs.rmSync(ctx.dir, { recursive: true, force: true });
    } finally {
      delete process.env.TW_STORE_DRIVER;
      delete require.cache[require.resolve('../server/data/Store')];
    }
  });

  it('不支持的 SQL 抛出可诊断错误', () => {
    const ctx = tmpDb();
    const db = new JsonDatabase(ctx.dbPath);
    expect(() => db.prepare('SELECT * FROM nosuch').all()).toThrow(/unsupported statement/);
    expect(() => db.exec('DROP TABLE players')).toThrow(/unsupported exec/);
    db.close();
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  });
});

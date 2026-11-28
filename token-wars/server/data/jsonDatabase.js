/**
 * JsonDatabase — node:sqlite DatabaseSync 的纯 JS 替身（Node 20 兼容）
 *
 * 目的：node:sqlite 需要 Node ≥ 22.5，很多托管平台（Fly/Railway/容器镜像）
 * 还在 Node 20。这里用 JSON 文件实现 Store 用到的极小 SQL 子集，接口对齐：
 *   new DatabaseSync(path) · db.exec(sql) · db.prepare(sql).run/get/all()
 *   db.isOpen · db.close()
 * 覆盖的语句（Store.js 全部用到的）：
 *   PRAGMA / BEGIN / COMMIT / ROLLBACK（no-op）
 *   CREATE TABLE IF NOT EXISTS players|ai_matches
 *   INSERT INTO players ... ON CONFLICT(id) DO UPDATE（upsert）
 *   INSERT OR IGNORE INTO players ...（迁移导入）
 *   SELECT COUNT(*) AS c FROM players
 *   SELECT data FROM players
 *   INSERT INTO ai_matches ... ON CONFLICT(id) DO UPDATE
 *   SELECT data FROM ai_matches ORDER BY saved DESC, rowid DESC LIMIT ?
 *   DELETE FROM ai_matches WHERE id NOT IN (SELECT id ... LIMIT ?)
 * 每次mutation 同步落盘（tmp+rename 原子替换）；':memory:' 只留在内存。
 * 数据规模是演示级（玩家数 < 1k，对局归档 ≤ 1000 行），整文件重写足够快。
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TABLES = ['players', 'ai_matches'];

function matches(sql, re) {
  return re.exec(sql.replace(/\s+/g, ' ').trim());
}

class JsonDatabase {
  constructor(filePath) {
    this.path = filePath;
    this.isOpen = true;
    this._inMemory = filePath === ':memory:';
    this._file = this._inMemory ? null : `${filePath}.json`;
    this._data = {};
    for (const t of TABLES) this._data[t] = [];
    this._rowid = 0;
    this._load();
  }

  _load() {
    if (this._inMemory || !fs.existsSync(this._file)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this._file, 'utf8'));
      for (const t of TABLES) {
        if (Array.isArray(parsed[t])) this._data[t] = parsed[t];
      }
      this._rowid = parsed.rowid || this._data.players.length + this._data.ai_matches.length;
    } catch (_err) {
      // 损坏的存档按空库处理——重启不丢服务可用性
    }
  }

  _flush() {
    if (this._inMemory) return;
    const dir = path.dirname(this._file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this._file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ rowid: this._rowid, ...this._data }));
    fs.renameSync(tmp, this._file);
  }

  _find(table, id) {
    return this._data[table].find((row) => row.id === id);
  }

  _upsert(table, row) {
    const existing = this._find(table, row.id);
    if (existing) {
      Object.assign(existing, row);
      existing.rowid = existing.rowid; // 保持原插入序
    } else {
      row.rowid = ++this._rowid;
      this._data[table].push(row);
    }
    this._flush();
  }

  _insertIgnore(table, row) {
    if (!this._find(table, row.id)) this._upsert(table, row);
  }

  prepare(sql) {
    const norm = () => sql.replace(/\s+/g, ' ').trim();
    let m;

    // players upsert（列序固定：id, username, password_hash, data, created_at, last_login_at）
    if (norm().startsWith('INSERT INTO players')) {
      const ignore = norm().includes('INSERT OR IGNORE');
      return {
        run: (id, username, passwordHash, data, createdAt, lastLoginAt) => {
          const row = {
            id, username, password_hash: passwordHash, data,
            created_at: createdAt, last_login_at: lastLoginAt,
          };
          if (ignore) this._insertIgnore('players', row);
          else this._upsert('players', row);
          return { changes: 1 };
        },
        get: () => undefined,
        all: () => [],
      };
    }

    // ai_matches upsert（列序：id, data, saved）
    if (norm().startsWith('INSERT INTO ai_matches')) {
      return {
        run: (id, data, saved) => {
          this._upsert('ai_matches', { id, data, saved });
          return { changes: 1 };
        },
        get: () => undefined,
        all: () => [],
      };
    }

    if (norm() === 'SELECT COUNT(*) AS c FROM players') {
      return {
        get: () => ({ c: this._data.players.length }),
        all: () => [],
        run: () => ({ changes: 0 }),
      };
    }

    if (norm() === 'SELECT data FROM players') {
      return {
        all: () => this._data.players.map((r) => ({ data: r.data })),
        get: () => this._data.players[0] ? { data: this._data.players[0].data } : undefined,
        run: () => ({ changes: 0 }),
      };
    }

    if ((m = matches(sql, /^SELECT data FROM ai_matches ORDER BY saved DESC, rowid DESC LIMIT \?$/))) {
      return {
        all: (limit) => this._data.ai_matches
          .slice()
          .sort((a, b) => (b.saved - a.saved) || (b.rowid - a.rowid))
          .slice(0, limit)
          .map((r) => ({ data: r.data })),
        get: () => undefined,
        run: () => ({ changes: 0 }),
      };
    }

    if ((m = matches(sql, /^DELETE FROM ai_matches WHERE id NOT IN \(SELECT id FROM ai_matches ORDER BY saved DESC, rowid DESC LIMIT \?\)$/))) {
      return {
        run: (keep) => {
          const keepSet = new Set(this._data.ai_matches
            .slice()
            .sort((a, b) => (b.saved - a.saved) || (b.rowid - a.rowid))
            .slice(0, keep)
            .map((r) => r.id));
          const before = this._data.ai_matches.length;
          this._data.ai_matches = this._data.ai_matches.filter((r) => keepSet.has(r.id));
          const removed = before - this._data.ai_matches.length;
          if (removed > 0) this._flush();
          return { changes: removed };
        },
        get: () => undefined,
        all: () => [],
      };
    }

    if (norm() === 'SELECT data FROM players WHERE id = ?') {
      return {
        get: (id) => {
          const row = this._find('players', id);
          return row ? { data: row.data } : undefined;
        },
        all: () => [],
        run: () => ({ changes: 0 }),
      };
    }

    throw new Error(`JsonDatabase: unsupported statement: ${norm().slice(0, 120)}`);
  }

  exec(sql) {
    const trimmed = sql.replace(/\s+/g, ' ').trim();
    if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') return;
    if (trimmed.startsWith('PRAGMA')) return;
    if (/^CREATE TABLE IF NOT EXISTS/.test(trimmed)) return; // 表结构由 prepare 分发隐式支持
    throw new Error(`JsonDatabase: unsupported exec: ${trimmed.slice(0, 120)}`);
  }

  close() {
    if (!this.isOpen) return;
    this._flush();
    this.isOpen = false;
  }
}

module.exports = { JsonDatabase };

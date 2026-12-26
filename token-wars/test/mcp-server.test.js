'use strict';

const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { TOOLS, runTool, stripCodeFences } = require('../mcp/tools');
const { createMcpHandler } = require('../mcp/protocol');
const { createMcpHttpServer } = require('../mcp/httpServer');

const SIMPLE_BOT = `function decide(state) {
  const me = state.you, foe = state.enemy;
  const dist = Math.abs(me.x - foe.x) + Math.abs(me.y - foe.y);
  if (dist <= 2) return { type: 'attack' };
  const dx = Math.sign(foe.x - me.x);
  if (dx !== 0) return { type: 'move', x: me.x + dx, y: me.y };
  return { type: 'idle' };
}`;

function httpRequest(port, { method = 'POST', path: p = '/mcp', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: p,
      headers: {
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { json = raw; }
        resolve({ status: res.statusCode, headers: res.headers, body: json });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

describe('Token Wars MCP server', () => {
  test('TOOLS expose 5 well-formed tools with JSON schemas', () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      'get_bot_guide', 'list_maps', 'benchmark_policy', 'duel_policy', 'create_challenge_link',
    ]);
    for (const t of TOOLS) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.inputSchema.type).toBe('object');
    }
  });

  test('stripCodeFences removes markdown wrappers', () => {
    expect(stripCodeFences('```js\nfunction decide(){}\n```')).toBe('function decide(){}');
    expect(stripCodeFences('  function decide(){}  ')).toBe('function decide(){}');
  });

  test('get_bot_guide and list_maps return contract and 5 maps', async () => {
    const guide = await runTool('get_bot_guide', { strategyId: 'hunter' });
    expect(guide.contract.policySignature).toContain('decide(state)');
    expect(guide.strategies).toHaveLength(5);
    expect(guide.exampleStrategy.id).toBe('hunter');
    expect(guide.exampleStrategy.code).toContain('function decide');

    const maps = await runTool('list_maps', {});
    expect(maps.maps).toHaveLength(5);
    expect(maps.maps[0].id).toBe('data_mine');
  });

  test('benchmark_policy runs real simulation and returns links', async () => {
    const res = await runTool('benchmark_policy', { code: SIMPLE_BOT, count: 3, mapId: 'data_mine' }, { timeoutMs: 15000 });
    expect(res.mode).toBe('benchmark');
    expect(res.matches).toBe(3);
    expect(res.wins + res.losses + res.draws).toBe(3);
    expect(res.mapId).toBe('data_mine');
    expect(res.links.oneWayChallengeUrl).toContain('#vs=');
    expect(res.links.oneWayChallengeUrl).toContain('chal=1');
  });

  test('duel_policy runs spawn-balanced duel with shareable replay URL', async () => {
    const res = await runTool('duel_policy', {
      code: '```js\n' + SIMPLE_BOT + '\n```', opponentStrategyId: 'rusher', count: 4, mapId: 'cache_maze',
    }, { timeoutMs: 15000 });
    expect(res.mode).toBe('duel');
    expect(res.matches).toBe(4);
    expect(res.aWins + res.bWins + res.draws).toBe(4);
    expect(res.opponentStrategy.id).toBe('rusher');
    expect(res.links.duelReplayUrl).toContain('duel=1');
    expect(res.links.duelReplayUrl).toContain('map=cache_maze');
  });

  test('invalid map, missing code, syntax error and unknown tool surface cleanly as isError', async () => {
    const handler = createMcpHandler();
    const badMap = await handler.handleMessage({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'benchmark_policy', arguments: { code: SIMPLE_BOT, mapId: 'nope' } },
    });
    expect(badMap.result.isError).toBe(true);
    expect(badMap.result.content[0].text).toContain('Valid map ids');

    const badCode = await handler.handleMessage({
      jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'benchmark_policy', arguments: { code: 'function {' } },
    });
    expect(badCode.result.isError).toBe(true);

    const unknownTool = await handler.handleMessage({
      jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'not_a_tool', arguments: {} },
    });
    expect(unknownTool.result.isError).toBe(true);

    const unknownMethod = await handler.handleMessage({ jsonrpc: '2.0', id: 4, method: 'resources/list' });
    expect(unknownMethod.error.code).toBe(-32601);
  });

  test('infinite loop in policy is killed by worker timeout without blocking server', async () => {
    const started = Date.now();
    await expect(runTool('benchmark_policy', {
      code: 'function decide(state) { while (true) {} return { type: "idle" }; }', count: 1,
    }, { timeoutMs: 1500 })).rejects.toThrow(/timed out/i);
    expect(Date.now() - started).toBeLessThan(6000);

    // Event loop remains responsive right after terminating the runaway worker
    const maps = await runTool('list_maps', {});
    expect(maps.maps).toHaveLength(5);
  }, 15000);

  test('HTTP transport handles lifecycle, tools, CORS, notifications and errors', async () => {
    const server = createMcpHttpServer();
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    try {
      const health = await httpRequest(port, { method: 'GET', path: '/health' });
      expect(health.status).toBe(200);
      expect(health.body.ok).toBe(true);
      expect(health.headers['access-control-allow-origin']).toBe('*');

      const options = await httpRequest(port, { method: 'OPTIONS', path: '/mcp' });
      expect(options.status).toBe(204);

      const getMcp = await httpRequest(port, { method: 'GET', path: '/mcp' });
      expect(getMcp.status).toBe(405);
      expect(getMcp.headers.allow).toBe('POST');

      const init = await httpRequest(port, {
        body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
      });
      expect(init.status).toBe(200);
      expect(init.body.result.serverInfo.name).toBe('token-wars-mcp');
      expect(init.body.result.capabilities.tools).toBeTruthy();

      const notif = await httpRequest(port, { body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
      expect(notif.status).toBe(202);
      expect(notif.body).toBeNull();

      const list = await httpRequest(port, { body: { jsonrpc: '2.0', id: 2, method: 'tools/list' } });
      expect(list.body.result.tools).toHaveLength(5);

      const call = await httpRequest(port, {
        body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_challenge_link', arguments: { code: SIMPLE_BOT } } },
      });
      expect(call.body.result.isError).toBe(false);
      expect(call.body.result.structuredContent.challengeUrl).toContain('chal=1');
      expect(call.body.result.content[0].type).toBe('text');

      const badJson = await httpRequest(port, { body: '{not json' });
      expect(badJson.status).toBe(400);
      expect(badJson.body.error.code).toBe(-32700);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  test('stdio transport performs real JSON-RPC handshake and tool call via child process', async () => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'stdio.js')], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = [];
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const parts = buf.split('\n');
      buf = parts.pop();
      for (const p of parts) if (p.trim()) lines.push(JSON.parse(p));
    });

    const waitForId = (id) => new Promise((resolve, reject) => {
      const deadline = Date.now() + 10000;
      const tick = () => {
        const found = lines.find((l) => l.id === id);
        if (found) return resolve(found);
        if (Date.now() > deadline) return reject(new Error(`stdio timeout waiting for id ${id}; got ${JSON.stringify(lines)}`));
        setTimeout(tick, 25);
      };
      tick();
    });

    try {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) + '\n');
      const init = await waitForId(1);
      expect(init.result.protocolVersion).toBe('2025-03-26');

      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
      const list = await waitForId(2);
      expect(list.result.tools).toHaveLength(5);

      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0', id: 3, method: 'tools/call',
        params: { name: 'list_maps', arguments: {} },
      }) + '\n');
      const call = await waitForId(3);
      expect(call.result.structuredContent.maps).toHaveLength(5);
    } finally {
      child.kill();
    }
  });
});

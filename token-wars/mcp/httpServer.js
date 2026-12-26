'use strict';

/**
 * Dependency-free Streamable HTTP (stateless) transport for Token Wars MCP.
 * Exposes POST /mcp (and POST /), health/metadata on GET / and GET /health.
 */

const http = require('node:http');
const { createMcpHandler } = require('./protocol');
const { TOOLS, VERSION } = require('./tools');

const MAX_BODY_BYTES = 256 * 1024;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, Mcp-Protocol-Version',
  };
}

function sendJson(res, status, body, extraHeaders = {}) {
  const headers = { ...corsHeaders(), ...extraHeaders };
  if (body === null || body === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(payload);
}

function readBody(req, limitBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function createMcpHttpServer(options = {}) {
  const handler = createMcpHandler(options);

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'OPTIONS') {
      sendJson(res, 204, null);
      return;
    }

    if (req.method === 'GET') {
      if (pathname === '/' || pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          name: 'token-wars-mcp',
          title: 'Token Wars AI Arena MCP Server',
          version: VERSION,
          transport: 'streamable-http (stateless)',
          mcpEndpoint: '/mcp',
          tools: TOOLS.map((t) => t.name),
          repository: 'https://github.com/bscbai/token-wars',
          registry: 'https://registry.modelcontextprotocol.io/?q=io.github.bscbai%2Ftoken-wars',
        });
        return;
      }
      if (pathname === '/mcp') {
        // Stateless server offers no server-initiated SSE stream (allowed by spec).
        sendJson(res, 405, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'SSE stream not supported on stateless endpoint; use POST /mcp' } }, { Allow: 'POST' });
        return;
      }
      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    if (req.method === 'DELETE') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST') {
      if (pathname !== '/mcp' && pathname !== '/') {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }
      let raw;
      try {
        raw = await readBody(req);
      } catch (err) {
        sendJson(res, err.statusCode || 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw || '');
      } catch {
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: invalid JSON' } });
        return;
      }
      try {
        const { status, body } = await handler.handlePayload(parsed);
        if (status === 202 || !body) sendJson(res, 202, null);
        else sendJson(res, status, body);
      } catch (err) {
        sendJson(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: err.message } });
      }
      return;
    }

    sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, POST, DELETE, OPTIONS' });
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  createMcpHttpServer().listen(port, host, () => {
    // Only log to stderr so logs never corrupt any protocol stream.
    process.stderr.write(`token-wars-mcp listening on http://${host}:${port}/mcp\n`);
  });
}

module.exports = { createMcpHttpServer };

'use strict';

/**
 * Local stdio transport for Claude Desktop / Cursor / VS Code:
 *   { "command": "node", "args": ["<abs path>/token-wars/mcp/stdio.js"] }
 * Never write anything except newline-delimited JSON-RPC to stdout.
 */

const readline = require('node:readline');
const { createMcpHandler } = require('./protocol');

function main() {
  const handler = createMcpHandler();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  rl.on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    chain = chain.then(async () => {
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
        return;
      }
      const { body } = await handler.handlePayload(payload);
      if (body) process.stdout.write(`${JSON.stringify(body)}\n`);
    }).catch(() => {});
  });

  rl.on('close', () => {
    chain.finally(() => process.exit(0));
  });
}

if (require.main === module) main();

module.exports = { main };

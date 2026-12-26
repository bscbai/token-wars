'use strict';

/**
 * Minimal, spec-compliant MCP server over JSON-RPC 2.0 (tools capability only).
 * Used by both the HTTP (Streamable HTTP stateless) and stdio transports.
 */

const { TOOLS, runTool, VERSION } = require('./tools');

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

function createMcpHandler(options = {}) {
  const runToolImpl = options.runToolImpl || runTool;
  const serverVersion = options.version || VERSION;

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const { method, params } = msg;
    const isNotification = msg.id === undefined || msg.id === null;
    const id = isNotification ? null : msg.id;

    try {
      if (typeof method !== 'string') {
        return isNotification ? null : { jsonrpc: '2.0', id, error: { code: -32600, message: 'Missing method' } };
      }
      if (method.startsWith('notifications/')) return null;

      if (method === 'initialize') {
        const requested = params && params.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : DEFAULT_PROTOCOL_VERSION;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'token-wars-mcp', title: 'Token Wars AI Arena', version: serverVersion },
            instructions:
              'Help users write, benchmark, duel, and share `decide(state)` bots for Token Wars. Call get_bot_guide first, then benchmark_policy or duel_policy with candidate code, and return links.duelReplayUrl / links.oneWayChallengeUrl to the user.',
          },
        };
      }

      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }

      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
      }

      if (method === 'tools/call') {
        const toolName = params && params.name;
        const args = (params && params.arguments) || {};
        if (!TOOLS.some((t) => t.name === toolName)) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: `Unknown tool: ${toolName}` }],
              isError: true,
            },
          };
        }
        try {
          const data = await runToolImpl(toolName, args);
          const text = JSON.stringify(data, null, 2);
          const result = { content: [{ type: 'text', text }], isError: false };
          // Avoid circular or non-plain structures; our tools return JSON-safe data.
          result.structuredContent = JSON.parse(JSON.stringify(data));
          return { jsonrpc: '2.0', id, result };
        } catch (err) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: `Error: ${err && err.message ? err.message : String(err)}` }],
              isError: true,
            },
          };
        }
      }

      if (isNotification) return null;
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (err) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: err && err.message ? err.message : String(err) } };
    }
  }

  async function handlePayload(payload) {
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return { status: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Empty batch' } } };
      }
      const results = (await Promise.all(payload.map(handleMessage))).filter(Boolean);
      return results.length ? { status: 200, body: results } : { status: 202, body: null };
    }
    const resp = await handleMessage(payload);
    return resp ? { status: 200, body: resp } : { status: 202, body: null };
  }

  return { handleMessage, handlePayload };
}

module.exports = { createMcpHandler, SUPPORTED_PROTOCOL_VERSIONS };

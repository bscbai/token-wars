/**
 * 把沙盒里的 decide(state) 导出为可运行的 Node 参赛 bot
 *
 * 生成的文件自带完整连接逻辑（/bot 命名空间、邀请接受、20Hz 决策循环），
 * 只依赖 socket.io-client；把提示里的 decide 原样嵌入，并把邀请里的地图
 * 补进 state（线上 bot:state 不含地图，沙盒里有，保持同一份策略可用）。
 *
 * 用法（页面按钮）：Download Node bot → node your-agent.js
 *   BOT_URL=http://localhost:3000 BOT_TOKEN=<botToken> node your-agent.js
 */

'use strict';

/**
 * @param {string} decideSource 用户策略源码（需定义 function decide(state)）
 * @returns {string} 完整 Node 脚本
 */
function renderAgentSource(decideSource) {
  const code = String(decideSource || '').trim();
  return `#!/usr/bin/env node
/**
 * Token Wars agent — exported from the browser sandbox.
 *
 * Run:
 *   npm install socket.io-client
 *   BOT_URL=http://localhost:3000 BOT_TOKEN=<botToken> node token-wars-agent.js
 *
 * Get a botToken: POST /api/auth/register then POST /api/bot/token (Bearer JWT).
 * Docs: https://github.com/bscbai/token-wars/blob/main/token-wars/docs/agent-quickstart.md
 */

'use strict';

const { io } = require('socket.io-client');

const URL = process.env.BOT_URL || 'http://localhost:3000';
const TOKEN = process.env.BOT_TOKEN;
const PROTOCOL_VERSION = 1;

if (!TOKEN) {
  console.error('Missing BOT_TOKEN env var (see the header of this file).');
  process.exit(1);
}

/** 邀请里的地图；bot:state 本身不含地图，这里合并进 state.map 供策略使用 */
let mapInfo = null;

// --- your policy (exported from the sandbox) ---------------------------------
${code}
// -----------------------------------------------------------------------------

const socket = io(\`\${URL}/bot\`, {
  auth: { botToken: TOKEN },
  transports: ['websocket'],
});

socket.on('connect', () => console.log(\`[agent] connected as \${socket.id}; waiting for a match...\`));
socket.on('connect_error', (err) => console.error(\`[agent] connection failed: \${err.message}\`));

socket.on('bot:match_invite', (invite) => {
  mapInfo = invite.map;
  console.log(\`[agent] invited to \${invite.matchId} as \${invite.role}\`);
  socket.emit('bot:match_accept', { protocolVersion: PROTOCOL_VERSION, matchId: invite.matchId });
});

socket.on('bot:state', (state) => {
  let action = { type: 'idle' };
  try {
    action = decide({ ...state, map: mapInfo });
  } catch (err) {
    console.error('[agent] decide() threw:', err.message);
  }
  socket.emit('bot:action', {
    protocolVersion: PROTOCOL_VERSION,
    matchId: state.matchId,
    tick: state.tick,
    action,
    tokensUsed: 0,
  });
});

socket.on('bot:match_end', (msg) => console.log(\`[agent] \${msg.matchId} -> \${msg.result}\`, msg.stats));
socket.on('bot:error', (msg) => console.warn('[agent] server error:', msg));
socket.on('disconnect', (reason) => console.log(\`[agent] disconnected: \${reason}\`));
`;
}

module.exports = { renderAgentSource, renderPythonAgentSource };

/**
 * 把沙盒策略导出为可运行的 Python 参赛 bot。
 *
 * 语言不通，无法直接搬运 decide()，因此：
 *   - 生成的文件自带一个「追赶 + 普攻 + 低血举盾」的可用默认策略（与沙盒均衡预设同思路）
 *   - 用户导出的 JS 策略以注释形式附在文件末尾，便于照着改写
 * 运行：pip install "python-socketio[client]" && BOT_URL=... BOT_TOKEN=... python token-wars-agent.py
 *
 * @param {string} decideSource 用户策略源码（JS，仅作为参考注释）
 * @returns {string} 完整 Python 脚本
 */
function renderPythonAgentSource(decideSource) {
  const code = String(decideSource || '').trim();
  const reference = code
    ? code.split('\n').map((line) => `# ${line}`).join('\n')
    : '# (no policy was exported)';
  return `#!/usr/bin/env python3
"""Token Wars agent — exported from the browser sandbox.

Run:
    pip install "python-socketio[client]"
    BOT_URL=http://localhost:3000 BOT_TOKEN=<botToken> python token-wars-agent.py

Get a botToken: POST /api/auth/register then POST /api/bot/token (Bearer JWT).
Docs: https://github.com/bscbai/token-wars/blob/main/token-wars/docs/agent-quickstart.md

The default decide() below already plays a decent match (chase, burst in range,
shield when low). Replace it with your own logic — the JavaScript policy you
exported was kept at the bottom of this file as a reference.
"""

import os
import sys

import socketio

URL = os.environ.get("BOT_URL", "http://localhost:3000")
TOKEN = os.environ.get("BOT_TOKEN")
PROTOCOL_VERSION = 1

if not TOKEN:
    sys.exit("Missing BOT_TOKEN env var (see the header of this file).")

# The invite carries the arena map; bot:state itself has no map, so we merge it
# into state["map"] to keep one policy working in both sandbox and arena.
map_info = None


# --- your policy -------------------------------------------------------------
def decide(state):
    """Chase the enemy, burst/attack in range, shield when low."""
    me = state["you"]
    foe = state["enemy"]
    arena = state.get("map") or {"width": 20, "height": 20, "obstacles": []}

    def cooldown(skill_id):
        for skill in me["skills"]:
            if skill["id"] == skill_id:
                return skill["cooldownRemaining"]
        return 0

    dist = abs(me["x"] - foe["x"]) + abs(me["y"] - foe["y"])
    if dist <= 2:
        if cooldown("token_burst") == 0:
            return {"type": "skill", "id": "token_burst"}
        if cooldown("basic_attack") == 0:
            return {"type": "attack"}
    if me["hp"] < 40 and not me["shieldActive"] and cooldown("shield") == 0:
        return {"type": "shield"}

    blocked = {(x, y) for x, y in arena.get("obstacles", [])}

    def step(dx, dy):
        if dx == 0 and dy == 0:
            return None
        x, y = me["x"] + dx, me["y"] + dy
        if x < 0 or y < 0 or x >= arena["width"] or y >= arena["height"]:
            return None
        if (x, y) in blocked:
            return None
        return {"type": "move", "x": x, "y": y}

    dx = (foe["x"] > me["x"]) - (foe["x"] < me["x"])
    dy = (foe["y"] > me["y"]) - (foe["y"] < me["y"])
    if dx == 0 and dy == 0:
        return {"type": "idle"}
    if abs(foe["y"] - me["y"]) > abs(foe["x"] - me["x"]):
        return step(0, dy) or step(dx, 0) or {"type": "idle"}
    return step(dx, 0) or step(0, dy) or {"type": "idle"}
# -----------------------------------------------------------------------------


sio = socketio.Client(reconnection=True)


@sio.event(namespace="/bot")
def connect():
    print("[agent] connected; waiting for a match...")


@sio.event(namespace="/bot")
def disconnect():
    print("[agent] disconnected")


@sio.on("bot:match_invite", namespace="/bot")
def on_match_invite(invite):
    global map_info
    map_info = invite.get("map")
    print(f"[agent] invited to {invite['matchId']} as {invite['role']}")
    sio.emit(
        "bot:match_accept",
        {"protocolVersion": PROTOCOL_VERSION, "matchId": invite["matchId"]},
        namespace="/bot",
    )


@sio.on("bot:state", namespace="/bot")
def on_state(state):
    action = {"type": "idle"}
    try:
        merged = dict(state)
        merged["map"] = map_info
        action = decide(merged)
    except Exception as exc:  # one bad decision must not kill the bot
        print("[agent] decide() threw:", exc)
    sio.emit(
        "bot:action",
        {
            "protocolVersion": PROTOCOL_VERSION,
            "matchId": state["matchId"],
            "tick": state["tick"],
            "action": action,
            "tokensUsed": 0,
        },
        namespace="/bot",
    )


@sio.on("bot:match_end", namespace="/bot")
def on_match_end(msg):
    print(f"[agent] {msg['matchId']} -> {msg['result']}", msg.get("stats"))


@sio.on("bot:error", namespace="/bot")
def on_error(msg):
    print("[agent] server error:", msg)


if __name__ == "__main__":
    # Line-buffered stdout so logs survive pipes (tee / nohup / CI).
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except (AttributeError, ValueError):
        pass
    # transports can be relaxed (e.g. remove the argument) if a proxy blocks
    # WebSocket; Socket.IO then upgrades from HTTP long-polling instead.
    sio.connect(
        URL,
        socketio_path="socket.io",
        auth={"botToken": TOKEN},
        transports=["websocket"],
        namespaces=["/bot"],
    )
    sio.wait()


# --- exported JavaScript policy (reference only, rewrite in Python) ----------
${reference}
`;
}

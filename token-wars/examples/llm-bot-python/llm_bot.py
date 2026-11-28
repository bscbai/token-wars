#!/usr/bin/env python3
"""Token Wars — LLM competitor bot (Python, OpenAI-compatible API).

Every tick the game state is serialised into the prompt and the model must reply
with exactly one JSON action:

    {"thought": "...", "action": {"type": "move", "x": 6, "y": 5}}

Design notes (parity rules: docs/bot-protocol.en.md §6):
  - Decisions must land within 500 ms. We abort at 420 ms; a timeout, parse
    failure or API error falls back to `idle`, which is legal and never counts
    as a violation.
  - `tokensUsed` reports the API `usage.total_tokens` (used by post-match model
    audits — report it honestly).
  - Actions are re-validated locally (adjacent walkable move, attack range <= 2)
    so a well-formed but illegal model answer does not burn violation budget.
  - A single worker thread keeps the newest state only: slow models drop stale
    ticks instead of queueing them.

Usage:
    pip install "python-socketio[client]"
    BOT_TOKEN=<botToken> OPENAI_API_KEY=<key> MODEL=gpt-4o-mini python llm_bot.py

Local models (OpenAI-compatible endpoint):
    OPENAI_BASE_URL=http://localhost:8080/v1 MODEL=qwen2.5-7b-instruct \
    BOT_TOKEN=<botToken> python llm_bot.py
    (llama.cpp: --port 8080; Ollama: http://localhost:11434/v1)

Self-check without network or a game server:
    python llm_bot.py --selftest
"""

import json
import os
import queue
import sys
import threading
import urllib.error
import urllib.request

try:
    import socketio
except ImportError:  # --selftest works without the client installed (e.g. CI)
    socketio = None

URL = os.environ.get("BOT_URL", "http://localhost:3000")
MODEL = os.environ.get("MODEL", "gpt-4o-mini")
BASE_URL = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
API_KEY = os.environ.get("OPENAI_API_KEY", "not-needed-for-local")
DECISION_TIMEOUT_SECONDS = 0.42  # < server's 500 ms deadline
PROTOCOL_VERSION = 1
NS = "/bot"

SYSTEM_PROMPT = """You are controlling an agent in Token Wars, a real-time 1v1 grid game.
You receive game state every 50ms (20 Hz) and must reply with ONE action per tick.

Rules:
- Grid coordinates are integers. You and the enemy are at {x, y}; Manhattan distance matters.
- Actions (exactly one JSON object, no prose):
  * {"type":"idle"} — wait
  * {"type":"move","x":INT,"y":INT} — move to an ADJACENT cell (Manhattan distance exactly 1), inside the map and not an obstacle
  * {"type":"attack"} — only when the enemy is within Manhattan distance 2 and basic_attack cooldownRemaining is 0
  * {"type":"skill","id":"dodge_roll|shield|token_burst"} — use a skill when its cooldownRemaining is 0
  * {"type":"shield"} — enable shield (20 absorb) when not active and off cooldown
- You see "cooldownRemaining" per skill in ms; never use a skill with cooldownRemaining > 0.
- When enemy is not visible, idle. When visible: approach when far (one cell per tick),
  attack when adjacent/in range, shield when HP is low.
- "map.obstacles" lists blocked cells as [x, y]; never move onto one, and plan around them.
- Reply with strict JSON on a single line: {"thought":"SHORT","action":{...}}
- Never include markdown fences. The action must be legal this tick."""

# The invite carries the arena map; bot:state itself has no map.
map_info = None

stats = {"calls": 0, "timeouts": 0, "errors": 0, "invalid": 0, "tokens": 0}


def set_map_info(arena):
    global map_info
    map_info = arena or None


def manhattan(a, b):
    return abs(a["x"] - b["x"]) + abs(a["y"] - b["y"])


def walkable(x, y):
    if map_info is None:
        return True
    if x < 0 or y < 0 or x >= map_info["width"] or y >= map_info["height"]:
        return False
    return all(not (ox == x and oy == y) for ox, oy in map_info.get("obstacles", []))


def skill_ready(you, skill_id):
    for skill in you.get("skills", []):
        if skill["id"] == skill_id:
            return skill.get("cooldownRemaining", 0) == 0
    return True


def sanitize_action(raw, state):
    """Model reply -> legal action, or None when it must be discarded."""
    if not isinstance(raw, dict):
        return None
    action = raw.get("action")
    if not isinstance(action, dict) or not isinstance(action.get("type"), str):
        return None
    you = state["you"]
    enemy = state.get("enemy") or {}
    kind = action["type"]

    if kind == "idle":
        return {"type": "idle"}

    if kind == "attack":
        if enemy.get("visible") and manhattan(you, enemy) <= 2 and skill_ready(you, "basic_attack"):
            return {"type": "attack"}
        return None

    if kind == "shield":
        if not you.get("shieldActive") and skill_ready(you, "shield"):
            return {"type": "shield"}
        return None

    if kind == "skill":
        allowed = ("dodge_roll", "shield", "token_burst")
        skill_id = action.get("id")
        if isinstance(skill_id, str) and skill_id in allowed and skill_ready(you, skill_id):
            return {"type": "skill", "id": skill_id}
        return None

    if kind == "move":
        x, y = action.get("x"), action.get("y")
        if not isinstance(x, int) or not isinstance(y, int) or isinstance(x, bool) or isinstance(y, bool):
            return None
        if manhattan(you, {"x": x, "y": y}) != 1 or not walkable(x, y):
            return None
        return {"type": "move", "x": x, "y": y}

    return None


def parse_model_json(text):
    """Extract the outermost JSON object; tolerate stray prose, ignore fences."""
    if not text:
        return None
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        return json.loads(text[start:end + 1])
    except (ValueError, TypeError):
        return None


def build_user_content(state, arena):
    payload = {
        "tick": state.get("tick"),
        "timeLeftMs": state.get("timeLeftMs"),
        "you": state.get("you"),
        "enemy": state.get("enemy"),
        "map": None if arena is None else {
            "width": arena["width"],
            "height": arena["height"],
            "obstacles": arena.get("obstacles", []),
        },
    }
    return json.dumps(payload, separators=(",", ":"))


def request_model(state):
    """POST one chat completion. Returns (content, tokens_used)."""
    body = {
        "model": MODEL,
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": build_user_content(state, map_info)},
        ],
    }
    req = urllib.request.Request(
        BASE_URL + "/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + API_KEY,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=DECISION_TIMEOUT_SECONDS) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    choices = data.get("choices") or []
    content = ""
    if choices:
        content = (choices[0].get("message") or {}).get("content") or ""
    tokens = int((data.get("usage") or {}).get("total_tokens") or 0)
    return content, tokens


def decide(state):
    """One tick. Never raises: every failure path returns idle with 0 tokens."""
    stats["calls"] += 1
    try:
        content, tokens = request_model(state)
    except (TimeoutError, urllib.error.URLError, OSError) as exc:
        # socket.timeout subclasses OSError; URLError wraps connection problems
        if isinstance(exc, TimeoutError) or "timed out" in str(exc):
            stats["timeouts"] += 1
        else:
            stats["errors"] += 1
            print("[llm-bot] API error:", exc)
        return {"type": "idle"}, 0
    except (ValueError, KeyError) as exc:
        stats["errors"] += 1
        print("[llm-bot] bad API payload:", exc)
        return {"type": "idle"}, 0

    stats["tokens"] += tokens
    action = sanitize_action(parse_model_json(content), state)
    if action is None:
        stats["invalid"] += 1
        return {"type": "idle"}, tokens
    return action, tokens


# --- game loop ---------------------------------------------------------------

_work = queue.Queue(maxsize=1)
_worker_started = threading.Event()
_sio = None


def _emit_action(state, action, tokens):
    if _sio is None:
        return
    _sio.emit(
        "bot:action",
        {
            "protocolVersion": PROTOCOL_VERSION,
            "matchId": state["matchId"],
            "tick": state["tick"],
            "action": action,
            "tokensUsed": tokens,
        },
        namespace=NS,
    )


def _worker():
    while True:
        state = _work.get()
        if state is None:
            return
        action, tokens = decide(state)
        try:
            _emit_action(state, action, tokens)
        except Exception as exc:  # a broken socket must not kill the worker
            print("[llm-bot] emit failed:", exc)


def _enqueue(state):
    if not _worker_started.is_set():
        _worker_started.set()
        threading.Thread(target=_worker, daemon=True).start()
    try:
        _work.put_nowait(state)
    except queue.Full:
        # The model is slower than the tick rate: drop the stale state.
        try:
            _work.get_nowait()
        except queue.Empty:
            pass
        try:
            _work.put_nowait(state)
        except queue.Full:
            pass


def build_client():
    if socketio is None:
        raise RuntimeError('python-socketio is required to play: pip install "python-socketio[client]"')
    client = socketio.Client(reconnection=True)

    @client.event(namespace=NS)
    def connect():
        print(f"[llm-bot] {MODEL} connected; waiting for a match...")

    @client.event(namespace=NS)
    def disconnect():
        print("[llm-bot] disconnected")

    @client.on("bot:match_invite", namespace=NS)
    def on_match_invite(invite):
        set_map_info(invite.get("map"))
        print(f"[llm-bot] invited as {invite['role']} to {invite['matchId'][:24]}...")
        client.emit(
            "bot:match_accept",
            {"protocolVersion": PROTOCOL_VERSION, "matchId": invite["matchId"]},
            namespace=NS,
        )

    @client.on("bot:state", namespace=NS)
    def on_state(state):
        _enqueue(state)

    @client.on("bot:match_end", namespace=NS)
    def on_match_end(msg):
        print(f"[llm-bot] {msg['matchId'][:24]}... -> {msg['result']}", msg.get("stats"), "| client stats:", stats)
        stats.update({"calls": 0, "timeouts": 0, "errors": 0, "invalid": 0, "tokens": 0})

    @client.on("bot:error", namespace=NS)
    def on_error(msg):
        print("[llm-bot] server error:", msg)

    return client


# --- self-check --------------------------------------------------------------

def selftest():
    """Offline checks used by the repo test suite; prints one JSON line."""
    arena = {"width": 13, "height": 13, "obstacles": [[6, 6], [3, 6]]}
    set_map_info(arena)
    state = {
        "matchId": "selftest",
        "tick": 7,
        "timeLeftMs": 20000,
        "you": {
            "x": 5, "y": 5, "hp": 90, "maxHp": 100,
            "shield": 20, "shieldActive": False,
            "skills": [
                {"id": "basic_attack", "cooldownRemaining": 0},
                {"id": "token_burst", "cooldownRemaining": 5000},
                {"id": "dodge_roll", "cooldownRemaining": 0},
                {"id": "shield", "cooldownRemaining": 0},
            ],
        },
        "enemy": {"x": 5, "y": 7, "hp": 70, "maxHp": 100, "visible": True},
    }
    fenced = '```json\n{"thought":"approach","action":{"type":"move","x":5,"y":6}}\n```'
    parsed = parse_model_json(fenced)
    result = {
        "parse_ok": isinstance(parsed, dict) and parsed["action"]["type"] == "move",
        "move_blocked_ok": sanitize_action({"action": {"type": "move", "x": 6, "y": 6}}, state) is None,
        "move_adjacent_ok": sanitize_action({"action": {"type": "move", "x": 5, "y": 6}}, state) == {"type": "move", "x": 5, "y": 6},
        "move_far_ok": sanitize_action({"action": {"type": "move", "x": 8, "y": 8}}, state) is None,
        "attack_in_range_ok": sanitize_action({"action": {"type": "attack"}}, state) == {"type": "attack"},
        "skill_on_cooldown_ok": sanitize_action({"action": {"type": "skill", "id": "token_burst"}}, state) is None,
        "shield_ok": sanitize_action({"action": {"type": "shield"}}, state) == {"type": "shield"},
        "content_has_map": '"obstacles":[[6,6],[3,6]]' in build_user_content(state, arena),
        "garbage_json_ok": parse_model_json("no json here") is None,
    }
    print(json.dumps(result, sort_keys=True))
    return all(result.values())


def main():
    if "--selftest" in sys.argv:
        sys.exit(0 if selftest() else 1)
    # Line-buffered stdout so logs survive `| tee`, systemd, nohup and CI pipes.
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except (AttributeError, ValueError):
        pass
    token = os.environ.get("BOT_TOKEN")
    if not token:
        sys.exit("Missing BOT_TOKEN env var. See README.md in this folder.")
    global _sio
    _sio = build_client()
    _sio.connect(
        URL,
        socketio_path="socket.io",
        auth={"botToken": token},
        transports=["websocket"],
        namespaces=[NS],
    )
    _sio.wait()


if __name__ == "__main__":
    main()

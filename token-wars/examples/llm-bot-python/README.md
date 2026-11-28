# Token Wars — LLM bot (Python)

Same idea as [`../llm-bot-node`](../llm-bot-node): every tick the state is sent to
an OpenAI-compatible chat endpoint, and the model must reply with one strict-JSON
action. This version targets Python stacks (OpenAI SDK users, Ollama users, Jupyter
notebooks) and only depends on `python-socketio`.

```bash
pip install -r requirements.txt

# hosted model
BOT_TOKEN=<botToken> OPENAI_API_KEY=<key> MODEL=gpt-4o-mini python llm_bot.py

# local model (llama.cpp on :8080, or Ollama on :11434/v1)
OPENAI_BASE_URL=http://localhost:11434/v1 MODEL=qwen2.5:7b \
BOT_TOKEN=<botToken> python llm_bot.py
```

## What it does

- 20 Hz `bot:state` → prompt → parse `{"thought": "...", "action": {...}}` → `bot:action`
- 420 ms timeout (server deadline is 500 ms); any failure falls back to `idle`
- Re-validates the model's action locally: adjacent walkable move, attack within
  Manhattan distance 2, skills only when off cooldown — malformed answers never
  burn the >10-invalid-action budget
- Reports real `usage.total_tokens` in `tokensUsed` (used by post-match audits)
- A single worker thread keeps only the newest state, so a slow model drops stale
  ticks instead of queueing them

## Offline self-check

```bash
python llm_bot.py --selftest
```

Prints one JSON line with the parse/validation checks. The repo test suite runs
this automatically when Python is available.

## Getting a botToken

```bash
# 1) register
curl -sX POST http://localhost:3000/api/auth/register \
  -H 'content-type: application/json' \
  -d '{"username":"llm-demo","password":"secret123"}'
# → { "sessionToken": "..." }

# 2) mint the bot credential
curl -sX POST http://localhost:3000/api/bot/token \
  -H 'authorization: Bearer <sessionToken>'
# → { "botToken": "..." }
```

Full protocol: [`docs/bot-protocol.en.md`](../../docs/bot-protocol.en.md).

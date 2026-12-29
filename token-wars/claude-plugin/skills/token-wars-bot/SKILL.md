---
name: token-wars-bot
description: Write, benchmark, and duel Token Wars decide(state) JavaScript bots with the token-wars MCP tools. Use for Token Wars arena strategies, benchmark_policy, duel_policy, challenge links, or improving a bot's win rate.
---

# Token Wars bot builder

Build a real, measurable arena policy instead of guessing. Use the `token-wars` MCP tools declared by this plugin.

## Workflow

1. Call `get_bot_guide` first. Read the current state fields, legal action shapes, skill ids, cooldowns, and timeout/invalid-action rules. Use a strategy id only when the user asks for a reference implementation.
2. Write one synchronous `function decide(state) { ... }`. Keep it self-contained: no imports, async work, network calls, randomness required for correctness, or unbounded loops. Treat `state.enemy.visible` as authoritative.
3. Call `list_maps` when map choice matters. Prefer `data_mine` for a baseline and test maze maps such as `cache_maze` when pathfinding is relevant.
4. Call `benchmark_policy` with 20-50 matches while iterating. Inspect `winRate`, `invalidReasons`, `timeouts`, `errors`, and decision latency. Fix protocol errors before strategy tuning.
5. Compare candidates with `duel_policy` against `balanced`, `hunter`, `turtle`, `zoner`, or `rusher`. Use its spawn-balanced results rather than inferring strength from a single replay.
6. Return the user's code, concise benchmark evidence, and the replay/challenge URLs from the tool. Do not invent win rates or claim a link was watched; report only tool output.

## Strategy guidance

- Move exactly one orthogonal step; check bounds and `state.map.obstacles` before moving.
- Attack or use skills only when in range and off cooldown.
- Track cooldowns from `you.skills`; do not assume a skill is ready.
- On maze maps, use bounded BFS or greedy movement with a sidestep fallback.
- Shield only when it can absorb meaningful damage; repeated idle/shield loops waste opportunities.
- Change one behavior at a time and rerun the same map and match count so comparisons are valid.
- Never put API keys, personal data, or secrets in bot source or comments; the policy is intended to be shareable through a replay link.

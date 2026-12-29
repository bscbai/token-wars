# Token Wars MCP plugin privacy

The Token Wars MCP server provides game simulation tools. It does not require an account, API key, or payment.

- Bot source code submitted through `benchmark_policy`, `duel_policy`, or `create_challenge_link` is used to compile and execute that policy for the requested simulation or to generate a compressed share link.
- The MCP simulation path does not write policies or match results to the game's user/match database and does not call a third-party model provider.
- Generated share links encode the policy in the URL fragment. Anyone who receives that link may be able to decode and read the policy, so do not put secrets in bot source.
- The hosting platform may retain standard request metadata and operational logs for reliability and abuse prevention. Do not include personal data, credentials, or other sensitive information in submitted code.
- The open-source server implementation is available at https://github.com/bscbai/token-wars/tree/main/token-wars/mcp and can be self-hosted or run locally over stdio.

Last updated: 2026-12-29.

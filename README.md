# enhanced-session-info

A Claude Code mod that makes the Claude desktop app look like a console (black background, light text) and fills the empty space on the right with a live **PS> Activity** pane.

## What you get

- **Console-black look** for the whole app: pure black background, light-grey text, PowerShell-style yellow, green, red and purple accents. Dark mode only.
- **PS> Activity pane**, opened by itself at the start of each session and on each message (reopen it any time with `/activity`):
  - a live header: running or idle, time, steps, tool calls, output tokens, ticking every second;
  - **Text color** buttons (White, Gray, Green, Amber, Cyan) that recolor the pane and Claude's replies in the chat, keeping their formatting; the sidebar, borders, input box and footer stay white on black;
  - a **token panel**: 5-hour and 7-day usage rings with reset times and a pace projection ("full at ~16:40"), the context window broken down like `/context` (MCP servers, memory files and skills fold out), tokens since the app opened the session (input, cache read/write, output split into thinking, text and tool calls), cache hit rate, tools used, and cost per turn and per hour (API-equivalent estimates);
  - a live **run tree**, newest first: each prompt with its thinking, writing, tool calls and subagents, ✓ / ✗ as they finish.
- **Helpers box** (optional): shows Codex and Gemini sub-tasks live (task, current step, tokens, quota left, today's use) if your own delegation scripts keep a status file. Hidden otherwise. See below.

## The /activity command

- `/activity` reopens the pane and says what the mod sees (window attached, pane state, how often it drew, the last drawing error).
- `/activity minimal` shows only the header; `/activity hide <colors|helpers|tokens|feed>` and `/activity show <section|all>` pick the sections.
- `/activity feed 50` draws only the newest 50 rows of the run tree; `/activity feed all` draws them all.
- `/activity dump` saves the run tree's rows to `enhanced-session-info-feed.json` in your temp folder, to look at when a pane stays blank.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install enhanced-session-info --marketplace HamidDidNotEat/enhanced-session-info
```

Answer `y` to add the marketplace, then pick a scope (the user scope makes it load in every session).

From a shell:

```
claude plugin install enhanced-session-info --marketplace HamidDidNotEat/enhanced-session-info
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `HamidDidNotEat/enhanced-session-info`, then **Add plugin**.

A mod installed at the user scope loads in the desktop app's Code sessions too. Already-open sessions pick it up after `/reload-plugins` or an app restart.

## The Helpers box (optional)

The box reads `~/.claude/delegations/status.json` once a second (or the file named by the `DELEGATIONS_STATUS_FILE` environment variable). It only reads it: the mod never writes there. If the file doesn't exist, the box stays hidden. The file is expected to look like this (every field optional):

```json
{
  "codex": {
    "active": [{ "id": "codex-1", "pid": 1234, "task": "Count the scripts", "step": "Running: dir",
                 "model": "...", "started": "2026-01-01T10:00:00Z",
                 "tokens": { "input": 3000, "cached": 2000, "output": 100, "total": 3100, "context_window": 258400 } }],
    "last": { "task": "...", "status": "done", "ended": "...", "seconds": 12, "tokens": { "total": 3100 },
              "preview": "start of the answer", "transcript": "C:\\path\\to\\run.txt" },
    "today": { "day": "2026-01-01", "runs": 2, "tokens": 6200 },
    "limits": { "limit_reached": null,
                "windows": [{ "left_percent": 99, "window_minutes": 43200, "resets_at": "2026-01-31T00:00:00Z" }] }
  },
  "gemini": {
    "active": [], "last": null,
    "today": { "day": "2026-01-01", "runs": 1, "tokens": 17000 },
    "limits": { "models": { "gemini-model": { "tokens_today": 17000, "requests_left_est": null } } }
  }
}
```

A run whose `pid` is no longer a running process is treated as gone. Codex's `today.day` is a local date, Gemini's a Pacific-time date; an old day counts as 0.

## Notes

- The API usually hides Claude's thinking text, so the thinking share of output tokens is estimated from what's left after the visible text and tool calls.
- Usage figures come from the responses Claude Code receives, so they refresh after each model reply.
- In a terminal the pane opens on wide windows only, and the look is not drawn (terminals keep their own colors).

## Development

```
claude plugin validate .
claude plugin test .
```

## Credits

- The OpenAI and Google Gemini marks come from [Simple Icons](https://simpleicons.org) (CC0); the marks are trademarks of their owners and only label which tool is working.
- `hooks/make-colors.js` is Claude Code's theme helper for mods, included unchanged.

## License

The code in this repository is under the [MIT License](LICENSE), except `hooks/make-colors.js` and `hooks/make-colors.d.ts`: those are Claude Code's theme helper for mods, included unchanged, and stay under Anthropic's terms for Claude Code. The OpenAI and Google Gemini marks remain trademarks of their owners.

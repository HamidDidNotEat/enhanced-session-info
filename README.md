# enhanced-session-info

A Claude Code mod that makes the Claude desktop app look like a console (black background, light text) and fills the empty space on the right with a live **PS> Activity** pane.

## What you get

- **Console-black look** for the whole app: pure black background, light-grey text, PowerShell-style yellow, green, red and purple accents. Dark mode only.
- **PS> Activity pane**, opened by itself at the start of each session and on each message (reopen it any time with `/activity`):
  - **What Claude is doing right now**, and for how long: thinking, writing its answer, writing a file (with its size so far), running a command, waiting for the model, compacting the conversation, or **waiting for you** (the frame turns amber); with the turn's time, steps, tool calls and output tokens.
  - **Claude tokens** at the top right: the last 2 days, week, 2 weeks and month over every Claude Code session on your computer, and the last 30 days as small bars.
  - **Text color** buttons (White, Gray, Green, Amber, Cyan) that recolor the pane and Claude's replies in the chat; links, tables and code keep working as they do. The sidebar, borders, input box and footer stay white on black.
  - A **token panel**: 5-hour and 7-day usage rings with reset times and a pace projection ("full at ~16:40"); the context window as a bar and broken down like `/context` (MCP servers, memory files and skills fold out), with the room left before auto-compact; when the prompt cache expires; tokens since the app opened the session (input, cache read/write, output split into thinking, text and tool calls), cache hit rate, tools used, and cost per turn and per hour (API-equivalent estimates).
  - A live **run tree**, newest first: each prompt with its steps, what each one was for, how long it took, and why it failed when it did; how much Claude thought, even when the text is hidden; each subagent under its own name with its own steps, folded away once it is done (click to open). A session you open again shows its last turns.
  - **Minimized**, the pane shrinks to what reads at a glance: the state, the current step and the limits.
- **Helpers box** (optional): shows Codex and Gemini sub-tasks live (task, current step, tokens, quota left, today's use) if your own delegation scripts keep a status file. Hidden otherwise. See below.

## The /activity command

- `/activity` reopens the pane and says what the mod sees (window attached, pane state, how often it drew, the last drawing error).
- `/activity minimal` shows only the header; `/activity hide <totals|colors|helpers|tokens|feed>` and `/activity show <section|all>` pick the sections.
- `/activity feed 50` draws only the newest 50 rows of the run tree, `/activity feed all` all of them. By default it draws 80, with a line to show the older ones.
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

To get a newer version later:

```
claude plugin update enhanced-session-info@enhanced-session-info
```

Made and tested on Windows 11 with Claude Code 2.1.358.

## What it reads and keeps

Everything stays on your computer: the mod sends nothing anywhere.

- To add up the tokens it reads your Claude Code conversations (`~/.claude/projects/**/*.jsonl`), and uses only the token figures, the time and the id of each answer. The running count (file names, totals per 10 minutes, the ends of the answers' ids) is kept in the mod's own store in `~/.claude/plugins/store`, with your text color. The first count can take some seconds; after that one session reads what was added, about once a minute, and the others use its result. `/activity hide totals` hides the figures; the count itself goes on.
- It reads the Helpers' status file described below, if there is one, and on Windows asks `tasklist` whether a helper's process is still running.
- It writes nothing else, except the file you ask for with `/activity dump`.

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

Google doesn't report how many free Gemini requests are left. To see an estimate, put a `limits.json` beside the status file, `{ "gemini": { "gemini-model": { "requests_per_day": 200 } } }`, and count your requests in `gemini.today.models["gemini-model"].api_calls_est`. Models with "pro" in their name share one line, those with "flash" another; 0 hides a model.

A run whose `pid` is no longer a running process is treated as gone. Codex's `today.day` is a local date, Gemini's a Pacific-time date; an old day counts as 0.

## Notes

- The API usually hides Claude's thinking text, so the thinking share of output tokens is estimated from what's left after the visible text and tool calls.
- Usage figures come from the responses Claude Code receives, so they refresh after each model reply.
- The token totals count input, output, cache writes and cache reads of Claude Code sessions, each answer once even when a forked session copies it. The Chat tab and other devices are not in them.
- In a terminal the pane opens on wide windows only, and the look is not drawn (terminals keep their own colors).

## Development

```
claude plugin validate .
claude plugin test .
```

In `hooks/`: `register.tsx` holds the events, the timers and the state; `pane.tsx` draws; `feed.ts` is the run tree's logic; `totals.ts` the token count; `look.ts` the colors; `delegations.tsx` the Helpers box; `calc.ts` the figures; `markdown.tsx` draws replies in color where the app can't.

## Credits

- The OpenAI and Google Gemini marks come from [Simple Icons](https://simpleicons.org) (CC0); the marks are trademarks of their owners and only label which tool is working.
- `hooks/make-colors.js` is Claude Code's theme helper for mods, included unchanged.

## License

The code in this repository is under the [MIT License](LICENSE), except `hooks/make-colors.js` and `hooks/make-colors.d.ts`: those are Claude Code's theme helper for mods, included unchanged, and stay under Anthropic's terms for Claude Code. The OpenAI and Google Gemini marks remain trademarks of their owners.

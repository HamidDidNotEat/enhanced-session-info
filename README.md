# enhanced-session-info

[![Release](https://img.shields.io/github/v/release/HamidDidNotEat/enhanced-session-info?label=release&color=3b78ff)](https://github.com/HamidDidNotEat/enhanced-session-info/releases/latest)
[![MIT license](https://img.shields.io/badge/license-MIT-16c60c)](#license)
![Tested with Claude Code 2.1.358](https://img.shields.io/badge/tested%20with-Claude%20Code%202.1.358-d97757)
![Tested on Windows 11](https://img.shields.io/badge/tested%20on-Windows%2011-61d6d6)

**See what Claude is doing while it works.** This mod gives the Claude desktop app a console look (black background, light text) and fills the empty space beside the chat with a live **PS> Activity** pane: the current step, a tree of everything Claude ran, tokens, limits, context and cost.

![The Claude desktop app with the mod: the chat on the left; on the right the PS> Activity pane with the current step, token totals, text color buttons, usage limits and the context window](docs/preview.png)

<sub>In these pictures the pane is drawn by the mod's own code with made-up data; the chat beside it is a sketch.</sub>

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install enhanced-session-info --marketplace HamidDidNotEat/enhanced-session-info
```

Answer `y` to add the marketplace, then pick a scope. The user scope loads the mod in every session, the desktop app's Code sessions included. Sessions that are already open pick it up after `/reload-plugins` or an app restart.

<details>
<summary><b>Other ways to install, update, uninstall</b></summary>

<br>

From a shell:

```
claude plugin install enhanced-session-info --marketplace HamidDidNotEat/enhanced-session-info
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `HamidDidNotEat/enhanced-session-info`, then **Add plugin**.

To get a newer version later (then restart the app):

```
claude plugin update enhanced-session-info@enhanced-session-info
```

To remove it:

```
claude plugin uninstall enhanced-session-info@enhanced-session-info
```

</details>

Made and tested on Windows 11 with Claude Code 2.1.358. It has not been tried on macOS or Linux.

## What you get

### What Claude is doing right now

The top of the pane says what Claude is doing this second, and for how long: thinking, writing its answer, writing a file (with its size so far), running a command, waiting for the model or compacting the conversation. With it come the turn's time, steps, tool calls and output tokens.

When Claude is **waiting for you**, the frame turns amber. Minimized, the pane shrinks to what reads at a glance: the state, the current step and the limits.

![Left: the top of the pane in amber, "waiting for you to allow or refuse a step". Right: the minimized pane with the state, the current step and the limits](docs/states.png)

### The run tree

Each prompt with its steps, newest first: what each one was for, how long it took, and why it failed when it did. It also shows how much Claude thought, even when the text is hidden. Each subagent has its own branch, folded away once it is done (click to open). A session you open again shows its last turns.

<img src="docs/run-tree.png" width="720" alt="The run tree: a prompt with its steps below it, a running test, a type check that failed with its reason, a subagent's own steps, and an older prompt with its answer, time and cost">

### Tokens, limits and cost

- **Limits:** the 5-hour and 7-day usage as rings, with their reset times and a pace projection ("full at ~16:09").
- **Context:** the window as a bar, broken down like `/context` (MCP servers, memory files and skills fold out), with the room left before auto-compact and the time until the prompt cache expires.
- **Since the app opened the session:** input, cache read and write, output split into thinking, text and tool calls, the cache hit rate, the tools used, and the cost per turn and per hour (API-equivalent estimates).
- **Claude tokens over time:** the last 2 days, week, 2 weeks and month over every Claude Code session on your computer, and the last 30 days as small bars.

### The look

- Pure black background, light-grey text, PowerShell-style yellow, green, red and purple accents. Dark mode only.
- **Text color** buttons (White, Gray, Green, Amber, Cyan) recolor the pane and Claude's replies in the chat; links, tables and code keep working as they do. The sidebar, borders, input box and footer stay white on black.

The pane opens by itself at the start of each session and on each message.

## The /activity command

| Type | To |
| --- | --- |
| `/activity` | reopen the pane, and read what the mod sees: window attached, pane state, how often it drew, the last drawing error |
| `/activity minimal` | show only the header |
| `/activity hide <section>` | hide `totals`, `colors`, `helpers`, `tokens` or `feed` (the run tree) |
| `/activity show <section>` | bring one back, or everything with `/activity show all` |
| `/activity feed 50` | draw only the newest 50 rows of the run tree, or all of them with `/activity feed all`; by default it draws 80, with a line to show the older ones |
| `/activity dump` | save the run tree's rows to `enhanced-session-info-feed.json` in your temp folder, to look at when a pane stays blank |

## What it reads and keeps

Everything stays on your computer: the mod sends nothing anywhere.

- To add up the tokens it reads your Claude Code conversations (`~/.claude/projects/**/*.jsonl`), and uses only the token figures, the time and the id of each answer. The running count (file names, totals per 10 minutes, the ends of the answers' ids) is kept in the mod's own store in `~/.claude/plugins/store`, with your text color. The first count can take some seconds; after that one session reads what was added, about once a minute, and the others use its result. `/activity hide totals` hides the figures; the count itself goes on.
- It reads the Helpers' status file described below, if there is one, and on Windows asks `tasklist` whether a helper's process is still running.
- It writes nothing else, except the file you ask for with `/activity dump`.

## The Helpers box (optional)

If your own scripts hand sub-tasks to Codex or Gemini and keep a status file, the pane shows them live: the task, the current step, tokens, the quota left and today's use. Without that file the box stays hidden.

<img src="docs/helpers.png" width="640" alt="The Helpers box: Codex working on a task with its current step and tokens, Gemini idle with its last result and the requests left today">

<details>
<summary><b>The status file it reads</b></summary>

<br>

The box reads `~/.claude/delegations/status.json` once a second, or the file named by the `DELEGATIONS_STATUS_FILE` environment variable. On macOS and Linux set that variable: the default path is written the Windows way. The mod only reads the file, it never writes there. It is expected to look like this (every field optional):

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

</details>

## Good to know

- The API usually hides Claude's thinking text, so the thinking share of output tokens is estimated from what's left after the visible text and tool calls.
- Usage figures come from the responses Claude Code receives, so they refresh after each model reply.
- The token totals count input, output, cache writes and cache reads of Claude Code sessions, each answer once even when a forked session copies it. The Chat tab and other devices are not in them.
- In a terminal the pane opens on wide windows only, and the look is not drawn (terminals keep their own colors).

Something looks wrong? [Open an issue](https://github.com/HamidDidNotEat/enhanced-session-info/issues/new/choose) with what `/activity` answers.

## Development

```
claude plugin validate .
claude plugin test .
```

In `hooks/`: `register.tsx` holds the events, the timers and the state; `pane.tsx` draws; `feed.ts` is the run tree's logic; `totals.ts` the token count; `look.ts` the colors; `delegations.tsx` the Helpers box; `calc.ts` the figures; `markdown.tsx` draws replies in color where the app can't.

## Credits

- This is an unofficial mod: Anthropic has no part in it. Claude is Anthropic's trademark.
- The OpenAI and Google Gemini marks come from [Simple Icons](https://simpleicons.org) (CC0); the marks are trademarks of their owners and only label which tool is working.
- `hooks/make-colors.js` is Claude Code's theme helper for mods, included unchanged.

## License

The code in this repository is under the [MIT License](LICENSE), except `hooks/make-colors.js` and `hooks/make-colors.d.ts`: those are Claude Code's theme helper for mods, included unchanged, and stay under Anthropic's terms for Claude Code. The OpenAI and Google Gemini marks remain trademarks of their owners.

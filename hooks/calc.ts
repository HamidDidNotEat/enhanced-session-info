// Pure calculations behind the token panel, kept apart so tests can check them.

export type Reading = { at: number; kind: string; p: number }

/**
 * Splits one model response's output tokens into thinking, text and tool calls.
 * The API gives one output count per response, so the visible parts are
 * estimated from the characters streamed (~4 per token for text, ~3.5 for tool
 * JSON) and, when the response had a thinking block, the rest is thinking —
 * the API usually hides the thinking text, and a summary would be shorter
 * than the real thinking anyway.
 */
export function splitOutput(out: number, textChars: number, toolChars: number, sawThinking: boolean) {
  if (out <= 0) return { thinking: 0, text: 0, tools: 0 }
  const estText = textChars / 4
  const estTools = toolChars / 3.5
  if (sawThinking) {
    const visible = estText + estTools
    if (visible >= out) {
      const f = out / visible
      return { thinking: 0, text: estText * f, tools: estTools * f }
    }
    return { thinking: out - visible, text: estText, tools: estTools }
  }
  const all = textChars + toolChars
  if (all === 0) return { thinking: 0, text: out, tools: 0 }
  return { thinking: 0, text: (out * textChars) / all, tools: (out * toolChars) / all }
}

/**
 * Adds rate-limit readings to the history: a kind's reading is kept when its
 * percentage moved or a minute has passed since its last one, and readings
 * older than 3 hours drop off. So 3 hours fit even with a reading every 3 s.
 */
export function appendReadings(history: readonly Reading[], now: number, readings: readonly { kind: string; p: number }[]): Reading[] {
  const out = history.filter(h => now - h.at < 3 * 3_600_000)
  for (const r of readings) {
    let prev: Reading | undefined
    for (let i = out.length - 1; i >= 0; i--) if (out[i]!.kind === r.kind) { prev = out[i]; break }
    if (!prev || prev.p !== r.p || now - prev.at >= 60_000) out.push({ at: now, kind: r.kind, p: r.p })
  }
  return out.slice(-1000)
}

/**
 * A tool's short name: `mcp__<server>__<tool>` becomes `mcp:<tool>`. Server
 * names can hold single underscores (`ccd_turn`), so the server part ends at
 * the first double underscore.
 */
export function shortTool(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name)
  return m ? `mcp:${m[2]}` : name
}

/** Tool counts under their short names, merged (older counts kept long names), most used first. */
export function mergeToolCounts(counts: readonly { name: string; count: number }[]) {
  const byName = new Map<string, number>()
  for (const c of counts) {
    const n = shortTool(c.name)
    byName.set(n, (byName.get(n) ?? 0) + c.count)
  }
  return [...byName].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
}

/** %/hour over the readings since the window last reset (a drop in % = reset); needs 5 min of data. */
export function burnRate(history: readonly Reading[], kind: string): number | undefined {
  const hs = history.filter(h => h.kind === kind)
  let start = 0
  for (let i = 1; i < hs.length; i++) if (hs[i]!.p < hs[i - 1]!.p) start = i
  const run = hs.slice(start)
  const first = run[0], last = run[run.length - 1]
  if (!first || !last || last.at - first.at < 5 * 60_000) return undefined
  return ((last.p - first.p) / (last.at - first.at)) * 3_600_000
}

// ─── Figures in words ────────────────────────────────────────────────────
const two = (n: number) => String(n).padStart(2, '0')

/** Seconds as 45s, 2m 05s or 1h 15m. */
export function fmtDur(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${two(s % 60)}s`
  return `${Math.floor(s / 3600)}h ${two(Math.floor((s % 3600) / 60))}m`
}

/** Milliseconds as 45m, 2h 05m or 3d 4h (rounded to the minute first, so never "1h 60m"). */
export function fmtHM(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000))
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.floor(m / 60)}h ${two(m % 60)}m`
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`
}

/** A time of day, 09:05. */
export function clock(at: number): string {
  const d = new Date(at)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

/** A token count: 950, 12.3k, 1.25M. */
export function fmt(n: number): string {
  if (n >= 999_950) return `${(n / 1e6).toFixed(2)}M`
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n))
}

/** A large token count: 1.7M, 362M, 2.22B. */
export function fmtBig(n: number): string {
  if (n >= 999.5e6) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 9.95e6) return `${Math.round(n / 1e6)}M`
  return n >= 999_950 ? `${(n / 1e6).toFixed(1)}M` : fmt(n)
}

/** "1 step", "3 steps". */
export const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** When a limit starts over: "resets in 1h 58m (22:34)", or nothing once it is past. */
export function resetIn(iso: string | undefined, now: number): string {
  const at = iso ? new Date(iso).getTime() : NaN
  if (!(at > now)) return ''
  const ms = at - now
  return `resets in ${fmtHM(ms)}${ms < 86_400_000 ? ` (${clock(at)})` : ''}`
}

/** One line of at most `n` characters. */
export function clip(s: unknown, n: number): string {
  const text = String(s ?? '')
  const one = text.slice(0, n * 10 + 1000).replace(/\s+/g, ' ').trim() // enough of a long text
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

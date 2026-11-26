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

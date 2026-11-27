import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ThemeSetArgs, Timer } from 'claude-code'

import type { Extra, FeedNode, OutSplit, TurnInfo, UsageInfo } from '../types'
import { makeColors } from './make-colors.js'
import { drawMarkdown } from './markdown.js'
import { anyActive, checkPids, currentStatus, delegationsBox, readStatus } from './delegations.js'
import { appendReadings, burnRate, mergeToolCounts, shortTool, splitOutput } from './calc.js'

// ─── Look: console black, with a choice of text color ──────────────────────
const TEXT_COLORS = [
  { name: 'White', primary: '#ececec', secondary: '#cccccc', muted: '#a6a6a6' },
  { name: 'Gray', primary: '#cccccc', secondary: '#b4b4b4', muted: '#959595' },
  { name: 'Green', primary: '#3ff23f', secondary: '#2fd02f', muted: '#25a825' },
  { name: 'Amber', primary: '#ffb000', secondary: '#e09a00', muted: '#b98000' },
  { name: 'Cyan', primary: '#61d6d6', secondary: '#4dbaba', muted: '#3c9c9c' },
] as const

function lookFor(i: number): { look: ThemeSetArgs; problems: string[] } {
  const c = TEXT_COLORS[i] ?? TEXT_COLORS[0]
  const { theme, problems } = makeColors({
    label: `PowerShell ${c.name}`,
    only: 'dark',
    roles: {
      accent: '#f9f1a5', // PS yellow (commands)
      danger: '#e74856',
      success: '#16c60c',
      warning: '#f9a825',
      pro: '#d670d6',
    },
    dark: {
      gray: {
        anchors: {
          'surface-0': '#000000',
          'surface-1': '#000000',
          'surface-2': '#050505',
          'surface-3': '#0a0a0a',
          'text-primary': c.primary,
          'text-secondary': c.secondary,
          'text-muted': c.muted,
        },
      },
    },
  })
  return { look: { colors: theme, backdrop: { color: '#000000' } }, problems }
}

// The pane's text color: kept across sessions in $.store, mirrored in state so the pane redraws.
// The app itself always stays black with white/grey text: the theme has one grey scale for
// every text and border (sidebar, input box, footer), so a tinted theme would tint all of them.
const textColor = atom({ plugin: 'enhanced-session-info', key: 'textColor' } as const, 0, { shape: 'text-1' })

async function applyLook($: EngineInterface) {
  const { look, problems } = lookFor(0)
  const unpainted = problems.find(line => line.startsWith("Desktop won't paint"))
  if (unpainted !== undefined) $.ui.toast(unpainted)
  await $.theme.set(look)
}

async function chooseTextColor($: EngineInterface, i: number) {
  await update($, textColor, () => i)
  await $.store.set('textColor', i)
}

// ─── Activity pane state ─────────────────────────────────────────────────
const PANE = 'ps-activity'
const feed = atom({ plugin: 'enhanced-session-info', key: 'feed' } as const, [] as FeedNode[], { shape: 'feed-1' })
const turn = atom({ plugin: 'enhanced-session-info', key: 'turn' } as const, null as TurnInfo | null, { shape: 'turn-1' })
const usage = atom({ plugin: 'enhanced-session-info', key: 'usage' } as const, null as UsageInfo | null, { shape: 'usage-2' })
const EXTRA0: Extra = { history: [], toolCounts: [] }
const extra = atom({ plugin: 'enhanced-session-info', key: 'extra' } as const, EXTRA0, { shape: 'extra-1' })
// which fold-out sections are open in the pane
const open = atom({ plugin: 'enhanced-session-info', key: 'open' } as const, [] as string[], { shape: 'open-1' })
const ZERO: OutSplit = { thinking: 0, text: 0, tools: 0, input: 0, cacheRead: 0, cacheWrite: 0, thinkingHidden: false }
// split-2: thinking is now the output left after the visible text and tool calls
const split = atom({ plugin: 'enhanced-session-info', key: 'split' } as const, ZERO, { shape: 'split-2' })

// ─── Live redraw: a tick the pane reads, bumped every second while Claude
// works and every 30 s when idle (for the "resets in" countdowns).
const tick = atom({ plugin: 'enhanced-session-info', key: 'tick' } as const, 0, { shape: 'tick-1' })

// Sections the person hid with /activity hide <section> (kept for the session)
const SECTIONS = ['colors', 'helpers', 'tokens', 'feed'] as const
const hidden = atom({ plugin: 'enhanced-session-info', key: 'hidden' } as const, [] as string[], { shape: 'hidden-1' })
// How many of the newest log rows to draw (0 = all), set with /activity feed <n|all>
const feedMax = atom({ plugin: 'enhanced-session-info', key: 'feedMax' } as const, 0, { shape: 'feedmax-1' })
let ticker: Timer | undefined
let tickerMs = 0
function runTicker($: EngineInterface, ms: number) {
  if (ticker && tickerMs === ms) return
  ticker?.cancel()
  tickerMs = ms
  ticker = $.clock.every(ms, () => { void update($, tick, n => (n + 1) % 1_000_000).catch(() => {}) })
}

// Usage refresh during a turn: the cheap figures (limits, cost, context size)
// at most every 3 s, the full context breakdown at most every 20 s.
let lastMeasure = 0
let lastFullMeasure = 0
function measureSoon($: EngineInterface) {
  const now = Date.now()
  if (now - lastMeasure < 3000) return
  lastMeasure = now
  const full = now - lastFullMeasure >= 20_000
  void measure($, full).catch(() => {})
}

// ─── Codex / Gemini: poll their status file every second ────────────────
const helperRev = atom({ plugin: 'enhanced-session-info', key: 'helperRev' } as const, 0, { shape: 'helper-1' })
let helperPoll: Timer | undefined
let polling = false
function startHelperPoll($: EngineInterface) {
  helperPoll?.cancel()
  helperPoll = $.clock.every(1000, () => {
    if (polling) return
    polling = true
    void (async () => {
      const { status, changed } = await readStatus($)
      const pidsChanged = await checkPids($, status)
      if (changed || pidsChanged) await update($, helperRev, n => (n + 1) % 1_000_000)
      // a helper at work keeps the pane ticking every second
      const t = await read($, turn)
      const claudeRunning = t !== null && t.endedAt === undefined
      runTicker($, anyActive(status) || claudeRunning ? 1000 : 30_000)
    })()
      .catch(() => {})
      .finally(() => { polling = false })
  })
}

const fmtDur = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`)

// Rate limits + cost + context size, and with `full` the context breakdown
// (a local estimate: no request is sent either way)
async function measure($: EngineInterface, full = true) {
  const prev = await read($, usage)
  if (!full && prev !== null) {
    const u = await $.session.usage()
    await update($, usage, p => (p === null ? p : {
      ...p,
      contextTokens: u.context.tokens ?? p.contextTokens,
      window: u.context.window,
      limits: u.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt })),
      usd: u.cost?.usd,
    }))
    await recordReadings($, u.rateLimits, u.cost?.usd)
    return
  }
  lastFullMeasure = Date.now()
  const u = await $.session.usage({ breakdown: 'summary' })
  const b = u.context.breakdown
  const cats = (b?.categories ?? [])
    .filter(c => c.kind === 'used' && c.tokens > 0)
    .map(c => ({ name: c.name, tokens: c.tokens }))
  const free = (b?.categories ?? []).filter(c => c.kind === 'free').reduce((a, c) => a + c.tokens, 0)

  const servers = new Map<string, { tokens: number; tools: number }>()
  for (const t of b?.mcpTools ?? []) {
    if (!t.isLoaded) continue
    const s = servers.get(t.serverName) ?? { tokens: 0, tools: 0 }
    servers.set(t.serverName, { tokens: s.tokens + t.tokens, tools: s.tools + 1 })
  }
  const base = (p: string) => p.split(/[\\/]/).slice(-2).join('/')

  await update($, usage, () => ({
    contextTokens: u.context.tokens ?? b?.totalTokens ?? 0,
    window: u.context.window,
    categories: cats,
    limits: u.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt })),
    usd: u.cost?.usd,
    startedAt: u.startedAt,
    model: b?.model ?? '',
    free,
    autoCompactAt: b?.autoCompactThreshold,
    autoCompactOn: b?.isAutoCompactEnabled ?? false,
    mcpServers: [...servers].map(([name, s]) => ({ name, ...s })).sort((x, y) => y.tokens - x.tokens),
    memory: (b?.memoryFiles ?? []).map(f => ({ name: base(f.path), tokens: f.tokens })),
    skills: (b?.skills?.skillFrontmatter ?? []).map(s => ({ name: s.name, tokens: s.tokens })).sort((x, y) => y.tokens - x.tokens),
    skillsIncluded: b?.skills?.includedSkills ?? 0,
    skillsTotal: b?.skills?.totalSkills ?? 0,
  }))

  await recordReadings($, u.rateLimits, u.cost?.usd)
}

// The limit readings of the last 3 hours (for the pace), and where cost stood when this run began
async function recordReadings($: EngineInterface, limits: readonly { kind: string; percentUsed: number }[], usd: number | undefined) {
  const now = Date.now()
  await update($, extra, x => ({
    ...x,
    runStartAt: x.runStartAt ?? now,
    runStartUsd: x.runStartUsd ?? usd,
    history: appendReadings(x.history, now, limits.map(r => ({ kind: r.kind, p: r.percentUsed }))),
  }))
}

const fmtHM = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000))
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`
}
const clock = (t: number) => {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// Open the pane when it is gone or waits undrawn. A second open of a pane that
// is up and drawing redraws it (a flicker), so that only happens when forced.
async function ensurePane($: EngineInterface, force = false) {
  try {
    const pane = (await $.ui.panes()).find(p => p.id === PANE)
    if (!pane || !pane.isPlaced || force) await $.ui.open({ id: PANE, title: 'PS> Activity' })
  } catch {
    // no surface yet: session.attach or the surface watch tries again
  }
}

// ─── Drawing health ──────────────────────────────────────────────────────
// A pane can be listed by the engine and never drawn (seen in a resumed
// session): the app then shows "has not drawn in this pane". So the mod counts
// its draws, and a pane still undrawn a few seconds after the window connects
// is opened again, once.
let renderCount = 0
let lastRenderAt = 0
let lastRenderMs = 0
let lastRenderError = ''
let drawCheck: Timer | undefined
function checkDrawnSoon($: EngineInterface) {
  drawCheck?.cancel()
  const before = renderCount
  drawCheck = $.clock.after(3000, () => {
    if (renderCount !== before) return
    void (async () => {
      const pane = (await $.ui.panes()).find(p => p.id === PANE)
      // reopen a pane that is gone, waiting, or shown but blank; leave a background tab alone
      if (!pane || !pane.isPlaced || pane.isShown) await ensurePane($, true)
    })().catch(() => {})
  })
}

// Newest turn on top; inside a turn, its prompt stays as the header and the
// newest step comes right under it.
function newestFirst(list: FeedNode[]): FeedNode[] {
  const groups: FeedNode[][] = []
  for (const n of list) {
    if (n.kind === 'prompt' || groups.length === 0) groups.push([n])
    else groups[groups.length - 1]!.push(n)
  }
  return groups.reverse().flatMap(g =>
    g[0]?.kind === 'prompt' ? [g[0], ...g.slice(1).reverse()] : [...g].reverse(),
  )
}

const fmt = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n))

// A small progress ring as SVG
const ring = (pct: number, color: string) => {
  const r = 15, c = 2 * Math.PI * r, p = Math.max(0, Math.min(100, pct))
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="40" height="40">` +
    `<circle cx="20" cy="20" r="${r}" fill="none" stroke="#262626" stroke-width="5"/>` +
    `<circle cx="20" cy="20" r="${r}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" ` +
    `stroke-dasharray="${(c * p) / 100} ${c}" transform="rotate(-90 20 20)"/></svg>`
}
const limitColor = (p: number) => (p >= 90 ? '#e74856' : p >= 70 ? '#f9a825' : '#16c60c')
const limitName = (k: string) =>
  k === 'five_hour' ? '5h session' : k.replace(/^seven_day/, '7-day').replace(/^five_hour/, '5h').replace(/_/g, ' ')
const resetIn = (iso?: string) => {
  if (!iso) return ''
  const ms = new Date(iso).getTime() - Date.now()
  if (!(ms > 0)) return ''
  const h = Math.floor(ms / 3_600_000), m = Math.round((ms % 3_600_000) / 60_000)
  return h >= 24 ? ` · resets in ${Math.floor(h / 24)}d ${h % 24}h` : ` · resets in ${h}h ${m}m`
}

const MAX_NODES = 300
const clip = (s: unknown, n: number) => {
  const one = String(s ?? '').replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

// Each row needs its own id (it is the row's key when drawn): a step the API
// retries comes again with the same turn and index, so a repeated id gets a suffix.
const push = ($: EngineInterface, node: FeedNode) =>
  update($, feed, list => {
    let id = node.id
    for (let n = 2; list.some(x => x.id === id); n++) id = `${node.id}~${n}`
    return [...list, { ...node, id }].slice(-MAX_NODES)
  })

// Drawing guard: rows with the same id (from an older version) are drawn with distinct keys
function uniqueKeys(list: FeedNode[]): { node: FeedNode; key: string }[] {
  const seen = new Map<string, number>()
  return list.map(node => {
    const n = (seen.get(node.id) ?? 0) + 1
    seen.set(node.id, n)
    return { node, key: n === 1 ? node.id : `${node.id}~dup${n}` }
  })
}
const patch = ($: EngineInterface, id: string, fields: Partial<FeedNode>) =>
  update($, feed, list => list.map(n => (n.id === id ? { ...n, ...fields } : n)))

// What a tool call is about, in one line
function describe(e: Record<string, unknown>): string {
  for (const k of ['command', 'description', 'file_path', 'pattern', 'url', 'query', 'prompt', 'skill', 'path']) {
    const v = e[k]
    if (typeof v === 'string' && v.length > 0) return v
  }
  return ''
}

// Depth in the tree: the main loop's steps at 1, a subagent's row at 2, its steps at 3
const depthOf = (agentId?: string) => (agentId === undefined ? 1 : 3)
// A subagent's rows are grouped under the main turn that is running
const mainTurnId = async ($: EngineInterface, fallback: string) => (await read($, turn))?.turnId ?? fallback

const DONE_LABEL: Record<string, string> = { answer: 'answered', aborted: 'stopped', error: 'ended by an API error', refusal: 'refused' }

// The live work (pane, timers, the helpers' poll) runs only once something
// draws: the desktop app attaches a surface, a script run (`claude -p`) never
// does. `isInteractive` can't tell them apart: the app runs Claude Code in
// SDK mode, which reports false just like a script.
let live = false
async function hasSurface($: EngineInterface): Promise<boolean> {
  try {
    return (await $.session.surfaces()).length > 0
  } catch {
    return false
  }
}
function goLive($: EngineInterface) {
  if (live) return
  live = true
  surfaceWatch?.cancel()
  void ensurePane($)
  checkDrawnSoon($)
  void measure($).catch(() => {})
  runTicker($, 30_000)
  startHelperPoll($)
}

// Should no attach event come, a light check every 2 s starts the live work
// once a window is there (a script run never gets one; it just keeps checking).
let surfaceWatch: Timer | undefined
function watchForSurface($: EngineInterface) {
  surfaceWatch?.cancel()
  surfaceWatch = $.clock.every(2000, () => {
    if (live) { surfaceWatch?.cancel(); return }
    void hasSurface($).then(has => { if (has) goLive($) }).catch(() => {})
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const saved = Number((await $.store.get('textColor')) ?? 0)
    const i = Number.isInteger(saved) && saved >= 0 && saved < TEXT_COLORS.length ? saved : 0
    await update($, textColor, () => i)
    await applyLook($)

    await $.command.register({ name: 'activity', description: 'Open the live Claude activity pane' })
    if (e.isInteractive || e.surface !== null || (await hasSurface($))) goLive($)
    else watchForSurface($)
    return next(e)
  })

  // /clear starts a new conversation: the pane starts over too (the limit
  // history and the text color stay, they are not about the conversation)
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await update($, feed, () => [])
      await update($, turn, () => null)
      await update($, split, () => ZERO)
      await update($, extra, x => ({ history: x.history, toolCounts: [] }))
    }
    return next(e)
  })

  // The app attaches after the session starts: the pane opened then is kept
  // and drawn on its own, so only open it if it is really gone.
  on('session.attach', async ($, e, next) => {
    goLive($) // the first window to attach starts the live work
    void ensurePane($)
    checkDrawnSoon($)
    return next(e)
  })

  // After each turn, and when a rate-limit window moves a point
  on('session.measure', async ($, e, next) => {
    if (live) void measure($, false).catch(() => {})
    return next(e)
  })

  // /activity: (re)open the pane, and say what the mod sees, to check a session where it stays blank
  on('command.run', { command: 'activity' }, async ($, e) => {
    // section switches: minimal | hide <section> | show <section> | show all
    const [verb, what] = String(e.args ?? '').trim().toLowerCase().split(/\s+/)
    let note = ''
    if (verb === 'minimal') {
      await update($, hidden, () => [...SECTIONS])
      note = 'Showing the header only. /activity show all brings everything back.'
    } else if ((verb === 'hide' || verb === 'show') && what) {
      const names = what === 'all' ? [...SECTIONS] : SECTIONS.filter(s => s === what)
      if (names.length === 0) note = `Unknown section "${what}". Sections: ${SECTIONS.join(', ')}.`
      else {
        await update($, hidden, h => (verb === 'hide' ? [...new Set([...h, ...names])] : h.filter(x => !names.includes(x as never))))
        note = `${verb === 'hide' ? 'Hidden' : 'Showing'}: ${names.join(', ')}.`
      }
    } else if (verb === 'feed' && what) {
      const n = what === 'all' ? 0 : Math.max(1, Math.floor(Number(what)))
      if (Number.isNaN(n)) note = 'Use /activity feed <number> or /activity feed all.'
      else {
        await update($, feedMax, () => n)
        note = n === 0 ? 'Log: all rows.' : `Log: the newest ${n} rows.`
      }
    } else if (verb === 'dump') {
      // the log's rows, as the pane gets them, to a file in the temp folder (for debugging a blank pane)
      const tmp = (await $.env.get('TEMP')) ?? (await $.env.get('TMPDIR')) ?? '.'
      const path = `${tmp}\\enhanced-session-info-feed.json`
      try {
        await $.fs.write(path, JSON.stringify(await read($, feed), null, 1))
        note = `Log rows saved to ${path}`
      } catch (err) {
        note = `Could not save the log rows (${String((err as Error)?.message ?? err).slice(0, 120)})`
      }
    } else if (verb) {
      note = `Unknown option "${verb}". Try: /activity minimal, /activity hide <${SECTIONS.join('|')}>, /activity show all, /activity feed <n|all>, /activity dump.`
    }
    if (!live && (await hasSurface($))) goLive($)
    let opened = 'reopened'
    try {
      await $.ui.open({ id: PANE, title: 'PS> Activity' })
    } catch (err) {
      opened = `could not open (${String((err as Error)?.message ?? err).slice(0, 120)})`
    }
    const surfaces = await $.session.surfaces().catch(() => [] as const)
    const pane = (await $.ui.panes().catch(() => [])).find(p => p.id === PANE)
    const status = currentStatus()
    const ago = lastRenderAt === 0 ? 'never' : `${Math.round((Date.now() - lastRenderAt) / 1000)} s ago`
    const lines = [
      `Activity pane ${opened}.`,
      `live: ${live ? 'yes' : 'no'} · windows attached: ${surfaces.length ? surfaces.join(', ') : 'none'}`,
      `pane: ${pane ? `${pane.isPlaced ? 'placed' : 'waiting'}, ${pane.isShown ? 'shown' : 'in a background tab'}` : 'not listed'}`,
      `drawn: ${renderCount} times, last ${ago}${lastRenderAt ? ` (${lastRenderMs} ms)` : ''}`,
      `last drawing error: ${lastRenderError || 'none'}`,
      `helpers status file: ${status ? 'read' : 'not found (the Helpers box stays hidden)'}`,
      `hidden sections: ${(await read($, hidden)).join(', ') || 'none'}`,
      await (async () => {
        const rows = await read($, feed)
        const dups = rows.length - new Set(rows.map(r => r.id)).size
        const chars = rows.reduce((a, r) => a + r.label.length + (r.detail?.length ?? 0), 0)
        return `feed: ${rows.length} rows, ${dups} repeated ids, ${chars} characters`
      })(),
    ]
    return { text: (note ? note + '\n' : '') + lines.join('\n') }
  })

  // A new turn: the root of the tree
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      await push($, {
        id: `agent-${e.turnId}`, turnId: await mainTurnId($, e.turnId), kind: 'agent',
        label: 'subagent', detail: clip(e.text, 140), depth: 2, isDone: false, at: Date.now(),
      })
      return next(e)
    }
    // Every new message brings the pane back if it was closed
    if (!live && (await hasSurface($))) goLive($)
    if (live) {
      void ensurePane($)
      runTicker($, 1000)
    }
    await update($, turn, () => ({ turnId: e.turnId, startedAt: Date.now(), tools: 0, steps: 0, outTokens: 0 }))
    const usdNow = (await read($, usage))?.usd
    await update($, extra, x => ({ ...x, turnStartUsd: usdNow }))
    // keep only the last 3 turns' worth of nodes
    await update($, feed, list => {
      const turns = [...new Set(list.filter(n => n.kind === 'prompt').map(n => n.turnId))]
      const keep = new Set(turns.slice(-2))
      return list.filter(n => keep.has(n.turnId))
    })
    await push($, {
      id: `prompt-${e.turnId}`, turnId: e.turnId, kind: 'prompt',
      label: e.text === '' ? '(continue)' : clip(e.text, 200), depth: 0, isDone: true, at: Date.now(),
    })
    return next(e)
  })

  // Each model request: stream thinking and text into the tree
  on('turn.step', async function* ($, e, next) {
    const depth = depthOf(e.agentId)
    const group = e.agentId === undefined ? e.turnId : await mainTurnId($, e.turnId)
    if (e.agentId === undefined) await update($, turn, t => (t ? { ...t, steps: t.steps + 1 } : t))

    let thinkId: string | undefined
    let thinkBuf = ''
    let sawThinking = false
    let textId: string | undefined
    let textBuf = ''
    let lastFlush = 0
    let toolChars = 0
    const flush = async (force = false) => {
      const now = Date.now()
      if (!force && now - lastFlush < 350) return
      lastFlush = now
      if (thinkId) await patch($, thinkId, { detail: thinkBuf.slice(-1200) })
      if (textId) await patch($, textId, { detail: clip(textBuf, 300) })
    }

    for await (const c of next(e)) {
      if (c.kind === 'thinking') {
        sawThinking = true
        if (!thinkId) {
          thinkId = `think-${e.turnId}-${e.index}-${c.index}`
          await push($, { id: thinkId, turnId: group, kind: 'think', label: 'thinking', detail: '', depth, isDone: false, at: Date.now() })
        }
        thinkBuf += c.text
        await flush()
      } else if (c.kind === 'text') {
        if (!textId) {
          textId = `text-${e.turnId}-${e.index}-${c.index}`
          await push($, { id: textId, turnId: group, kind: 'text', label: 'writing', detail: '', depth, isDone: false, at: Date.now() })
        }
        textBuf += c.text
        await flush()
      } else if (c.kind === 'input') {
        toolChars += c.json.length
      } else if (c.kind === 'stop') {
        await flush(true)
        const hidden = sawThinking && thinkBuf.trim() === ''
        if (thinkId) await patch($, thinkId, { isDone: true, ...(hidden ? { label: 'thinking (text hidden by the API)' } : {}) })
        if (textId) await patch($, textId, { isDone: true })
        const u = c.usage
        const out = u?.output_tokens ?? 0
        if (e.agentId === undefined && out > 0) await update($, turn, t => (t ? { ...t, outTokens: t.outTokens + out } : t))
        if (u) {
          const part = splitOutput(out, textBuf.length, toolChars, sawThinking)
          await update($, split, s => ({
            thinking: s.thinking + part.thinking,
            text: s.text + part.text,
            tools: s.tools + part.tools,
            input: s.input + u.input_tokens,
            cacheRead: s.cacheRead + u.cache_read_input_tokens,
            cacheWrite: s.cacheWrite + u.cache_creation_input_tokens,
            thinkingHidden: s.thinkingHidden || hidden,
          }))
        }
        // each response carries fresh 5h / 7-day readings and a new context size
        if (live) measureSoon($)
      }
      yield c
    }
    await flush(true)
  })

  // Tool calls: one branch each, closed when the result comes back
  on('tool.call', async ($, e, next) => {
    const id = `tool-${e.tool_use_id}`
    const depth = depthOf(e.agentId)
    const tool = shortTool(String(e.tool))
    if (e.agentId === undefined) await update($, turn, t => (t ? { ...t, tools: t.tools + 1 } : t))
    await update($, extra, x => {
      const found = x.toolCounts.some(c => c.name === tool)
      const counts = found
        ? x.toolCounts.map(c => (c.name === tool ? { ...c, count: c.count + 1 } : c))
        : [...x.toolCounts, { name: tool, count: 1 }]
      return { ...x, toolCounts: counts.sort((a, b) => b.count - a.count).slice(0, 40) }
    })
    await push($, {
      id, turnId: (await read($, turn))?.turnId ?? '', kind: 'tool', label: tool,
      detail: clip(describe(e as unknown as Record<string, unknown>), 160), depth, isDone: false, at: Date.now(),
    })
    const ran = await next(e)
    await patch($, id, { isDone: true, isError: ran.deny !== undefined || ran.isError === true })
    return ran
  }).catch(($, e, next) => next(e)) // the pane never blocks a tool

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      // the subagent finished: close its row
      await patch($, `agent-${e.turnId}`, { isDone: true, isError: e.reason === 'error' || e.reason === 'refusal' })
      return next(e)
    }
    {
      await update($, turn, t => (t ? { ...t, endedAt: Date.now() } : t))
      if (live) runTicker($, 30_000)
      // cost and length of the turn that just ended
      void (async () => {
        if (live) await measure($)
        const usd = (await read($, usage))?.usd
        const t = await read($, turn)
        await update($, extra, x => ({
          ...x,
          lastTurnUsd: usd !== undefined && x.turnStartUsd !== undefined ? usd - x.turnStartUsd : x.lastTurnUsd,
          lastTurnSecs: t ? Math.round(((t.endedAt ?? Date.now()) - t.startedAt) / 1000) : x.lastTurnSecs,
        }))
      })().catch(() => {})
      await push($, {
        id: `done-${e.turnId}`, turnId: e.turnId, kind: 'done',
        label: DONE_LABEL[e.reason] ?? e.reason, depth: 1, isDone: true, isError: e.reason === 'error' || e.reason === 'refusal', at: Date.now(),
      })
    }
    return next(e)
  })

  // ─── Claude's replies in the chosen color (desktop and phone) ──────────
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const tc = await read($, textColor)
    if (tc === 0 || (e.surface !== 'desktop' && e.surface !== 'mobile')) return next(e)
    const els = $.ui.resolve(e)
    if (!('Code' in els)) return next(e)
    const color = (TEXT_COLORS[tc] ?? TEXT_COLORS[0]).primary
    return drawMarkdown(els as never, e.props.text, color)
  }).catch(($, e, next) => next(e))

  // ─── Drawing ───────────────────────────────────────────────────────────
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const started = Date.now()
    // The pane's whole drawing, run below so that a failure in it is shown instead of a blank pane
    const drawPane = async () => {
    const { Box, Text, Button } = els
    const Svg = 'Svg' in els ? els.Svg : undefined
    const canSvg = Svg !== undefined
    const tc = await read($, textColor)
    const fg = (TEXT_COLORS[tc] ?? TEXT_COLORS[0]).secondary
    const list = await read($, feed)
    await read($, tick) // subscribe: each tick redraws the pane
    await read($, helperRev) // and each change of the helpers' status file
    const t = await read($, turn)
    const u = await read($, usage)
    const s = await read($, split)
    const x = await read($, extra)
    const toolCounts = mergeToolCounts(x.toolCounts) // counts kept before the short names merge in
    const opened = await read($, open)
    const hiddenNow = await read($, hidden)
    const off = (s: string) => hiddenNow.includes(s)
    const maxRows = await read($, feedMax)
    const isOpen = (k: string) => opened.includes(k)
    const toggle = (k: string) => update($, open, o => (o.includes(k) ? o.filter(v => v !== k) : [...o, k]))
    // a section header that folds out
    const Fold = (k: string, name: string, rest: string) => (
      <Button key={`fold-${k}`} plain onPress={() => toggle(k)}>
        <Text mono color={fg}>{'  '}{isOpen(k) ? '▾' : '▸'} <Text bold>{name}</Text>{rest}</Text>
      </Button>
    )
    // a section title, with room above it
    const Head = (k: string, title: string, rest: string) => (
      <Box key={`head-${k}`} marginTop={1}>
        <Text mono bold color="#f9f1a5">{title}<Text color={fg}>{rest}</Text></Text>
      </Box>
    )
    const sub = (rows: { name: string; v: string }[]) =>
      rows.map((r, i) => (
        <Text key={r.name} mono dimColor size="footnote">
          {'      '}{i === rows.length - 1 ? '└─' : '├─'} {r.name}: {r.v}
        </Text>
      ))

    const secs = t ? Math.round(((t.endedAt ?? Date.now()) - t.startedAt) / 1000) : 0
    const running = t !== null && t.endedAt === undefined

    const icon: Record<FeedNode['kind'], string> = {
      prompt: 'PS>', think: '◆', text: '¶', tool: '▸', agent: '⎇', done: '■',
    }
    const color = (n: FeedNode) =>
      n.isError ? '#e74856'
        : n.kind === 'prompt' ? '#f9f1a5'
        : n.kind === 'think' ? '#d670d6'
        : n.kind === 'tool' ? (n.isDone ? '#16c60c' : '#61d6d6')
        : n.kind === 'agent' ? '#3b78ff'
        : fg

    return (
      <Box flexDirection="column" paddingX={1} gap={1}>
        <Box flexDirection="column" borderStyle="round" borderColor="#3b78ff" paddingX={1}>
          <Text mono bold color="#f9f1a5">Windows PowerShell · Claude</Text>
          <Text mono dimColor={!running} color={running ? '#61d6d6' : undefined}>
            {t === null
              ? 'Waiting for the first prompt…'
              : `${running ? `● running ${fmtDur(secs)}` : `○ idle · last turn ${fmtDur(secs)}`} · ${t.steps} steps · ${t.tools} tools · ${fmt(t.outTokens)} tok out`}
          </Text>
          {!off('colors') && <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap={1} marginTop={1}>
            <Text mono dimColor>Text color:</Text>
            {TEXT_COLORS.map((c, i) => (
              <Button
                key={`color-${c.name}`}
                variant={i === tc ? 'primary' : 'secondary'}
                onPress={() => chooseTextColor($, i)}
              >
                <Text mono color={c.primary} bold={i === tc}>{i === tc ? `● ${c.name}` : c.name}</Text>
              </Button>
            ))}
          </Box>}
        </Box>

        {/* ── Codex / Gemini ── */}
        {!off('helpers') && delegationsBox(els as never, fg, currentStatus())}

        {/* ── Tokens ── */}
        {!off('tokens') && <Box flexDirection="column" borderStyle="round" borderColor="#3a3a3a" paddingX={1}>
          {u === null ? (
            <Text mono dimColor>Tokens: measuring…</Text>
          ) : (
            <Box flexDirection="column">
              {u.limits.map(l => (
                <Box key={l.kind} flexDirection="row" alignItems="center" gap={1}>
                  {canSvg && Svg
                    ? <Svg source={ring(l.percentUsed, limitColor(l.percentUsed))} alt={`${l.percentUsed}% used`} width={36} height={36} />
                    : null}
                  <Box flexDirection="column">
                    <Text mono bold color={limitColor(l.percentUsed)}>
                      {limitName(l.kind)}: {l.percentUsed}% used
                    </Text>
                    <Text mono dimColor size="footnote">{resetIn(l.resetsAt).replace(/^ · /, '')}</Text>
                    {(() => {
                      // burn rate, and when the limit would be hit at this pace
                      const rate = burnRate(x.history, l.kind)
                      if (rate === undefined) return <Text mono dimColor size="footnote">pace: measuring…</Text>
                      if (rate <= 0.05) return <Text mono dimColor size="footnote">pace: ~0%/h</Text>
                      const msToFull = ((100 - l.percentUsed) / rate) * 3_600_000
                      const resetMs = l.resetsAt ? new Date(l.resetsAt).getTime() - Date.now() : Infinity
                      const hits = msToFull < resetMs
                      return (
                        <Text mono size="footnote" color={hits ? '#f9a825' : '#16c60c'}>
                          pace: {rate.toFixed(1)}%/h · {hits ? `full at ~${clock(Date.now() + msToFull)} (in ${fmtHM(msToFull)})` : 'won’t hit the limit before reset'}
                        </Text>
                      )
                    })()}
                  </Box>
                </Box>
              ))}
              {u.limits.length === 0 && <Text mono dimColor>Rate limits: none reported yet</Text>}

              {Head('ctx', 'Context', `: ${fmt(u.contextTokens)} / ${fmt(u.window)} (${Math.round((u.contextTokens / Math.max(1, u.window)) * 100)}%)`)}
              {u.model !== '' && (
                <Text mono dimColor size="footnote">
                  {'  '}model: {u.model}
                  {u.autoCompactOn && u.autoCompactAt
                    ? ` · auto-compact at ${fmt(u.autoCompactAt)} (${fmt(Math.max(0, u.autoCompactAt - u.contextTokens))} left)`
                    : ' · auto-compact off'}
                </Text>
              )}
              {u.categories.map((c, i) => {
                const last = i === u.categories.length - 1 && u.free === 0
                const branch = last ? '└─' : '├─'
                // fold-outs for the categories that have a list behind them
                if (/^MCP tools/i.test(c.name) && u.mcpServers.length > 0) {
                  return (
                    <Box key={c.name} flexDirection="column">
                      {Fold('mcp', c.name, `: ${fmt(c.tokens)} (${u.mcpServers.length} servers)`)}
                      {isOpen('mcp') && sub(u.mcpServers.map(m => ({ name: m.name, v: `${fmt(m.tokens)} · ${m.tools} tools` })))}
                    </Box>
                  )
                }
                if (/^Memory/i.test(c.name) && u.memory.length > 0) {
                  return (
                    <Box key={c.name} flexDirection="column">
                      {Fold('mem', c.name, `: ${fmt(c.tokens)} (${u.memory.length} files)`)}
                      {isOpen('mem') && sub(u.memory.map(m => ({ name: m.name, v: fmt(m.tokens) })))}
                    </Box>
                  )
                }
                if (/^Skills/i.test(c.name) && u.skills.length > 0) {
                  return (
                    <Box key={c.name} flexDirection="column">
                      {Fold('skills', c.name, `: ${fmt(c.tokens)} (${u.skillsIncluded}/${u.skillsTotal} skills)`)}
                      {isOpen('skills') && sub(u.skills.slice(0, 15).map(m => ({ name: m.name, v: fmt(m.tokens) })))}
                    </Box>
                  )
                }
                return (
                  <Text key={c.name} mono color={fg}>
                    {'  '}{branch} <Text bold>{c.name}</Text>: {fmt(c.tokens)}
                  </Text>
                )
              })}
              {u.free > 0 && <Text mono dimColor>{'  '}└─ <Text bold>Free space</Text>: {fmt(u.free)}</Text>}

              {Head('total', 'Tokens since opened', `: ${fmt(s.input + s.cacheRead + s.cacheWrite + s.thinking + s.text + s.tools)}`)}
              <Text mono color={fg}>{'  '}├─ <Text bold>Input (new)</Text>: {fmt(s.input)}</Text>
              <Text mono color={fg}>{'  '}├─ <Text bold>Cache read</Text>: {fmt(s.cacheRead)}</Text>
              <Text mono color={fg}>{'  '}├─ <Text bold>Cache write</Text>: {fmt(s.cacheWrite)}</Text>
              <Text mono color={fg}>{'  '}└─ <Text bold>Output</Text>: {fmt(s.thinking + s.text + s.tools)}</Text>
              <Text mono color="#d670d6">
                {'      '}├─ <Text bold>Thinking</Text> ≈ {fmt(s.thinking)}{s.thinkingHidden ? '  (text hidden by the API)' : ''}
              </Text>
              <Text mono color={fg}>{'      '}├─ <Text bold>Text</Text> ≈ {fmt(s.text)}</Text>
              <Text mono color="#61d6d6">{'      '}└─ <Text bold>Tool calls</Text> ≈ {fmt(s.tools)}</Text>
              {(() => {
                const read = s.cacheRead + s.cacheWrite + s.input
                return read > 0
                  ? <Text mono dimColor size="footnote">{'  '}cache hit rate: {Math.round((s.cacheRead / read) * 100)}% of input read from cache</Text>
                  : null
              })()}

              {toolCounts.length > 0 && (
                <Box flexDirection="column">
                  {Fold('tools', 'Tools used', `: ${toolCounts.reduce((a, c) => a + c.count, 0)} calls`)}
                  {isOpen('tools')
                    ? sub(toolCounts.slice(0, 15).map(c => ({ name: c.name, v: `${c.count}×` })))
                    : <Text mono dimColor size="footnote">{'      '}{toolCounts.slice(0, 4).map(c => `${c.name} ${c.count}×`).join(' · ')}</Text>}
                </Box>
              )}

              {u.usd !== undefined && (
                <Box flexDirection="column">
                  {Head('cost', 'Cost', ` (API-equivalent estimate): $${u.usd.toFixed(2)}`)}
                  {x.lastTurnUsd !== undefined && (
                    <Text mono color={fg}>{'  '}├─ <Text bold>Last turn</Text>: ${x.lastTurnUsd.toFixed(2)}{x.lastTurnSecs !== undefined ? ` in ${fmtDur(x.lastTurnSecs)}` : ''}</Text>
                  )}
                  {x.runStartAt !== undefined && x.runStartUsd !== undefined && Date.now() - x.runStartAt > 60_000 && (
                    <Text mono color={fg}>
                      {'  '}└─ <Text bold>Since opened</Text>: {fmtHM(Date.now() - x.runStartAt)} · ${(u.usd - x.runStartUsd).toFixed(2)} · ${(((u.usd - x.runStartUsd) / (Date.now() - x.runStartAt)) * 3_600_000).toFixed(2)}/h
                    </Text>
                  )}
                </Box>
              )}
            </Box>
          )}
        </Box>}

        {!off('feed') && list.length === 0 && <Text mono dimColor>PS C:\Claude&gt; _</Text>}

        {!off('feed') && <Box flexDirection="column">
          {uniqueKeys(newestFirst(maxRows > 0 ? list.slice(-maxRows) : list)).map(({ node: n, key }) => {
            const indent = n.depth === 0 ? '' : '  '.repeat(n.depth - 1) + '├─ '
            const status = n.kind === 'prompt' || n.kind === 'done' ? '' : n.isDone ? (n.isError ? ' ✗' : ' ✓') : ' …'
            return (
              <Box key={key} flexDirection="column" marginTop={n.kind === 'prompt' ? 1 : 0}>
                <Text mono color={color(n)} bold={n.kind === 'prompt'}>
                  {indent}{icon[n.kind]} {n.kind === 'prompt' ? `C:\\Claude> ${n.label}` : n.label}{status}
                </Text>
                {n.detail !== undefined && n.detail !== '' && (
                  <Text mono dimColor italic={n.kind === 'think'} size="footnote">
                    {/* one line, like every other row: line breaks in thinking text kept the app from painting the pane */}
                    {'  '.repeat(Math.max(1, n.depth + 1))}{n.kind === 'think' ? `…${clip(n.detail.slice(-400), 400)}` : clip(n.detail, 220)}
                  </Text>
                )}
              </Box>
            )
          })}
        </Box>}
      </Box>
    )
    }

    try {
      const tree = await drawPane()
      renderCount++
      lastRenderAt = Date.now()
      lastRenderMs = lastRenderAt - started
      lastRenderError = ''
      return tree
    } catch (err) {
      // never leave the pane blank: say what failed
      lastRenderError = String((err as Error)?.message ?? err).replace(/\s+/g, ' ').slice(0, 300)
      renderCount++
      lastRenderAt = Date.now()
      const { Box, Text } = els
      return (
        <Box flexDirection="column" paddingX={1} gap={1}>
          <Text mono bold color="#f9f1a5">Windows PowerShell · Claude</Text>
          <Text mono color="#e74856">The activity pane could not draw: {lastRenderError}</Text>
          <Text mono dimColor>Type /activity to retry. Its reply says what the mod sees.</Text>
        </Box>
      )
    }
  })
}

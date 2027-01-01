// The mod's hooks: what each event of the session adds to the pane, and the
// timers that keep it live. The drawing is in pane.tsx, the log's logic in feed.ts.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Extra, FeedNode, OutSplit, TurnInfo, UsageInfo, Waiting } from '../types'
import { appendReadings, clip, count, fmt, fmtDur, shortTool, splitOutput } from './calc.js'
import { anyActive, checkPids, currentStatus, readStatus } from './delegations.js'
import { addNode, closeLoop, describeTool, draftDetail, isTyped, keepTurns, pastFeed, promptLabel } from './feed.js'
import { applyLook, mustDrawReplies, savedColor, TEXT_COLORS } from './look.js'
import { drawMarkdown } from './markdown.js'
import { drawPane, drawWidget, type View } from './pane.js'
import { refreshTotals, type Totals } from './totals.js'

// ─── What the pane shows: values the engine keeps for the session ────────
// Writing one redraws the pane. A new `shape` makes a value an older version
// left start over.
const feed = atom({ plugin: 'enhanced-session-info', key: 'feed' } as const, [] as FeedNode[], { shape: 'feed-2' })
const turn = atom({ plugin: 'enhanced-session-info', key: 'turn' } as const, null as TurnInfo | null, { shape: 'turn-1' })
const usage = atom({ plugin: 'enhanced-session-info', key: 'usage' } as const, null as UsageInfo | null, { shape: 'usage-3' })
const waiting = atom({ plugin: 'enhanced-session-info', key: 'waiting' } as const, null as Waiting | null, { shape: 'waiting-1' })
const totals = atom({ plugin: 'enhanced-session-info', key: 'totals' } as const, null as Totals | null, { shape: 'totals-2' })

const EXTRA0: Extra = { history: [], toolCounts: [] }
const extra = atom({ plugin: 'enhanced-session-info', key: 'extra' } as const, EXTRA0, { shape: 'extra-1' })

const ZERO: OutSplit = { thinking: 0, text: 0, tools: 0, input: 0, cacheRead: 0, cacheWrite: 0, thinkingHidden: false }
const split = atom({ plugin: 'enhanced-session-info', key: 'split' } as const, ZERO, { shape: 'split-2' })

// The text color picked in the pane: kept across sessions in $.store, mirrored here
const textColor = atom({ plugin: 'enhanced-session-info', key: 'textColor' } as const, 0, { shape: 'text-1' })
// The fold-out parts that are open
const open = atom({ plugin: 'enhanced-session-info', key: 'open' } as const, [] as string[], { shape: 'open-1' })
// Sections hidden with /activity hide <section>
const SECTIONS = ['totals', 'colors', 'helpers', 'tokens', 'feed'] as const
const hidden = atom({ plugin: 'enhanced-session-info', key: 'hidden' } as const, [] as string[], { shape: 'hidden-1' })
// How many log rows to draw, set with /activity feed <n|all>: 0 the usual number, -1 all
const feedMax = atom({ plugin: 'enhanced-session-info', key: 'feedMax' } as const, 0, { shape: 'feedmax-2' })
// Redraws: the clock's tick, and each change of the helpers' status file
const tick = atom({ plugin: 'enhanced-session-info', key: 'tick' } as const, 0, { shape: 'tick-1' })
const helperRev = atom({ plugin: 'enhanced-session-info', key: 'helperRev' } as const, 0, { shape: 'helper-1' })

const PANE = 'ps-activity'
const TITLE = 'PS> Activity'
const WORKING = 1000 // the pane's clock while Claude or a helper works
const RESTING = 30_000 // ...and otherwise (for the countdowns)

// Keeping the pane up to date never gets in the way of the session: a failure here costs one update
const quiet = async (work: () => Promise<unknown>): Promise<void> => { try { await work() } catch { /* the next update repairs it */ } }

// ─── The log ─────────────────────────────────────────────────────────────
/** Adds a row and answers the id it got. */
async function push($: EngineInterface, node: FeedNode): Promise<string> {
  let id = node.id
  await update($, feed, list => { const added = addNode(list, node); id = added.id; return added.list })
  return id
}
const patch = ($: EngineInterface, id: string, fields: Partial<FeedNode>) =>
  update($, feed, list => list.map(n => (n.id === id ? { ...n, ...fields } : n)))

// A subagent's rows belong to the main turn that is running
const mainTurnId = async ($: EngineInterface, fallback: string) => (await read($, turn))?.turnId ?? fallback

/** A subagent's own row: added once, then filled in, whichever event comes first. */
async function agentRow($: EngineInterface, agentId: string, about: Partial<FeedNode>, launchedBy?: string) {
  const turnId = await mainTurnId($, agentId)
  await update($, feed, list => {
    // the call that launched it says the same thing twice: its row gives way
    const rest = launchedBy ? list.filter(n => !(n.id === launchedBy && (n.label === 'Agent' || n.label === 'Task'))) : list
    if (rest.some(n => n.kind === 'agent' && n.agentId === agentId)) return rest.map(n => (n.kind === 'agent' && n.agentId === agentId ? { ...n, ...about } : n))
    return addNode(rest, { id: `agent-${agentId}`, turnId, kind: 'agent', label: 'subagent', isDone: false, at: Date.now(), agentId, ...about }).list
  })
}

/** A session opened again starts with an empty pane: read its last turns back from the conversation. */
async function restoreLog($: EngineInterface) {
  if ((await read($, feed)).length > 0) return
  let rows = await $.session.messages({ last: 400 })
  // a long turn can hide the message that began it: look as far back as there is
  if (Array.isArray(rows) && rows.length >= 400 && !rows.some(isTyped)) rows = await $.session.messages()
  if (!Array.isArray(rows)) return
  const past = pastFeed(rows)
  if (past.length > 0) await update($, feed, list => (list.length > 0 ? list : past))
}

/** The color picked in another session since, if any. */
async function syncColor($: EngineInterface) {
  const color = await savedColor($)
  if (color === (await read($, textColor))) return
  await update($, textColor, () => color)
  await applyLook($, color)
}
async function pickColor($: EngineInterface, color: number) {
  await update($, textColor, () => color)
  await $.store.set('textColor', color)
  await applyLook($, color)
}

// ─── The clock ───────────────────────────────────────────────────────────
let ticker: Timer | undefined
let tickerMs = 0
function runTicker($: EngineInterface, ms: number) {
  if (ticker && tickerMs === ms) return
  ticker?.cancel()
  tickerMs = ms
  ticker = $.clock.every(ms, () => { void update($, tick, n => (n + 1) % 1_000_000).catch(() => {}) })
}

// ─── Usage: limits, cost, context ────────────────────────────────────────
// During a turn the cheap figures come at most every 3 s, the context
// breakdown (a local estimate: no request is sent) at most every 20 s.
let lastMeasure = 0
let lastFullMeasure = 0
function measureSoon($: EngineInterface) {
  const now = Date.now()
  if (now - lastMeasure < 3000) return
  lastMeasure = now
  void quiet(() => measure($, now - lastFullMeasure >= 20_000))
}

const idOf = (c: { id?: string; name: string }) =>
  c.id ?? (/^MCP tools/i.test(c.name) ? 'mcp_tools' : /^Memory/i.test(c.name) ? 'memory_files' : /^Skills/i.test(c.name) ? 'skills' : c.name)

async function measure($: EngineInterface, full = true) {
  const whole = full || (await read($, usage)) === null
  if (whole) lastFullMeasure = Date.now()
  const u = await $.session.usage(whole ? { breakdown: 'summary' } : undefined)
  const now = {
    window: u.context.window,
    limits: u.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt })),
    usd: u.cost?.usd,
    cache: u.promptCache && { ttl: u.promptCache.ttl, expiresAt: u.promptCache.expiresAt, recacheTokens: u.promptCache.recacheTokens },
  }
  if (!whole) {
    await update($, usage, p => (p === null ? p : { ...p, ...now, contextTokens: u.context.tokens ?? p.contextTokens }))
  } else {
    const b = u.context.breakdown
    const servers = new Map<string, { tokens: number; tools: number }>()
    for (const t of b?.mcpTools ?? []) {
      if (!t.isLoaded) continue
      const s = servers.get(t.serverName) ?? { tokens: 0, tools: 0 }
      servers.set(t.serverName, { tokens: s.tokens + t.tokens, tools: s.tools + 1 })
    }
    await update($, usage, () => ({
      ...now,
      contextTokens: u.context.tokens ?? b?.totalTokens ?? 0,
      categories: (b?.categories ?? []).filter(c => c.kind === 'used' && c.tokens > 0).map(c => ({ id: idOf(c), name: c.name, tokens: c.tokens })),
      free: (b?.categories ?? []).filter(c => c.kind === 'free').reduce((a, c) => a + c.tokens, 0),
      startedAt: u.startedAt,
      model: b?.modelLabel ?? b?.model ?? '',
      autoCompactAt: b?.autoCompactThreshold,
      autoCompactOn: b?.isAutoCompactEnabled ?? false,
      mcpServers: [...servers].map(([name, s]) => ({ name, ...s })).sort((x, y) => y.tokens - x.tokens),
      memory: (b?.memoryFiles ?? []).map(f => ({ name: f.path.split(/[\\/]/).slice(-2).join('/'), tokens: f.tokens })),
      skills: (b?.skills?.skillFrontmatter ?? []).map(s => ({ name: s.name, tokens: s.tokens })).sort((x, y) => y.tokens - x.tokens),
      skillsIncluded: b?.skills?.includedSkills ?? 0,
      skillsTotal: b?.skills?.totalSkills ?? 0,
    }))
  }
  // the limit readings of the last 3 hours (for the pace), and where cost stood when this run began
  const at = Date.now()
  await update($, extra, x => ({
    ...x,
    runStartAt: x.runStartAt ?? at,
    runStartUsd: x.runStartUsd ?? u.cost?.usd,
    history: appendReadings(x.history, at, u.rateLimits.map(r => ({ kind: r.kind, p: r.percentUsed }))),
  }))
}

// ─── Token totals of every session here ──────────────────────────────────
let totalsPoll: Timer | undefined
let totalsRetry: Timer | undefined
function startTotalsPoll($: EngineInterface) {
  totalsPoll?.cancel()
  const show = async (t: Totals) => { await update($, totals, () => t) }
  const run = () => quiet(async () => {
    const t = await refreshTotals($, show)
    if (t) await show(t)
    // the first count is still going, here or in another session: look again soon
    totalsRetry?.cancel()
    totalsRetry = live && (t === null || t.pct !== undefined) ? $.clock.after(5000, () => void run()) : undefined
  })
  $.clock.after(500, () => void run()) // after the pane has drawn
  totalsPoll = $.clock.every(60_000, () => void run())
}

// ─── Codex / Gemini: their status file, every second ─────────────────────
let helperPoll: Timer | undefined
let polling = false
function startHelperPoll($: EngineInterface) {
  helperPoll?.cancel()
  helperPoll = $.clock.every(1000, () => {
    if (polling) return
    polling = true
    void quiet(async () => {
      const { status, changed } = await readStatus($)
      const pidsChanged = await checkPids($, status)
      if (changed || pidsChanged) await update($, helperRev, n => (n + 1) % 1_000_000)
      if (live) runTicker($, anyActive(status) || (await isRunning($)) ? WORKING : RESTING)
    }).finally(() => { polling = false })
  })
}
const isRunning = async ($: EngineInterface) => { const t = await read($, turn); return t !== null && t.endedAt === undefined }

// ─── The pane ────────────────────────────────────────────────────────────
// Open the pane when it is gone or waits undrawn. A second open of a pane that
// is up and drawing redraws it (a flicker), so that only happens when forced.
async function ensurePane($: EngineInterface, force = false) {
  try {
    const pane = (await $.ui.panes()).find(p => p.id === PANE)
    if (!pane || !pane.isPlaced || force) await $.ui.open({ id: PANE, title: TITLE })
  } catch {
    // no surface yet: session.attach or the surface watch tries again
  }
}

// A pane can be listed by the engine and never drawn (seen in a resumed
// session): the app then shows "has not drawn in this pane". So the mod counts
// its draws, and a pane still undrawn a few seconds after the window connects
// is opened again, once.
const drawn = { count: 0, at: 0, ms: 0, error: '' }
let drawCheck: Timer | undefined
function checkDrawnSoon($: EngineInterface) {
  drawCheck?.cancel()
  const before = drawn.count
  drawCheck = $.clock.after(3000, () => {
    if (drawn.count !== before) return
    void quiet(async () => {
      const pane = (await $.ui.panes()).find(p => p.id === PANE)
      // reopen a pane that is gone, waiting, or shown but blank; leave a background tab alone
      if (!pane || !pane.isPlaced || pane.isShown) await ensurePane($, true)
    })
  })
}

// ─── Live only while a window shows the session ──────────────────────────
// The desktop app attaches a surface, a script run (`claude -p`) never does.
// `isInteractive` can't tell them apart: the app runs Claude Code in SDK mode,
// which reports false just like a script.
let live = false
async function hasSurface($: EngineInterface): Promise<boolean> {
  try { return (await $.session.surfaces()).length > 0 } catch { return false }
}
function goLive($: EngineInterface) {
  if (live) return
  live = true
  surfaceWatch?.cancel()
  void ensurePane($)
  checkDrawnSoon($)
  void quiet(() => restoreLog($))
  void quiet(() => measure($))
  void quiet(async () => runTicker($, (await isRunning($)) ? WORKING : RESTING))
  startHelperPoll($)
  startTotalsPoll($)
}
/** The window went to another session: nobody sees the pane, so its timers rest until one is back. */
function rest($: EngineInterface) {
  live = false
  for (const t of [ticker, helperPoll, totalsPoll, totalsRetry, drawCheck]) t?.cancel()
  ticker = helperPoll = totalsPoll = totalsRetry = drawCheck = undefined
  watchForSurface($)
}

// Should no attach event come, a light check every 2 s starts the live work
// once a window is there (a script run never gets one; it just keeps checking).
let surfaceWatch: Timer | undefined
function watchForSurface($: EngineInterface) {
  surfaceWatch?.cancel()
  surfaceWatch = $.clock.every(2000, () => {
    if (live) { surfaceWatch?.cancel(); return }
    void hasSurface($).then(has => { if (has) goLive($) })
  })
}

const DONE_LABEL: Record<string, string> = { answer: 'answered', aborted: 'stopped', error: 'ended by an API error', refusal: 'refused' }

export const register: Register = on => {
  // ─── The session ───────────────────────────────────────────────────────
  on('session.start', async ($, e, next) => {
    await quiet(async () => {
      const color = await savedColor($)
      await update($, textColor, () => color)
      await applyLook($, color)
    })
    await $.command.register({ name: 'activity', description: 'Open the live Claude activity pane' })
    if (e.isInteractive || e.surface !== null || (await hasSurface($))) goLive($)
    else watchForSurface($)
    return next(e)
  })

  // /clear starts a new conversation: the pane starts over too (the limit
  // history and the text color stay, they are not about the conversation)
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await quiet(async () => {
        await update($, feed, () => [])
        await update($, turn, () => null)
        await update($, waiting, () => null)
        await update($, split, () => ZERO)
        await update($, extra, x => ({ history: x.history, toolCounts: [] }))
      })
    }
    return next(e)
  })

  // The app attaches after the session starts: the pane opened then is kept
  // and drawn on its own, so only open it if it is really gone.
  on('session.attach', async ($, e, next) => {
    goLive($) // the first window to attach starts the live work
    void ensurePane($)
    checkDrawnSoon($)
    void quiet(() => syncColor($))
    return next(e)
  })
  on('session.detach', async ($, e, next) => {
    $.clock.after(1500, () => { void quiet(async () => { if (live && !(await hasSurface($))) rest($) }) })
    return next(e)
  })

  // Claude waits on the person: a permission, or an answer
  on('session.state', async ($, e, next) => {
    await quiet(async () => {
      const w = await read($, waiting)
      if (e.status === 'waiting') {
        if (w === null || w.for !== (e.waitingFor ?? '')) await update($, waiting, () => ({ for: e.waitingFor ?? '', since: Date.now() }))
      } else if (w !== null) await update($, waiting, () => null)
    })
    return next(e)
  })

  // After each turn, and when a rate-limit window moves a point
  on('session.measure', async ($, e, next) => {
    if (live) void quiet(() => measure($, false))
    return next(e)
  })

  on('classic.PreCompact', async ($, e, next) => {
    await quiet(async () => push($, {
      id: `compact-${Date.now()}`, turnId: await mainTurnId($, 'compact'), kind: 'compact', label: 'compacting the conversation',
      title: e.trigger === 'manual' ? 'you asked for it' : 'the context is full', isDone: false, at: Date.now(),
    }))
    return next(e)
  }).catch(($, e, next) => next(e))
  on('classic.PostCompact', async ($, e, next) => {
    await quiet(() => update($, feed, list => list.map(n => (n.kind === 'compact' && !n.isDone ? { ...n, isDone: true, endedAt: Date.now() } : n))))
    if (live) void quiet(() => measure($))
    return next(e)
  }).catch(($, e, next) => next(e))

  // ─── Turns ─────────────────────────────────────────────────────────────
  on('turn.start', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId !== undefined) {
      await quiet(async () => {
        const known = (await read($, feed)).some(n => n.kind === 'agent' && n.agentId === agentId)
        // woken again, or new: the list knows its type and task
        const info = known ? undefined : (await $.agent.list().catch(() => [])).find(a => a.id === agentId)
        await agentRow($, agentId, {
          isDone: false, endedAt: undefined, isError: undefined, note: undefined,
          ...(!known && { label: info?.type ?? 'subagent', title: clip(info?.description || e.text, 90) }),
        })
      })
      return next(e)
    }
    // Every new message brings the pane back if it was closed
    if (!live && (await hasSurface($))) goLive($)
    if (live) {
      void ensurePane($)
      runTicker($, WORKING)
      void quiet(() => syncColor($))
    }
    await quiet(async () => {
      const now = Date.now()
      await update($, turn, () => ({ turnId: e.turnId, startedAt: now, tools: 0, steps: 0, outTokens: 0 }))
      const usdNow = (await read($, usage))?.usd
      await update($, extra, x => ({ ...x, turnStartUsd: usdNow }))
      await update($, feed, list => keepTurns(closeLoop(list, undefined, now), 2)) // with this one, the last 3 turns
      await push($, { id: `prompt-${e.turnId}`, turnId: e.turnId, kind: 'prompt', label: promptLabel(e.text), isDone: true, at: now })
    })
    return next(e)
  })

  // Each model request: its thinking, its text and the calls it writes, block by block
  on('turn.step', async function* ($, e, next) {
    const agentId = e.agentId
    let turnId = e.turnId
    await quiet(async () => {
      if (agentId === undefined) await update($, turn, t => (t ? { ...t, steps: t.steps + 1, model: e.model, effort: e.effort === undefined ? undefined : String(e.effort) } : t))
      else turnId = await mainTurnId($, e.turnId)
      await update($, feed, list => closeLoop(list, agentId, Date.now()))
    })

    let row: { id: string; index: number; kind: 'think' | 'text' | 'tool'; buf: string; chars: number } | undefined
    let lastFlush = 0
    let textChars = 0
    let toolChars = 0
    let sawThinking = false
    let hidThinking = false
    let lastThought = '' // the last thinking row of this answer
    const detail = () => (row!.kind === 'think' ? row!.buf.slice(-1200) : row!.kind === 'text' ? clip(row!.buf, 300) : draftDetail(row!.chars))
    const close = async () => {
      if (!row) return
      const { id, kind, buf } = row
      const end = Date.now()
      const isHidden = kind === 'think' && buf.trim() === ''
      if (isHidden) hidThinking = true
      // a call stays a draft until the engine runs it
      const last = kind === 'tool' ? { detail: undefined } : { detail: detail(), isDone: true, endedAt: end, ...(kind === 'text' && { label: 'wrote' }), ...(isHidden && { label: 'thinking (text hidden by the API)' }) }
      row = undefined
      await patch($, id, last)
    }
    const begin = async (kind: 'think' | 'text' | 'tool', index: number, id: string, label: string) => {
      await close()
      row = { id, index, kind, buf: '', chars: 0 }
      lastFlush = Date.now()
      row.id = await push($, { id, turnId, kind, label, isDone: false, at: Date.now(), agentId, ...(kind === 'tool' && { isDraft: true }) })
      if (kind === 'think') lastThought = row.id
    }
    const flush = async () => {
      if (!row || Date.now() - lastFlush < 350) return
      lastFlush = Date.now()
      await patch($, row.id, { detail: detail() })
    }

    for await (const c of next(e)) {
      await quiet(async () => {
        if (c.kind === 'thinking') {
          sawThinking = true
          if (row?.index !== c.index || row.kind !== 'think') await begin('think', c.index, `think-${e.turnId}-${e.index}-${c.index}`, 'thinking')
          row!.buf += c.text
          await flush()
        } else if (c.kind === 'text') {
          if (row?.index !== c.index || row.kind !== 'text') await begin('text', c.index, `text-${e.turnId}-${e.index}-${c.index}`, 'writing')
          row!.buf += c.text
          textChars += c.text.length
          await flush()
        } else if (c.kind === 'tool') {
          await begin('tool', c.index, `tool-${c.id}`, shortTool(c.name))
        } else if (c.kind === 'input') {
          toolChars += c.json.length
          if (row?.kind === 'tool' && row.index === c.index) { row.chars += c.json.length; await flush() }
        } else if (c.kind === 'stop') {
          await close()
          const u = c.usage
          const out = u?.output_tokens ?? 0
          if (agentId === undefined && out > 0) await update($, turn, t => (t ? { ...t, outTokens: t.outTokens + out } : t))
          if (u) {
            const part = splitOutput(out, textChars, toolChars, sawThinking)
            // how much it thought is known now, even when the text is hidden
            if (lastThought !== '' && part.thinking >= 50) await patch($, lastThought, { title: `≈ ${fmt(part.thinking)} tokens` })
            await update($, split, s => ({
              thinking: s.thinking + part.thinking,
              text: s.text + part.text,
              tools: s.tools + part.tools,
              input: s.input + u.input_tokens,
              cacheRead: s.cacheRead + u.cache_read_input_tokens,
              cacheWrite: s.cacheWrite + u.cache_creation_input_tokens,
              thinkingHidden: s.thinkingHidden || hidThinking,
            }))
          }
          // each response carries fresh 5h / 7-day readings and a new context size
          if (live) measureSoon($)
        }
      })
      yield c
    }
    await quiet(close)
  })

  // Tool calls: the row the model wrote starts to run, and closes when the result comes back
  on('tool.call', async ($, e, next) => {
    const agentId = e.agentId
    const tool = shortTool(String(e.tool))
    let id = `tool-${e.tool_use_id}`
    await quiet(async () => {
      const about = describeTool(String(e.tool), e as unknown as Record<string, unknown>)
      const turnId = await mainTurnId($, '')
      const at = Date.now()
      const wanted = id
      await update($, feed, list => {
        const draft = list.find(n => n.id === wanted && n.isDraft)
        if (draft) return list.map(n => (n === draft ? { ...n, isDraft: undefined, detail: undefined, ...about, at } : n))
        const added = addNode(list, { id: wanted, turnId, kind: 'tool', label: tool, ...about, isDone: false, at, agentId })
        id = added.id
        return added.list
      })
      if (agentId === undefined) await update($, turn, t => (t ? { ...t, tools: t.tools + 1 } : t))
      await update($, extra, x => {
        const counts = x.toolCounts.some(c => c.name === tool)
          ? x.toolCounts.map(c => (c.name === tool ? { ...c, count: c.count + 1 } : c))
          : [...x.toolCounts, { name: tool, count: 1 }]
        return { ...x, toolCounts: counts.sort((a, b) => b.count - a.count).slice(0, 40) }
      })
    })
    const ran = await next(e)
    await quiet(() => {
      const wrong = ran.deny ?? (ran.isError ? ran.text || 'failed' : undefined)
      return patch($, id, { isDone: true, endedAt: Date.now(), ...(wrong !== undefined && { isError: true, note: clip(wrong, 180) }) })
    })
    return ran
  }).catch(($, e, next) => next(e)) // the pane never blocks a tool

  // A subagent starts: its type and task name its row
  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    if (r.agentId !== undefined) {
      const agentId = r.agentId
      await quiet(() => agentRow($, agentId, { label: e.subagentType || 'subagent', title: clip(e.description || e.prompt, 90) }, e.tool_use_id ? `tool-${e.tool_use_id}` : undefined))
    }
    return r
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const now = Date.now()
    const agentId = e.agentId
    const why = e.reason === 'aborted' ? 'stopped' : undefined
    const failed = e.reason === 'error' || e.reason === 'refusal'
    if (agentId !== undefined) {
      // the subagent finished: close its row
      await quiet(() => update($, feed, list => closeLoop(list, agentId, now, why).map(n =>
        n.kind === 'agent' && n.agentId === agentId ? { ...n, isDone: true, endedAt: now, ...((failed || why) && { isError: true, note: DONE_LABEL[e.reason] }) } : n)))
      return next(e)
    }
    const id = `done-${e.turnId}`
    await quiet(async () => {
      await update($, turn, t => (t ? { ...t, endedAt: now } : t))
      await update($, waiting, () => null)
      await update($, feed, list => closeLoop(list, undefined, now, why))
      const t = await read($, turn)
      const title = t ? `${fmtDur((now - t.startedAt) / 1000)} · ${count(t.tools, 'tool')} · ${fmt(t.outTokens)} tok out` : undefined
      await push($, { id, turnId: e.turnId, kind: 'done', label: DONE_LABEL[e.reason] ?? e.reason, title, isDone: true, isError: failed || undefined, at: now })
    })
    if (live) runTicker($, RESTING)
    // what the turn that just ended cost
    void quiet(async () => {
      if (live) await measure($)
      const usd = (await read($, usage))?.usd
      const t = await read($, turn)
      const from = (await read($, extra)).turnStartUsd
      const cost = usd !== undefined && from !== undefined ? usd - from : undefined
      await update($, extra, x => ({
        ...x,
        lastTurnUsd: cost ?? x.lastTurnUsd,
        lastTurnSecs: t ? Math.round(((t.endedAt ?? now) - t.startedAt) / 1000) : x.lastTurnSecs,
      }))
      if (cost !== undefined && cost > 0) await update($, feed, list => list.map(n => (n.id === id && n.title ? { ...n, title: `${n.title} · ~$${cost.toFixed(2)}` } : n)))
    })
    return next(e)
  })

  // ─── /activity: (re)open the pane, and say what the mod sees ───────────
  on('command.run', { command: 'activity' }, async ($, e) => {
    // minimal | hide <section> | show <section|all> | feed <n|all> | dump
    const [verb, what] = String(e.args ?? '').trim().toLowerCase().split(/\s+/)
    let note = ''
    if (verb === 'minimal') {
      await update($, hidden, () => [...SECTIONS])
      note = 'Showing the header only. /activity show all brings everything back.'
    } else if ((verb === 'hide' || verb === 'show') && what) {
      const names: string[] = what === 'all' ? [...SECTIONS] : SECTIONS.filter(s => s === what)
      if (names.length === 0) note = `Unknown section "${what}". Sections: ${SECTIONS.join(', ')}.`
      else {
        await update($, hidden, h => (verb === 'hide' ? [...new Set([...h, ...names])] : h.filter(x => !names.includes(x))))
        note = `${verb === 'hide' ? 'Hidden' : 'Showing'}: ${names.join(', ')}.`
      }
    } else if (verb === 'feed' && what) {
      const n = what === 'all' ? -1 : Math.max(1, Math.floor(Number(what)))
      if (Number.isNaN(n)) note = 'Use /activity feed <number> or /activity feed all.'
      else {
        await update($, feedMax, () => n)
        note = n < 0 ? 'Log: all rows.' : `Log: the newest ${n} rows.`
      }
    } else if (verb === 'dump') {
      // the log's rows, as the pane gets them, to a file in the temp folder (for debugging a blank pane)
      const tmp = (await $.env.get('TEMP')) ?? (await $.env.get('TMPDIR')) ?? '.'
      const path = `${tmp}\\enhanced-session-info-feed.json`
      try {
        await $.fs.write(path, JSON.stringify(await read($, feed), null, 1))
        note = `Log rows saved to ${path}`
      } catch (err) {
        note = `Could not save the log rows (${clip((err as Error)?.message ?? err, 120)})`
      }
    } else if (verb) {
      note = `Unknown option "${verb}". Try: /activity minimal, /activity hide <${SECTIONS.join('|')}>, /activity show all, /activity feed <n|all>, /activity dump.`
    }
    if (!live && (await hasSurface($))) goLive($)
    let opened = 'reopened'
    try {
      await $.ui.open({ id: PANE, title: TITLE })
    } catch (err) {
      opened = `could not open (${clip((err as Error)?.message ?? err, 120)})`
    }
    const surfaces = await $.session.surfaces().catch(() => [] as const)
    const pane = (await $.ui.panes().catch(() => [])).find(p => p.id === PANE)
    const tot = await read($, totals)
    const rows = await read($, feed)
    const lines = [
      `Activity pane ${opened}.`,
      `live: ${live ? 'yes' : 'no'} · windows attached: ${surfaces.length ? surfaces.join(', ') : 'none'}`,
      `pane: ${pane ? `${pane.isPlaced ? 'placed' : 'waiting'}, ${pane.isShown ? 'shown' : 'in a background tab'}` : 'not listed'}`,
      `drawn: ${drawn.count} times, last ${drawn.at === 0 ? 'never' : `${Math.round((Date.now() - drawn.at) / 1000)} s ago (${drawn.ms} ms)`}`,
      `last drawing error: ${drawn.error || 'none'}`,
      `helpers status file: ${currentStatus() ? 'read' : 'not found (the Helpers box stays hidden)'}`,
      `hidden sections: ${(await read($, hidden)).join(', ') || 'none'}`,
      `token totals: ${tot === null ? 'not counted yet' : tot.pct !== undefined ? `first count at ${tot.pct}%` : `${tot.files} transcripts, counted ${Math.round((Date.now() - tot.at) / 1000)} s ago`}`,
      `feed: ${rows.length} rows, ${rows.length - new Set(rows.map(r => r.id)).size} repeated ids, ${rows.reduce((a, r) => a + r.label.length + (r.title?.length ?? 0) + (r.detail?.length ?? 0), 0)} characters`,
    ]
    return { text: (note ? note + '\n' : '') + lines.join('\n') }
  })

  // ─── Drawing ───────────────────────────────────────────────────────────
  // Claude's replies in the chosen color, where the app can't color them itself
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const color = await read($, textColor)
    if (!mustDrawReplies(e.surface, color)) return next(e)
    const els = $.ui.resolve(e)
    return 'Code' in els ? drawMarkdown(els as never, e.props.text, (TEXT_COLORS[color] ?? TEXT_COLORS[0]).primary) : next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const started = Date.now()
    drawn.count++
    try {
      // each value read here redraws the pane when it changes; the clock and the helpers' file too
      await read($, tick)
      await read($, helperRev)
      const v: View = {
        now: started, helpers: currentStatus(),
        feed: await read($, feed), turn: await read($, turn), usage: await read($, usage), waiting: await read($, waiting),
        totals: await read($, totals), extra: await read($, extra), split: await read($, split),
        color: await read($, textColor), open: await read($, open), hidden: await read($, hidden), feedMax: await read($, feedMax),
      }
      const tree = e.props.placement === 'widget' ? drawWidget(els as never, v) : drawPane(els as never, v, e.surface, {
        toggle: part => update($, open, o => (o.includes(part) ? o.filter(p => p !== part) : [...o, part])),
        pickColor: color => pickColor($, color),
      })
      drawn.error = ''
      return tree
    } catch (err) {
      // never leave the pane blank: say what failed
      drawn.error = clip((err as Error)?.message ?? err, 300)
      const { Box, Text } = els
      return (
        <Box flexDirection="column" paddingX={1} gap={1}>
          <Text mono bold color="#f9f1a5">Windows PowerShell · Claude</Text>
          <Text mono color="#e74856">The activity pane could not draw: {drawn.error}</Text>
          <Text mono dimColor>Type /activity to retry. Its reply says what the mod sees.</Text>
        </Box>
      )
    } finally {
      drawn.at = Date.now()
      drawn.ms = drawn.at - started
    }
  }).catch(($, e, next) => {
    drawn.error = clip(next.error?.message ?? 'the drawing was refused', 300)
    const { Box, Text } = $.ui.resolve(e)
    return <Box paddingX={1}><Text>This version of the app can't draw the activity pane: {drawn.error}</Text></Box>
  })
}

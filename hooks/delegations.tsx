// Live Codex / Gemini indicators, read from the status file the delegation
// wrappers keep (~/.claude/delegations/status.json). Read-only: this module
// never writes that file or anything else in ~/.claude/delegations.
import type { EngineInterface, RenderElement } from 'claude-code'

import { geminiLogo, openaiLogo } from './logos.js'

// ─── The file's shape (only the fields we use) ───────────────────────────
type Tokens = { input?: number; cached?: number; output?: number; total?: number; context_window?: number } | null
type Run = {
  id: string; pid?: number; task: string; step?: string; model?: string
  started?: string; tokens?: Tokens
}
type Last = { task: string; status: 'done' | 'fail' | string; ended?: string; seconds?: number; tokens?: Tokens; model?: string; preview?: string; transcript?: string }
type Today = { day: string; runs: number; tokens: number; models?: Record<string, { runs?: number; tokens?: number; api_calls_est?: number }> }
type CodexLimits = {
  plan?: string; limit_reached?: unknown; checked?: string
  windows?: { name: string; left_percent: number; window_minutes?: number; resets_at?: string }[]
}
type GeminiLimits = {
  models?: Record<string, { tokens_today?: number; requests_today_est?: number; requests_left_est?: number | null }>
}
type ToolStatus<L> = { state?: string; active?: Run[]; last?: Last; today?: Today; limits?: L }
export type Status = { updated?: string; codex?: ToolStatus<CodexLimits>; gemini?: ToolStatus<GeminiLimits> }

// ─── Reading it ──────────────────────────────────────────────────────────
// The previous good parse is kept when a read or parse fails (mid-replace).
let lastText = ''
let lastGood: Status | null = null

let pathCache: string | undefined
export async function statusPath($: EngineInterface): Promise<string> {
  if (pathCache !== undefined) return pathCache
  const override = await $.env.get('DELEGATIONS_STATUS_FILE')
  if (override) return (pathCache = override)
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
  return (pathCache = `${home}\\.claude\\delegations\\status.json`)
}

export const currentStatus = () => lastGood

// ─── Gemini daily limits the person typed in (limits.json, beside the status file) ───
// { gemini: { "<model>": { requests_per_day: n } } }; read every 30 s at most
export type DailyLimits = Record<string, number>
let limitsText = ''
let limitsGood: DailyLimits = {}
let limitsAt = 0
export const currentLimits = () => limitsGood
async function readLimits($: EngineInterface): Promise<boolean> {
  if (Date.now() - limitsAt < 30_000) return false
  limitsAt = Date.now()
  const p = (await statusPath($)).replace(/status\.json$/i, 'limits.json')
  let text: string
  try { text = await $.fs.read(p) } catch { text = '' }
  if (text === limitsText) return false
  limitsText = text
  const out: DailyLimits = {}
  try {
    const g = (JSON.parse(text.replace(/^﻿/, '')) as { gemini?: Record<string, { requests_per_day?: unknown }> }).gemini ?? {}
    for (const [name, v] of Object.entries(g)) if (typeof v?.requests_per_day === 'number' && v.requests_per_day > 0) out[name] = v.requests_per_day
  } catch { /* missing or half-written: no limits */ }
  limitsGood = out
  return true
}

/** Reads the file; returns the parsed status and whether it changed. */
export async function readStatus($: EngineInterface): Promise<{ status: Status | null; changed: boolean }> {
  const limitsChanged = await readLimits($).catch(() => false)
  const r = await readStatusFile($)
  return { status: r.status, changed: r.changed || limitsChanged }
}

async function readStatusFile($: EngineInterface): Promise<{ status: Status | null; changed: boolean }> {
  let text: string
  try {
    text = await $.fs.read(await statusPath($))
  } catch {
    return { status: lastGood, changed: false } // missing for now: keep what we had
  }
  if (text === lastText) return { status: lastGood, changed: false }
  try {
    const parsed = JSON.parse(text.replace(/^﻿/, '')) as Status
    lastText = text
    lastGood = parsed
    return { status: parsed, changed: true }
  } catch {
    return { status: lastGood, changed: false } // half-written: retry next tick
  }
}

// ─── Stale guard: an active run whose wrapper process is gone ────────────
const dead = new Set<number>()
let lastPidCheck = 0
let checkedPids = ''

/** Checks the active pids (at most every 5 s); returns true when the set of dead pids changed. */
// `active` is a list in the file; read anything else as one run or none
const runsOf = (t?: ToolStatus<unknown>): Run[] =>
  Array.isArray(t?.active) ? t.active.filter(r => r && typeof r === 'object') : t?.active && typeof t.active === 'object' ? [t.active as Run] : []

export async function checkPids($: EngineInterface, s: Status | null): Promise<boolean> {
  const pids = [...runsOf(s?.codex), ...runsOf(s?.gemini)]
    .map(r => r.pid)
    .filter((p): p is number => typeof p === 'number')
  const key = pids.join(',')
  if (pids.length === 0) return false
  if (key === checkedPids && Date.now() - lastPidCheck < 5000) return false
  lastPidCheck = Date.now()
  checkedPids = key
  let changed = false
  for (const pid of pids) {
    try {
      const r = await $.process.run(['tasklist', '/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { timeoutMs: 5000 })
      const alive = r.stdout.includes(`"${pid}"`)
      if (!alive && !dead.has(pid)) { dead.add(pid); changed = true }
      if (alive && dead.has(pid)) { dead.delete(pid); changed = true }
    } catch {
      // can't tell: treat as alive
    }
  }
  return changed
}

export const liveRuns = (t?: ToolStatus<unknown>): Run[] =>
  runsOf(t).filter(r => r.pid === undefined || !dead.has(r.pid))

export const anyActive = (s: Status | null) => liveRuns(s?.codex).length + liveRuns(s?.gemini).length > 0

// ─── Formatting ──────────────────────────────────────────────────────────
const k = (n?: number | null) =>
  n === undefined || n === null ? '…' : n >= 1_000_000 ? `${(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
const clip = (s: unknown, n: number) => {
  const one = String(s ?? '').replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}
const ago = (iso?: string) => {
  if (!iso) return ''
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const shortDate = (iso?: string) => {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const ms = d.getTime() - Date.now()
  if (ms > 0 && ms < 24 * 3_600_000) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`
}
const windowName = (m?: number) =>
  m === undefined ? '' : m === 300 ? '5h' : m === 10080 ? 'weekly' : m === 43200 ? '30-day' : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}-day`

const localDay = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const pacificDay = () => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  } catch {
    const d = new Date(Date.now() - 8 * 3_600_000) // fallback: UTC-8
    return d.toISOString().slice(0, 10)
  }
}

// The Pacific day a moment falls on (Gemini's quotas reset at midnight Pacific)
const dayInPacific = (iso: string) => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
  } catch { return '' }
}
// Next midnight Pacific, in local time
export function pacificResetLocal(now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
    const h = Number(parts.find(p => p.type === 'hour')?.value ?? 0)
    const m = Number(parts.find(p => p.type === 'minute')?.value ?? 0)
    const at = new Date(now.getTime() + ((24 * 60 - (h * 60 + m)) * 60 - now.getSeconds()) * 1000)
    return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  } catch { return 'midnight Pacific' }
}

// Pro and Flash: each family's limit (the largest typed in for its models) and today's requests
export type Family = { name: string; limit: number; used: number }
export function geminiFamilies(limits: Record<string, number>, todayModels?: Today['models']): Family[] {
  const famOf = (model: string) => (/flash/i.test(model) ? 'Flash' : /pro/i.test(model) ? 'Pro' : model)
  const fams = new Map<string, Family>()
  for (const [model, rpd] of Object.entries(limits)) {
    const name = famOf(model)
    const f = fams.get(name) ?? { name, limit: 0, used: 0 }
    f.limit = Math.max(f.limit, rpd)
    fams.set(name, f)
  }
  for (const [model, u] of Object.entries(todayModels ?? {})) {
    const f = fams.get(famOf(model))
    if (f) f.used += Number(u?.api_calls_est ?? 0)
  }
  const order = (n: string) => (n === 'Pro' ? 0 : n === 'Flash' ? 1 : 2)
  return [...fams.values()].sort((a, b) => order(a.name) - order(b.name))
}

// ─── Drawing ─────────────────────────────────────────────────────────────
type Els = {
  Box: (props: Record<string, unknown>, ...children: unknown[]) => RenderElement
  Text: (props: Record<string, unknown>, ...children: unknown[]) => RenderElement
  Svg?: (props: Record<string, unknown>) => RenderElement
  Link?: (props: Record<string, unknown>) => RenderElement
}

const RECENT_MS = 2 * 60_000 // how long a finished run stays shown

function toolBlock(
  els: Els, fg: string, name: 'Codex' | 'Gemini',
  t: ToolStatus<CodexLimits> | ToolStatus<GeminiLimits>,
): RenderElement {
  const { Box, Text, Svg, Link } = els
  const isCodex = name === 'Codex'
  const runs = liveRuns(t)
  const running = runs.length > 0
  const last = t.last
  const recent = !running && last?.ended !== undefined && Date.now() - new Date(last.ended).getTime() < RECENT_MS
  const accent = isCodex ? '#ececec' : '#8e75b2'

  const logo = Svg
    ? <Svg source={isCodex ? openaiLogo(running ? '#ffffff' : '#8a8a8a') : geminiLogo(running ? '#a58fd6' : '#6c5f86')} alt={`${name} logo`} width={18} height={18} />
    : <Text mono bold color={accent}>{isCodex ? '[C]' : '[G]'}</Text>

  // limits / "left"
  let left: string
  let leftColor = fg
  if (isCodex) {
    const l = (t as ToolStatus<CodexLimits>).limits
    if (l?.limit_reached !== null && l?.limit_reached !== undefined && l.limit_reached !== false) {
      left = 'BLOCKED: limit reached'
      leftColor = '#e74856'
    } else {
      const ws = l?.windows ?? []
      left = ws.length === 0
        ? 'limits: no reading yet'
        : ws.map(w => `${windowName(w.window_minutes)} ${Math.round(w.left_percent)}% left · resets ${shortDate(w.resets_at)}`).join('  |  ')
      const min = Math.min(...ws.map(w => w.left_percent), 100)
      leftColor = min < 10 ? '#e74856' : min < 30 ? '#f9a825' : '#16c60c'
    }
  } else {
    const fams = geminiFamilies(currentLimits(), t.today?.day === pacificDay() ? t.today?.models : undefined)
    const quotaHit = last?.status !== 'done' && /^QUOTA/.test(last?.preview ?? '') && last?.ended !== undefined && dayInPacific(last.ended) === pacificDay()
    if (fams.length === 0) {
      left = 'no daily limits set (limits.json)'
    } else {
      left = fams.map(f => `${f.name} ~${Math.max(0, f.limit - f.used)}/${f.limit} left`).join(' · ') + ` · resets ${pacificResetLocal()}`
      const min = Math.min(...fams.map(f => (f.limit - f.used) / f.limit))
      leftColor = min <= 0 ? '#e74856' : min < 0.2 ? '#f9a825' : '#16c60c'
    }
    if (quotaHit) { left = `Google says the quota is used up (429) · ${left}`; leftColor = '#e74856' }
  }

  // today (rolls over lazily: a stale day counts as 0)
  const today = t.today
  const isToday = today !== undefined && today.day === (isCodex ? localDay() : pacificDay())
  const todayLine = `today: ${isToday ? today.runs : 0} runs · ${k(isToday ? today.tokens : 0)} tok`

  return (
    <Box key={`deleg-${name}`} flexDirection="column">
      <Box flexDirection="row" alignItems="center" gap={1}>
        {logo}
        <Text mono bold color={running ? accent : fg} dimColor={!running && !recent}>
          {name}
          <Text color={running ? '#61d6d6' : fg} bold={false}>
            {running ? `  ● working${runs.length > 1 ? ` (${runs.length} runs)` : ''}` : '  ○ idle'}
          </Text>
        </Text>
      </Box>

      {runs.map(r => (
        <Box key={r.id} flexDirection="column">
          <Text mono color={fg}>{'   '}<Text bold>{clip(r.task, 60)}</Text>  <Text dimColor>{ago(r.started)}{r.model ? ` · ${r.model}` : ''}</Text></Text>
          <Text mono color="#61d6d6" size="footnote">{'   '}↳ {clip(r.step ?? 'Starting', 90)}</Text>
          <Text mono dimColor size="footnote">
            {'   '}tokens: {k(r.tokens?.total)}
            {r.tokens?.cached ? ` (${k(r.tokens.cached)} cached)` : ''}
            {r.tokens?.context_window && r.tokens.input ? ` · context ${Math.round((r.tokens.input / r.tokens.context_window) * 100)}%` : ''}
          </Text>
        </Box>
      ))}

      {recent && last && (
        <Box flexDirection="column">
          <Text mono dimColor>
            {'   '}last: <Text bold>{clip(last.task, 50)}</Text>{' '}
            <Text color={last.status === 'done' ? '#16c60c' : '#e74856'}>{last.status === 'done' ? '✓ done' : '✗ fail'}</Text>
            {` · ${k(last.tokens?.total)} tok${last.seconds !== undefined ? ` · ${last.seconds}s` : ''}`}
          </Text>
          {last.preview && <Text mono dimColor italic size="footnote">{'   '}“{clip(last.preview, 110)}”</Text>}
          {last.transcript && Link && (
            <Box marginLeft={3}><Link href={`file:///${last.transcript.replace(/\\/g, '/')}`} label="open full record" /></Box>
          )}
        </Box>
      )}

      <Text mono size="footnote" color={leftColor}>
        {'   '}{left}<Text dimColor color={fg}> · {todayLine}</Text>
      </Text>
    </Box>
  )
}

export function delegationsBox(els: Els, fg: string, s: Status | null): RenderElement | null {
  try {
    return helpersBox(els, fg, s)
  } catch (err) {
    // a status file shaped in a way this code doesn't expect hides the box, not the pane
    const { Text } = els
    return <Text mono dimColor>Helpers: the status file couldn't be read ({clip((err as Error)?.message ?? err, 80)})</Text>
  }
}

function helpersBox(els: Els, fg: string, s: Status | null): RenderElement | null {
  if (!s || (!s.codex && !s.gemini)) return null
  const { Box, Text } = els
  const active = anyActive(s)
  return (
    <Box key="delegations" flexDirection="column" borderStyle="round" borderColor={active ? '#61d6d6' : '#3a3a3a'} paddingX={1} gap={1}>
      <Text mono bold color="#f9f1a5">Helpers<Text color={fg} bold={false}>{active ? '  (working now)' : ''}</Text></Text>
      {s.codex && toolBlock(els, fg, 'Codex', s.codex)}
      {s.gemini && toolBlock(els, fg, 'Gemini', s.gemini)}
    </Box>
  )
}

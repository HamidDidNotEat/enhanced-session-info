// The pane's drawing: the header, the helpers, the tokens and the log, or a
// few lines when the pane is minimized. Every drawn text stays on one line: a
// line break inside one kept the app from painting the pane.
import type { Elements } from 'claude-code'

import type { Extra, FeedNode, OutSplit, TurnInfo, UsageInfo, Waiting } from '../types'
import { burnRate, clip, clock, count, fmt, fmtBig, fmtDur, fmtHM, mergeToolCounts, resetIn } from './calc.js'
import { delegationsBox, type Status } from './delegations.js'
import { arrange, currentStep, type Row } from './feed.js'
import { TEXT_COLORS } from './look.js'
import { barsSvg, type Totals } from './totals.js'

type Els = Elements['desktop']

/** Everything the pane shows, as it stood when the drawing was asked for. */
export type View = {
  now: number
  feed: FeedNode[]
  turn: TurnInfo | null
  usage: UsageInfo | null
  waiting: Waiting | null
  totals: Totals | null
  extra: Extra
  split: OutSplit
  helpers: Status | null
  color: number // the text color
  open: readonly string[] // the fold-out parts that are open
  hidden: readonly string[] // the sections switched off
  feedMax: number // log rows to draw: 0 the usual number, -1 all
}
export type Acts = { toggle: (part: string) => unknown; pickColor: (i: number) => unknown }

const YELLOW = '#f9f1a5', BLUE = '#3b78ff', CYAN = '#61d6d6', GREEN = '#16c60c', AMBER = '#f9a825', RED = '#e74856', PURPLE = '#d670d6'
const ROWS = 80 // log rows drawn before "show older"

const limitColor = (p: number) => (p >= 90 ? RED : p >= 70 ? AMBER : GREEN)
const limitName = (k: string) =>
  k === 'five_hour' ? '5h session' : k.replace(/^seven_day/, '7-day').replace(/^five_hour/, '5h').replace(/_/g, ' ')

// A small progress ring as SVG
const ring = (pct: number, color: string) => {
  const r = 15, c = 2 * Math.PI * r, p = Math.max(0, Math.min(100, pct))
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="40" height="40">` +
    `<circle cx="20" cy="20" r="${r}" fill="none" stroke="#262626" stroke-width="5"/>` +
    `<circle cx="20" cy="20" r="${r}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" ` +
    `stroke-dasharray="${(c * p) / 100} ${c}" transform="rotate(-90 20 20)"/></svg>`
}

// ─── What the header says ────────────────────────────────────────────────
const WAITS: Record<string, string> = { 'permission prompt': 'allow or refuse a step', 'input needed': 'answer its question' }

type Said = { text: string; time?: string; color?: string; isDim?: boolean }

function headline({ now, turn: t, feed: list, waiting: w }: View): { state: Said; step: Said | null; isWaiting: boolean } {
  const running = t !== null && t.endedAt === undefined
  const state: Said = t === null
    ? { text: list.length > 0 ? '○ idle · log read back from the conversation' : 'Waiting for the first prompt…', isDim: true }
    : {
        text: `${running ? `● running ${fmtDur((now - t.startedAt) / 1000)}` : `○ idle · last turn ${fmtDur((t.endedAt! - t.startedAt) / 1000)}`} · ${count(t.steps, 'step')} · ${count(t.tools, 'tool')} · ${fmt(t.outTokens)} tok out`,
        ...(running ? { color: CYAN } : { isDim: true }),
      }
  if (w !== null) {
    return { state, step: { text: `⏸ waiting for you to ${WAITS[w.for] ?? (w.for || 'answer')}`, time: fmtDur((now - w.since) / 1000), color: AMBER }, isWaiting: true }
  }
  const s = currentStep(list, t)
  if (s === null) return { state, step: null, isWaiting: false }
  const color = s.icon === '◆' ? PURPLE : s.icon === '⎇' ? BLUE : s.icon === '⋯' ? undefined : CYAN
  return { state, step: { text: `${s.icon} ${clip(s.text, 110)}`, time: fmtDur((now - s.since) / 1000), ...(color ? { color } : { isDim: true }) }, isWaiting: false }
}

// ─── Minimized: what reads at a glance ───────────────────────────────────
export function drawWidget(els: Els, v: View) {
  const { Box, Text } = els
  const { state, step, isWaiting } = headline(v)
  const u = v.usage
  const figures = u === null ? [] : [
    ...u.limits.map(l => `${limitName(l.kind)} ${l.percentUsed}%`),
    `context ${Math.round((u.contextTokens / Math.max(1, u.window)) * 100)}%`,
  ]
  return (
    <Box flexDirection="column" paddingX={1}>
      <Text mono bold={!isWaiting} color={state.color} dimColor={state.isDim}>{state.text.split(' · ').slice(0, state.color ? 1 : 2).join(' · ')}</Text>
      {step && <Text mono bold={isWaiting} color={step.color} dimColor={step.isDim}>{clip(step.text, 56)} · {step.time}</Text>}
      {figures.length > 0 && <Text mono dimColor size="footnote">{figures.join(' · ')}</Text>}
    </Box>
  )
}

// ─── The whole pane ──────────────────────────────────────────────────────
export function drawPane(els: Els, v: View, surface: string, { toggle, pickColor }: Acts) {
  const { Box, Text, Button } = els
  const Svg = 'Svg' in els ? els.Svg : undefined // the terminal has none
  const { now, color: tc, open: opened, hidden: off } = v
  const fg = (TEXT_COLORS[tc] ?? TEXT_COLORS[0]).secondary
  const isOpen = (k: string) => opened.includes(k)

  // a line that folds out
  const Fold = (k: string, name: string, rest: string) => (
    <Button key={`fold-${k}`} plain onPress={() => toggle(k)}>
      <Text mono color={fg}>{'  '}{isOpen(k) ? '▾' : '▸'} <Text bold>{name}</Text>{rest}</Text>
    </Button>
  )
  // a section title, with room above it
  const Head = (k: string, title: string, rest: string) => (
    <Box key={`head-${k}`} marginTop={1}>
      <Text mono bold color={YELLOW}>{title}<Text color={fg}>{rest}</Text></Text>
    </Box>
  )
  const sub = (rows: { name: string; v: string }[]) =>
    rows.map((r, i) => (
      <Text key={r.name} mono dimColor size="footnote">
        {'      '}{i === rows.length - 1 ? '└─' : '├─'} {r.name}: {r.v}
      </Text>
    ))
  // a level as a thin bar: what is used, then a lighter stretch up to `until`
  const Level = (used: number, until: number, color: string) => {
    const height = surface === 'terminal' ? 1 : 0.3
    const a = Math.max(1, Math.min(100, Math.round(used)))
    const b = Math.min(100, Math.round(until)) - a
    return (
      <Box flexDirection="row" width="100%" height={height} marginY={surface === 'terminal' ? 0 : 0.3} backgroundColor="#1a1a1a">
        <Box width={`${a}%`} height={height} backgroundColor={color} />
        {b > 0 && <Box width={`${b}%`} height={height} backgroundColor="#444444" />}
      </Box>
    )
  }

  // ── Header ──
  const header = () => {
    const { state, step, isWaiting } = headline(v)
    const tot = v.totals
    return (
      <Box flexDirection="column" borderStyle="round" borderColor={isWaiting ? AMBER : BLUE} paddingX={1}>
        <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" alignItems="flex-start" gap={1}>
          <Text mono bold color={YELLOW}>Windows PowerShell · Claude</Text>
          {!off.includes('totals') && <Box flexDirection="column" alignItems="flex-end" flexGrow={1}>
            <Text mono bold color={fg}>Σ Claude tokens</Text>
            {tot === null || tot.pct !== undefined
              ? <Text mono size="footnote" color={fg}>{tot === null ? 'counting…' : `first count, only once… ${tot.pct}%`}</Text>
              : <Text mono size="footnote" color={fg}>{`2 days ${fmtBig(tot.d2)} · week ${fmtBig(tot.d7)} · 2 weeks ${fmtBig(tot.d14)} · month ${fmtBig(tot.d30)}`}</Text>}
            {Svg && tot !== null && tot.pct === undefined && tot.d30 > 0 && (
              <Svg source={barsSvg(tot.days, '#4a5a7a', YELLOW)} alt={`Tokens per day over the last 30 days, today ${fmtBig(tot.days[29] ?? 0)}`} width={178} height={24} />
            )}
          </Box>}
        </Box>
        <Text mono dimColor={state.isDim} color={state.color}>{state.text}</Text>
        {step && <Text mono bold={isWaiting} dimColor={step.isDim} color={step.color}>{step.text} · {step.time}</Text>}
        {!off.includes('colors') && <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap={1} marginTop={1}>
          <Text mono dimColor>Text color:</Text>
          {TEXT_COLORS.map((c, i) => (
            <Button key={`color-${c.name}`} variant={i === tc ? 'primary' : 'secondary'} onPress={() => pickColor(i)}>
              <Text mono color={c.primary} bold={i === tc}>{i === tc ? `● ${c.name}` : c.name}</Text>
            </Button>
          ))}
        </Box>}
      </Box>
    )
  }

  // ── Tokens ──
  const tokens = () => {
    const { usage: u, split: s, extra: x, turn: t } = v
    if (u === null) return <Text mono dimColor>Tokens: measuring…</Text>
    const toolCounts = mergeToolCounts(x.toolCounts) // counts kept before the short names merge in
    const input = s.cacheRead + s.cacheWrite + s.input
    const ran = now - (x.runStartAt ?? now)
    const spent = u.usd !== undefined && x.runStartUsd !== undefined ? u.usd - x.runStartUsd : undefined
    const sinceOpened = ran > 60_000 && spent !== undefined ? `${fmtHM(ran)} · $${spent.toFixed(2)} · $${((spent / ran) * 3_600_000).toFixed(2)}/h` : ''
    return (
      <Box flexDirection="column">
        {u.limits.map(l => (
          <Box key={l.kind} flexDirection="row" alignItems="center" gap={1}>
            {Svg ? <Svg source={ring(l.percentUsed, limitColor(l.percentUsed))} alt={`${l.percentUsed}% used`} width={36} height={36} /> : null}
            <Box flexDirection="column">
              <Text mono bold color={limitColor(l.percentUsed)}>{limitName(l.kind)}: {l.percentUsed}% used</Text>
              <Text mono dimColor size="footnote">{resetIn(l.resetsAt, now)}</Text>
              {pace(l, burnRate(x.history, l.kind))}
            </Box>
          </Box>
        ))}
        {u.limits.length === 0 && <Text mono dimColor>Rate limits: none reported yet</Text>}
        {context(u, t?.effort)}

        {Head('total', 'Tokens since opened', input > 0 ? `: ${fmt(input + s.thinking + s.text + s.tools)}` : ': none yet')}
        {input > 0 && used(s, input)}

        {toolCounts.length > 0 && (
          <Box flexDirection="column">
            {Fold('tools', 'Tools used', `: ${count(toolCounts.reduce((a, c) => a + c.count, 0), 'call')}`)}
            {isOpen('tools')
              ? sub(toolCounts.slice(0, 15).map(c => ({ name: c.name, v: `${c.count}×` })))
              : <Text mono dimColor size="footnote">{'      '}{toolCounts.slice(0, 4).map(c => `${c.name} ${c.count}×`).join(' · ')}</Text>}
          </Box>
        )}

        {u.usd !== undefined && (
          <Box flexDirection="column">
            {Head('cost', 'Cost', ` (API-equivalent estimate): $${u.usd.toFixed(2)}`)}
            {x.lastTurnUsd !== undefined && (
              <Text mono color={fg}>{'  '}{sinceOpened ? '├─' : '└─'} <Text bold>Last turn</Text>: ${x.lastTurnUsd.toFixed(2)}{x.lastTurnSecs !== undefined ? ` in ${fmtDur(x.lastTurnSecs)}` : ''}</Text>
            )}
            {sinceOpened && <Text mono color={fg}>{'  '}└─ <Text bold>Since opened</Text>: {sinceOpened}</Text>}
          </Box>
        )}
      </Box>
    )
  }

  // what the tokens of this run went to
  const used = (s: OutSplit, input: number) => (
    <Box flexDirection="column">
      <Text mono color={fg}>{'  '}├─ <Text bold>Input (new)</Text>: {fmt(s.input)}</Text>
      <Text mono color={fg}>{'  '}├─ <Text bold>Cache read</Text>: {fmt(s.cacheRead)}</Text>
      <Text mono color={fg}>{'  '}├─ <Text bold>Cache write</Text>: {fmt(s.cacheWrite)}</Text>
      <Text mono color={fg}>{'  '}└─ <Text bold>Output</Text>: {fmt(s.thinking + s.text + s.tools)}</Text>
      <Text mono color={PURPLE}>{'      '}├─ <Text bold>Thinking</Text> ≈ {fmt(s.thinking)}{s.thinkingHidden ? '  (text hidden by the API)' : ''}</Text>
      <Text mono color={fg}>{'      '}├─ <Text bold>Text</Text> ≈ {fmt(s.text)}</Text>
      <Text mono color={CYAN}>{'      '}└─ <Text bold>Tool calls</Text> ≈ {fmt(s.tools)}</Text>
      <Text mono dimColor size="footnote">{'  '}cache hit rate: {Math.round((s.cacheRead / input) * 100)}% of input read from cache</Text>
    </Box>
  )

  // how fast a limit fills, and when it would be hit at this pace
  const pace = (l: UsageInfo['limits'][number], rate: number | undefined) => {
    if (rate === undefined) return <Text mono dimColor size="footnote">pace: measuring…</Text>
    if (rate <= 0.05) return <Text mono dimColor size="footnote">pace: ~0%/h</Text>
    const msToFull = (Math.max(0, 100 - l.percentUsed) / rate) * 3_600_000
    const hits = msToFull < (l.resetsAt ? new Date(l.resetsAt).getTime() - now : Infinity)
    return (
      <Text mono size="footnote" color={hits ? AMBER : GREEN}>
        pace: {rate.toFixed(1)}%/h · {hits ? `full at ~${clock(now + msToFull)} (in ${fmtHM(msToFull)})` : 'won’t hit the limit before reset'}
      </Text>
    )
  }

  const context = (u: UsageInfo, effort: string | undefined) => {
    const full = u.autoCompactOn && u.autoCompactAt ? u.autoCompactAt : undefined
    const size = Math.max(1, u.window)
    const filled = (u.contextTokens / Math.max(1, full ?? size)) * 100 // of the room before auto-compact
    const left = u.cache?.expiresAt === undefined ? 0 : u.cache.expiresAt - now
    const isSoon = left < (u.cache?.ttl === '5m' ? 60_000 : 10 * 60_000)
    return (
      <Box flexDirection="column">
        {Head('ctx', 'Context', `: ${fmt(u.contextTokens)} / ${fmt(u.window)} (${Math.round((u.contextTokens / size) * 100)}%)`)}
        {Level((u.contextTokens / size) * 100, ((full ?? size) / size) * 100, filled >= 90 ? RED : filled >= 75 ? AMBER : CYAN)}
        {u.model !== '' && (
          <Text mono dimColor size="footnote">
            {'  '}model: {u.model}{effort ? ` (effort ${effort})` : ''}
            {full !== undefined ? ` · auto-compact at ${fmt(full)} (${fmt(Math.max(0, full - u.contextTokens))} left)` : ' · auto-compact off'}
          </Text>
        )}
        {/* each request renews it; once it is gone, the next message reads the whole conversation again at full price */}
        {u.cache && (left > 0
          ? <Text mono size="footnote" dimColor={!isSoon} color={isSoon ? AMBER : undefined}>{'  '}prompt cache: warm, expires in {fmtHM(left)}</Text>
          : <Text mono size="footnote" color={AMBER}>{'  '}prompt cache: expired, the next message re-reads {u.cache.recacheTokens ? `${fmt(u.cache.recacheTokens)} tokens` : 'everything'}</Text>)}
        {u.categories.map((c, i) => {
          const branch = i === u.categories.length - 1 && u.free === 0 ? '└─' : '├─'
          // the categories that have a list behind them fold out
          const list =
            c.id === 'mcp_tools' && u.mcpServers.length > 0 ? { k: 'mcp', count: count(u.mcpServers.length, 'server'), rows: u.mcpServers.map(m => ({ name: m.name, v: `${fmt(m.tokens)} · ${count(m.tools, 'tool')}` })) }
            : c.id === 'memory_files' && u.memory.length > 0 ? { k: 'mem', count: count(u.memory.length, 'file'), rows: u.memory.map(m => ({ name: m.name, v: fmt(m.tokens) })) }
            : c.id === 'skills' && u.skills.length > 0 ? { k: 'skills', count: `${u.skillsIncluded}/${u.skillsTotal} skills`, rows: u.skills.slice(0, 15).map(m => ({ name: m.name, v: fmt(m.tokens) })) }
            : undefined
          if (!list) return <Text key={c.name} mono color={fg}>{'  '}{branch} <Text bold>{c.name}</Text>: {fmt(c.tokens)}</Text>
          return (
            <Box key={c.name} flexDirection="column">
              {Fold(list.k, c.name, `: ${fmt(c.tokens)} (${list.count})`)}
              {isOpen(list.k) && sub(list.rows)}
            </Box>
          )
        })}
        {u.free > 0 && <Text mono dimColor>{'  '}└─ <Text bold>Free space</Text>: {fmt(u.free)}</Text>}
      </Box>
    )
  }

  // ── The log ──
  const ICON: Record<FeedNode['kind'], string> = { prompt: 'PS>', think: '◆', text: '¶', tool: '▸', agent: '⎇', compact: '⇣', done: '■' }
  const colorOf = (n: FeedNode) =>
    n.isError ? RED
      : n.kind === 'prompt' ? YELLOW
      : n.kind === 'think' ? PURPLE
      : n.kind === 'tool' ? (n.isDone ? GREEN : CYAN)
      : n.kind === 'agent' ? BLUE
      : n.kind === 'compact' ? AMBER
      : fg
  const row = ({ node: n, key, level, fold }: Row) => {
    const pad = level === 0 ? '' : level === 1 ? '├─ ' : '│  ├─ '
    const mark = n.kind === 'prompt' || n.kind === 'done' ? '' : n.isDone ? (n.isError ? ' ✗' : ' ✓') : ' …'
    // how long it took, or has been going: from a second up
    const secs = n.at === 0 || n.kind === 'prompt' || n.kind === 'done' || (n.isDone && n.endedAt === undefined) ? 0 : ((n.endedAt ?? now) - n.at) / 1000
    const time = secs >= 1 ? ` ${fmtDur(secs)}` : ''
    const line = (
      <Text mono color={colorOf(n)} bold={n.kind === 'prompt'}>
        {pad}{ICON[n.kind]} {n.kind === 'prompt' ? `C:\\Claude> ${n.label}` : <Text bold>{n.label}</Text>}{n.title ? ` · ${n.title}` : ''}{mark}{time}
        {fold ? <Text color={fg} dimColor>{`  ${fold.isOpen ? '▾' : '▸'} ${count(fold.steps, 'step')}`}</Text> : ''}
        {n.kind === 'prompt' && n.at > 0 ? <Text dimColor bold={false}>{`  ${clock(n.at)}`}</Text> : ''}
      </Text>
    )
    const detail = n.detail && (n.kind === 'think' ? `…${clip(n.detail.slice(-400), 400)}` : clip(n.detail, 220))
    return (
      <Box key={key} flexDirection="column" marginTop={level === 0 ? 1 : 0}>
        {fold ? <Button key={`fold-${fold.key}`} plain onPress={() => toggle(fold.key)}>{line}</Button> : line}
        {(detail || n.note) && (
          <Box flexDirection="column" marginLeft={level === 2 ? 8 : 5}>
            {detail ? <Text mono dimColor italic={n.kind === 'think'} size="footnote">{detail}</Text> : null}
            {n.note ? <Text mono size="footnote" color={RED}>{clip(n.note, 180)}</Text> : null}
          </Box>
        )}
      </Box>
    )
  }
  const log = () => {
    const list = v.feed
    if (list.length === 0) return <Text mono dimColor>PS C:\Claude&gt; _</Text>
    const rows = arrange(list, opened)
    const max = v.feedMax
    const shown = max < 0 || (max === 0 && isOpen('older')) ? rows.length : max || ROWS
    const older = rows.length - shown
    return (
      <Box flexDirection="column">
        {rows.slice(0, shown).map(row)}
        {max === 0 && rows.length > ROWS && (
          <Button key="fold-older" plain onPress={() => toggle('older')}>
            <Text mono dimColor>{older > 0 ? `▸ show ${older} older steps` : '▾ show fewer'}</Text>
          </Button>
        )}
      </Box>
    )
  }

  return (
    <Box flexDirection="column" paddingX={1} gap={1}>
      {header()}
      {!off.includes('helpers') && delegationsBox(els as never, fg, v.helpers)}
      {!off.includes('tokens') && <Box flexDirection="column" borderStyle="round" borderColor="#3a3a3a" paddingX={1}>{tokens()}</Box>}
      {!off.includes('feed') && log()}
    </Box>
  )
}

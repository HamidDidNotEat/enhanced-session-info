// The log: its rows, their order, and what Claude is doing right now. Pure
// functions over the list of rows, kept apart so tests can check them.
import type { FeedNode, TurnInfo } from '../types'
import { clip, fmt, shortTool } from './calc.js'

// ─── What a tool call is about ───────────────────────────────────────────
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/** A few words for the row, and the exact command, path or text under it. */
export function describeTool(tool: string, e: Record<string, unknown>): { title?: string; detail?: string } {
  let title = ''
  let detail = ''
  const path = str(e.file_path) || str(e.notebook_path)
  if (tool === 'Bash' || tool === 'PowerShell') {
    title = str(e.description)
    detail = str(e.command)
  } else if (path) {
    title = lastPart(path)
    detail = path
  } else if (tool === 'Grep' || tool === 'Glob') {
    title = str(e.pattern)
    detail = str(e.path)
  } else if (tool === 'WebFetch') {
    title = str(e.url).replace(/^https?:\/\//, '')
    detail = str(e.prompt)
  } else if (tool === 'Skill') {
    title = str(e.skill)
    detail = str(e.args)
  } else if (tool === 'SendMessage') {
    title = str(e.to) && `to ${str(e.to)}`
    detail = str(e.message)
  } else if (tool === 'ToolSearch') {
    title = str(e.query).replace(/^select:/, '').replace(/mcp__.+?__/g, '').replace(/,(?=\S)/g, ', ')
  } else if (tool === 'AskUserQuestion') {
    const first = Array.isArray(e.questions) ? (e.questions[0] as { question?: unknown } | undefined) : undefined
    title = str(first?.question)
  } else {
    const said = ['description', 'title', 'action', 'query', 'url', 'path', 'pattern', 'name', 'text', 'prompt', 'command', 'message', 'id']
      .map(k => str(e[k])).filter(Boolean)
    title = said[0] ?? ''
    detail = said[1] ?? ''
  }
  const t = clip(title, 90)
  const d = clip(detail, 220)
  return { ...(t && { title: t }), ...(d && d !== t && { detail: d }) }
}

// ─── Keeping the list ────────────────────────────────────────────────────
export const MAX_NODES = 300

/**
 * Drops the oldest finished steps past `max`. A turn's prompt stays (it heads
 * the turn), and so does what is still running; a subagent's row leaves with
 * its steps.
 */
export function trimFeed(list: FeedNode[], max = MAX_NODES): FeedNode[] {
  let extra = list.length - max
  if (extra <= 0) return list
  const gone = new Set<string>()
  return list.filter(n => {
    const drop = n.agentId !== undefined && gone.has(n.agentId) ? true : extra > 0 && n.isDone && n.kind !== 'prompt'
    if (!drop) return true
    extra--
    if (n.kind === 'agent' && n.agentId !== undefined) gone.add(n.agentId)
    return false
  })
}

/** Adds a row; an id already there gets a suffix, since each row is drawn under its own key. */
export function addNode(list: FeedNode[], node: FeedNode): { list: FeedNode[]; id: string } {
  let id = node.id
  for (let n = 2; list.some(x => x.id === id); n++) id = `${node.id}~${n}`
  return { list: trimFeed([...list, { ...node, id }]), id }
}

/** A new turn: only the last `keep` turns stay, with any subagent still at work. */
export function keepTurns(list: FeedNode[], keep: number): FeedNode[] {
  const turns = [...new Set(list.filter(n => n.kind === 'prompt').map(n => n.turnId))].slice(-keep)
  const busy = new Set(list.filter(n => n.kind === 'agent' && !n.isDone).map(n => n.agentId))
  return list.filter(n => turns.includes(n.turnId) || (n.agentId !== undefined && busy.has(n.agentId)))
}

/**
 * Closes what one loop (the main one, or a subagent's) still had open: the
 * model is asked again only once its tools have answered, and nothing runs on
 * after its turn. A call that was written and never ran says so.
 */
export function closeLoop(list: FeedNode[], agentId: string | undefined, now: number, why?: string): FeedNode[] {
  return list.map(n => {
    if (n.isDone || n.kind === 'agent' || n.agentId !== agentId) return n
    const note = why ?? (n.isDraft ? 'did not run' : undefined)
    return { ...n, isDone: true, isDraft: undefined, endedAt: now, ...(note !== undefined && { isError: true, note }) }
  })
}

// ─── Drawing order ───────────────────────────────────────────────────────
export type Row = {
  node: FeedNode
  key: string
  level: number // 0 the prompt, 1 the main loop's steps, 2 a subagent's
  fold?: { key: string; isOpen: boolean; steps: number } // on a subagent's row: its steps
}

const LIVE_STEPS = 6 // of a subagent at work, unless unfolded

/**
 * Newest turn first. In a turn the prompt stays on top and the newest step
 * comes right under it. A subagent's steps sit under its own row, newest
 * first: the last few while it works, folded away once it is done. Subagents
 * at work come first, in the order they started, so they don't swap places.
 */
export function arrange(list: readonly FeedNode[], opened: readonly string[] = []): Row[] {
  const heads = new Map<string, FeedNode>()
  for (const n of list) if (n.kind === 'agent' && n.agentId !== undefined) heads.set(n.agentId, n)
  const steps = new Map<string, FeedNode[]>()
  const turns: FeedNode[][] = []
  for (const n of list) {
    if (n.kind !== 'agent' && n.agentId !== undefined && heads.has(n.agentId)) {
      steps.set(n.agentId, [...(steps.get(n.agentId) ?? []), n])
    } else if (n.kind === 'agent' && !n.isDone) {
      continue // drawn at the top of the newest turn, below
    } else if (n.kind === 'prompt' || turns.length === 0) turns.push([n])
    else turns[turns.length - 1]!.push(n)
  }

  const seen = new Map<string, number>()
  const key = (n: FeedNode) => {
    const times = (seen.get(n.id) ?? 0) + 1
    seen.set(n.id, times)
    return times === 1 ? n.id : `${n.id}~dup${times}`
  }
  const draw = (n: FeedNode): Row[] => {
    if (n.kind === 'prompt') return [{ node: n, key: key(n), level: 0 }]
    if (n.kind !== 'agent' || n.agentId === undefined) return [{ node: n, key: key(n), level: n.agentId === undefined ? 1 : 2 }]
    const own = [...(steps.get(n.agentId) ?? [])].reverse()
    const fold = `agent:${n.agentId}`
    const isOpen = opened.includes(fold)
    const shown = isOpen ? own : n.isDone ? [] : own.slice(0, LIVE_STEPS)
    return [
      { node: n, key: key(n), level: 1, ...(own.length > 0 && { fold: { key: fold, isOpen, steps: own.length } }) },
      ...shown.map(s => ({ node: s, key: key(s), level: 2 })),
    ]
  }

  const busy = [...heads.values()].filter(n => !n.isDone).flatMap(draw)
  if (turns.length === 0) return busy
  return turns.reverse().flatMap((rows, i) => {
    const head = rows[0]?.kind === 'prompt' ? draw(rows[0]) : []
    const rest = rows.slice(head.length).reverse().flatMap(draw)
    return [...head, ...(i === 0 ? busy : []), ...rest]
  })
}

// ─── Right now ───────────────────────────────────────────────────────────
export type Now = { icon: string; text: string; since: number }

export const nameOf = (n: FeedNode) => (n.title ? `${n.label} · ${n.title}` : n.label)

/** What Claude is doing this second, or null when no turn runs. */
export function currentStep(list: readonly FeedNode[], turn: TurnInfo | null): Now | null {
  if (turn === null || turn.endedAt !== undefined) return null
  const main = list.filter(n => n.agentId === undefined && !n.isDone)
  const last = main[main.length - 1]
  if (last?.kind === 'compact') return { icon: '⇣', text: 'compacting the conversation', since: last.at }
  if (last?.kind === 'think') return { icon: '◆', text: 'thinking', since: last.at }
  if (last?.kind === 'text') return { icon: '¶', text: 'writing its answer', since: last.at }
  if (last?.isDraft) return { icon: '✎', text: `writing its ${last.label} call${last.detail ? ` · ${last.detail}` : ''}`, since: last.at }
  const tools = main.filter(n => n.kind === 'tool')
  const agents = list.filter(n => n.kind === 'agent' && !n.isDone)
  if (tools.length > 0) {
    const first = tools[0]!
    return { icon: '▸', text: nameOf(first) + (tools.length > 1 ? ` (and ${tools.length - 1} more)` : ''), since: first.at }
  }
  if (agents.length > 0) {
    const first = agents[0]!
    return { icon: '⎇', text: agents.length > 1 ? `${agents.length} subagents at work` : nameOf(first), since: first.at }
  }
  // nothing open: the request is out and no answer has begun
  const lastEnd = Math.max(turn.startedAt, ...list.filter(n => n.agentId === undefined && n.turnId === turn.turnId).map(n => n.endedAt ?? n.at))
  return { icon: '⋯', text: 'waiting for the model to answer', since: lastEnd }
}

// ─── Reading a conversation back ─────────────────────────────────────────
type PastTool = { tool_use_id: string; tool: string; input: Record<string, unknown>; isError?: boolean; agentId?: string; text?: string }
export type PastRow = { role: 'user' | 'assistant'; text: string; toolUses?: readonly PastTool[]; toolResults?: readonly unknown[] }

// What the person typed, and not a notice the app put in the conversation
const NOTICE = /^\s*(<(system-reminder|task-notification|local-command|command-|side-sessions|ci-monitor|artifact-|meta\b)|\[(Request interrupted|Usage limit|Earlier usage|Automatic briefing|Artifact comment)|Caveat:|Base directory for this skill|This session is being continued)/
export const isTyped = (r: PastRow) => r.role === 'user' && r.text.trim() !== '' && !r.toolResults?.length && !NOTICE.test(r.text)

/** The words that head a turn: the prompt, or what woke Claude when nobody typed. */
export function promptLabel(text: string): string {
  if (text.trim() === '') return '(continue)'
  if (/^\s*<task-notification/.test(text)) return '(a background task reported back)'
  if (/^\s*<side-sessions/.test(text)) return '(another session reported back)'
  if (/^\s*<ci-monitor/.test(text)) return '(news of a pull request)'
  // a message that opens with a tag (pasted text, say): its words, without the tags
  return clip(/^\s*</.test(text) ? text.replace(/<\/?[a-z][^>]*>/gi, ' ') : text, 200)
}

/**
 * The log of a conversation's last turns, for a session opened again: the
 * steps, without their times. Rows that hold no message of the person's (a
 * turn that long, or one begun before a compaction) get a heading of their own.
 */
export function pastFeed(rows: readonly PastRow[], turns = 3): FeedNode[] {
  const out: FeedNode[] = []
  let turnId = ''
  if (rows.some(r => r.role === 'assistant') && !rows.some(isTyped)) {
    turnId = 'past'
    out.push({ id: 'prompt-past', turnId, kind: 'prompt', label: '(the last steps of an earlier message)', isDone: true, at: 0 })
  }
  rows.forEach((r, i) => {
    if (isTyped(r)) {
      turnId = `past-${i}`
      out.push({ id: `prompt-${turnId}`, turnId, kind: 'prompt', label: promptLabel(r.text), isDone: true, at: 0 })
    } else if (r.role === 'assistant' && turnId !== '') {
      if (r.text.trim() !== '') out.push({ id: `text-${turnId}-${i}`, turnId, kind: 'text', label: 'wrote', detail: clip(r.text, 300), isDone: true, at: 0 })
      for (const u of r.toolUses ?? []) {
        const about = describeTool(u.tool, u.input ?? {})
        out.push({
          id: `tool-${u.tool_use_id}`, turnId, kind: 'tool', label: shortTool(u.tool), ...about, isDone: true, at: 0,
          ...(u.isError && { isError: true, note: clip(u.text, 160) || 'failed' }),
        })
      }
    }
  })
  return trimFeed(keepTurns(out, turns))
}

/** How far Claude has got with a tool call it is writing. */
export const draftDetail = (chars: number) => (chars > 400 ? `${fmt(chars)} characters so far` : undefined)

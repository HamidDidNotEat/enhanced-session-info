// Claude token totals across every Claude Code session on this computer, read
// from the transcripts in <claude config dir>/projects (**/*.jsonl): the
// tokens of each answer (input + output + cache writes + cache reads), each
// answer once (forked and resumed sessions copy earlier answers into a new
// file), summed over the last 2, 7, 14 and 30 days.
//
// The transcripts can weigh gigabytes, so they are read in full only once. The
// count (how far each file was read, the tokens by 10-minute slot, the answers
// already seen) is kept in the mod's store, which all sessions share: about
// once a minute one session reads what was added, and the others show its result.
import type { EngineInterface } from 'claude-code'

import type { TokenTotals } from '../types'
export type Totals = TokenTotals

const DAY = 86_400_000
const KEEP = 31 * DAY
const SLOT = 600_000 // answers are added up in 10-minute slots
const CHUNK = 4 * 1024 * 1024 // the most one $.fs.read hands over
const ID = 10 // the last characters of an answer's id: random, enough to tell answers apart

const FRESH = 55_000 // a result this young is shown as it is
const LEASE = 90_000 // how long a session keeps the count to itself, renewed while it reads
const SAVE_EVERY = 8_000 // the first, long count saves its progress this often
const SAVE_BYTES = 1024 * 1024 // later counts save once this much was read...
const SAVE_AFTER = 10 * 60_000 // ...or this long has passed

// ─── The count ───────────────────────────────────────────────────────────
export type Count = {
  v: 1
  at: number // when it was last brought up to date
  files: Record<string, number> // transcript (its path under projects/) → bytes read
  slots: Record<string, number> // 10-minute slot → tokens
  ids: Record<string, string> // day → the short ids of its answers, end to end
}
export type Work = { count: Count; seen: Set<string> }

export function workOn(count: Count = { v: 1, at: 0, files: {}, slots: {}, ids: {} }): Work {
  const seen = new Set<string>()
  for (const day of Object.values(count.ids)) for (let i = 0; i < day.length; i += ID) seen.add(day.slice(i, i + ID))
  return { count, seen }
}

function addAnswer(line: string, w: Work, now: number): void {
  let o: { type?: string; requestId?: string; timestamp?: string; message?: { id?: string; usage?: Record<string, number> } }
  try { o = JSON.parse(line) } catch { return }
  const u = o?.message?.usage
  if (o?.type !== 'assistant' || !u) return
  const n = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
  const t = Date.parse(o.timestamp ?? '')
  // an answer's first lines can come with empty figures: the line that has them counts
  if (!(n > 0) || !Number.isFinite(t) || now - t > KEEP) return
  const id = (o.message?.id || o.requestId || o.timestamp || '').slice(-ID).padStart(ID, '.')
  if (w.seen.has(id)) return
  w.seen.add(id)
  const { slots, ids } = w.count
  const slot = Math.floor(t / SLOT)
  const day = Math.floor(t / DAY)
  slots[slot] = (slots[slot] ?? 0) + n
  ids[day] = (ids[day] ?? '') + id
}

/** Adds the answers found in some transcript lines, each one once. */
export function addLines(text: string, w: Work, now: number): void {
  let at = text.indexOf('"usage"')
  while (at >= 0) {
    const end = text.indexOf('\n', at)
    addAnswer(text.slice(text.lastIndexOf('\n', at) + 1, end < 0 ? undefined : end), w, now)
    at = end < 0 ? -1 : text.indexOf('"usage"', end)
  }
}

/** The four windows, and the last 30 days one by one (today last). */
export function sumUp(count: Count, now: number, files: number): Totals {
  const d = new Date(now)
  const midnights = Array.from({ length: 30 }, (_, i) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 29 + i).getTime())
  const r: Totals = { d2: 0, d7: 0, d14: 0, d30: 0, days: midnights.map(() => 0), at: now, files }
  for (const [slot, n] of Object.entries(count.slots)) {
    const t = Number(slot) * SLOT
    const age = now - t
    if (age <= 30 * DAY) r.d30 += n
    if (age <= 14 * DAY) r.d14 += n
    if (age <= 7 * DAY) r.d7 += n
    if (age <= 2 * DAY) r.d2 += n
    let i = midnights.length - 1
    while (i >= 0 && t < midnights[i]!) i--
    if (i >= 0) r.days[i]! += n
  }
  return r
}

// ─── Reading the transcripts ─────────────────────────────────────────────
/** Bytes of a string in UTF-8. */
export function utf8Len(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++ }
    else n += 3
  }
  return n
}

export async function projectsDir($: EngineInterface): Promise<string> {
  const own = await $.env.get('CLAUDE_CONFIG_DIR')
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
  return `${own ?? `${home}/.claude`}/projects`
}

type Found = { path: string; size: number; mtimeMs: number }
async function listJsonl($: EngineInterface, root: string, under: string, depth: number, into: Found[]): Promise<void> {
  let entries
  try { entries = await $.fs.list(root + under) } catch { return }
  for (const e of entries) {
    const path = `${under}/${e.name}`
    if (e.kind === 'dir' && depth < 4) await listJsonl($, root, path, depth + 1, into)
    else if (e.kind === 'file' && e.name.endsWith('.jsonl')) into.push({ path, size: e.size, mtimeMs: e.mtimeMs })
  }
}

/** Reads what the transcripts gained since the count; `step` hears of each piece read. */
async function countMore($: EngineInterface, w: Work, now: number, step: (read: number, toRead: number, files: number) => Promise<void>) {
  const root = await projectsDir($)
  const found: Found[] = []
  await listJsonl($, root, '', 0, found)
  if (found.length === 0) return { read: 0, files: 0 }
  const { files, slots, ids } = w.count
  // where to go on in each file: from the start in one that is new or was
  // rewritten shorter (its answers already counted are recognised), nowhere in
  // one untouched for a month
  const from = (f: Found) => {
    const known = files[f.path]
    if (known === undefined) return now - f.mtimeMs > KEEP ? f.size : 0
    return known > f.size ? 0 : known
  }
  const toRead = found.reduce((a, f) => a + f.size - from(f), 0)
  let read = 0
  for (const f of found) {
    let at = from(f)
    while (at < f.size) {
      const length = Math.min(CHUNK, f.size - at)
      let text: string
      try { text = await $.fs.read(root + f.path, { offset: at, length }) } catch { break }
      const cut = text.lastIndexOf('\n')
      // no line end: the last line is still being written, or it is longer than a read (a picture) and is stepped over
      if (cut < 0 && at + length >= f.size) break
      if (cut >= 0) addLines(text.slice(0, cut), w, now)
      const gain = cut < 0 ? length : Math.max(1, length - utf8Len(text.slice(cut + 1)))
      at += gain
      read += gain
      files[f.path] = at
      await step(read, toRead, found.length)
    }
    files[f.path] = at
  }
  // forget what no longer matters
  const there = new Set(found.map(f => f.path))
  for (const p of Object.keys(files)) if (!there.has(p)) delete files[p]
  for (const s of Object.keys(slots)) if (now - Number(s) * SLOT > KEEP) delete slots[s]
  for (const d of Object.keys(ids)) if (now - Number(d) * DAY > KEEP + DAY) delete ids[d]
  return { read, files: found.length }
}

// ─── One count for all sessions ──────────────────────────────────────────
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const asTotals = (v: unknown): Totals | null =>
  isRecord(v) && [v.d2, v.d7, v.d14, v.d30, v.at, v.files].every(n => typeof n === 'number') && Array.isArray(v.days) ? (v as Totals) : null
const asCount = (v: unknown): Count | null =>
  isRecord(v) && v.v === 1 && typeof v.at === 'number' && isRecord(v.files) && isRecord(v.slots) && isRecord(v.ids) ? (v as Count) : null

let mine: Work | undefined // this session's own copy, when it is the one that counted last
let savedAt = 0
let busy = false
export function resetTotals() { mine = undefined; savedAt = 0; busy = false }

/**
 * The totals as they stand: another session's when it counted within the last
 * minute (or is counting now), else this session brings them up to date.
 * `show` hears the progress of a long count. Null when there is nothing yet.
 */
export async function refreshTotals($: EngineInterface, show: (t: Totals) => Promise<void>): Promise<Totals | null> {
  if (busy) return null
  busy = true
  try {
    const now = Date.now()
    const shared = asTotals(await $.store.get('totals'))
    if (shared && shared.pct === undefined && now - shared.at < FRESH) return shared

    // one session counts at a time: whoever moves the lease first
    const lease = await $.store.get('totalsLease', { isVersioned: true })
    const until = isRecord(lease.value) ? Number(lease.value.until ?? 0) : 0
    if (until > now && until <= now + LEASE) return shared
    const claim = await $.store.set('totalsLease', { until: now + LEASE }, { ifVersion: lease.version })
    if (!claim.isSet) return shared

    const stored = asCount(await $.store.get('totalsCount'))
    const w = mine && (!stored || mine.count.at >= stored.at) ? mine : workOn(stored ?? undefined)
    mine = w
    const save = async () => { savedAt = Date.now(); await $.store.set('totalsCount', w.count) }
    let lastSave = Date.now()
    try {
      const { read, files } = await countMore($, w, now, async (done, toRead, count) => {
        if (Date.now() - lastSave < SAVE_EVERY) return
        lastSave = Date.now()
        const soFar = { ...sumUp(w.count, now, count), pct: Math.min(99, Math.floor((done / Math.max(1, toRead)) * 100)) }
        w.count.at = Date.now()
        await save()
        await $.store.set('totals', soFar)
        await $.store.set('totalsLease', { until: Date.now() + LEASE })
        await show(soFar)
      })
      if (files === 0 && w.count.at > 0) return shared // the folder can't be read just now: what was counted stands
      const totals = sumUp(w.count, now, files)
      w.count.at = now
      if (read >= SAVE_BYTES || !stored || Date.now() - savedAt > SAVE_AFTER) await save()
      await $.store.set('totals', totals)
      return totals
    } finally {
      await $.store.set('totalsLease', { until: 0 })
    }
  } finally {
    busy = false
  }
}

// ─── The last 30 days as small bars ──────────────────────────────────────
export function barsSvg(days: readonly number[], color: string, today: string): string {
  const top = Math.max(1, ...days)
  const bars = days.map((n, i) => {
    const h = n > 0 ? Math.max(1, Math.round((n / top) * 24)) : 1
    return `<rect x="${i * 6}" y="${24 - h}" width="4" height="${h}" fill="${i === days.length - 1 ? today : color}"${n > 0 ? '' : ' opacity="0.35"'}/>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${days.length * 6 - 2} 24" width="${days.length * 6 - 2}" height="24">${bars.join('')}</svg>`
}

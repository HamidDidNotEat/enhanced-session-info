import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { addLines, barsSvg, resetTotals, sumUp, utf8Len, workOn } from '../hooks/totals.js'

const DAY = 86_400_000
const NOW = Date.now() // the count measures ages from the real time
const answer = (id: string, ageDays: number, u: Record<string, number>, req = 'r') =>
  JSON.stringify({ type: 'assistant', requestId: req, timestamp: new Date(NOW - ageDays * DAY).toISOString(), message: { id, usage: u } })
const windows = (t: { d2: number; d7: number; d14: number; d30: number }) => [t.d2, t.d7, t.d14, t.d30]

test('utf8Len counts bytes, not characters', () => {
  expect(utf8Len('abc')).toBe(3)
  expect(utf8Len('é')).toBe(2)
  expect(utf8Len('€')).toBe(3)
  expect(utf8Len('😀')).toBe(4)
})

test('each answer counts once, with all four token kinds', () => {
  const w = workOn()
  const a = answer('msg_1', 1, { input_tokens: 1, output_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 })
  addLines([a, a, JSON.stringify({ type: 'user', message: { usage: { input_tokens: 9 } } }), 'not json "usage"', ''].join('\n'), w, NOW)
  addLines(a, w, NOW) // the same answer copied into a forked transcript
  expect(windows(sumUp(w.count, NOW, 1))).toEqual([1111, 1111, 1111, 1111])
  // what is stored is enough to go on from: a later session recognises the answer
  const later = workOn(JSON.parse(JSON.stringify(w.count)))
  addLines(a + '\n' + answer('msg_2', 1, { output_tokens: 5 }), later, NOW)
  expect(sumUp(later.count, NOW, 1).d30).toBe(1116)
})

test('an answer whose first line came with empty figures still counts', () => {
  const w = workOn()
  addLines([answer('msg_1', 1, { output_tokens: 0 }), answer('msg_1', 1, { output_tokens: 7422 }), answer('msg_1', 1, { output_tokens: 7422 })].join('\n'), w, NOW)
  expect(sumUp(w.count, NOW, 1).d2).toBe(7422)
})

test('the windows add up what is inside 2, 7, 14 and 30 days, and each day has its bar', () => {
  const w = workOn()
  addLines([1, 5, 10, 20, 40].map((age, i) => answer(`msg_${age}`, age, { output_tokens: 10 ** i })).join('\n'), w, NOW)
  const t = sumUp(w.count, NOW, 1)
  expect(windows(t)).toEqual([1, 11, 111, 1111])
  expect(t.days).toHaveLength(30)
  expect(t.days.reduce((a, b) => a + b, 0)).toBe(1111)
  expect(t.days[28]).toBe(1) // yesterday
  expect(barsSvg(t.days, '#111111', '#222222').match(/<rect/g)).toHaveLength(30)
})

const PANE = {
  plugin: 'enhanced-session-info', component: 'Pane', requestId: 'ps-activity', surface: 'desktop',
  props: { title: 'PS> Activity', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

// The engine beneath, with a disk of transcripts and a store
function engine(on: On, disk: Record<string, string>, stored: Record<string, unknown> = {}) {
  resetTotals()
  const seen = { reads: 0, lists: 0 }
  const clock = mock.clock(on)
  // the store all sessions share, with the versions a claim is made against
  const store = new Map(Object.entries(stored).map(([k, value]) => [k, { value, version: 1 }]))
  on('store.get', (_, e) => {
    const { key, isVersioned } = e as { key: string; isVersioned?: boolean }
    const held = store.get(key)
    return { value: held?.value, ...(isVersioned && { version: held?.version ?? 0 }) } as never
  })
  on('store.set', (_, e) => {
    const { key, value, ifVersion } = e as { key: string; value: unknown; ifVersion?: number }
    const at = store.get(key)?.version ?? 0
    if (ifVersion !== undefined && ifVersion !== at) return { value: { isSet: false, version: at } } as never
    store.set(key, { value: JSON.parse(JSON.stringify(value)), version: at + 1 })
    return { value: ifVersion === undefined ? undefined : { isSet: true, version: at + 1 } } as never
  })
  mock.env(on, { USERPROFILE: 'C:/elsewhere', CLAUDE_CONFIG_DIR: 'C:/home/.claude' })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('session.surfaces', () => ({ value: ['desktop'] }) as never)
  on('session.messages', () => ({ value: [] }))
  on('command.register', () => ({ value: { command: 'activity' } }))
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000, tokens: 10 }, rateLimits: [] } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.run', () => ({ text: '' }))
  on('fs.list', (_, e) => {
    seen.lists++
    const dir = (e as { path: string }).path.replaceAll('\\', '/') + '/'
    const names = new Map<string, 'file' | 'dir'>()
    for (const p of Object.keys(disk)) if (p.startsWith(dir)) { const rest = p.slice(dir.length); const i = rest.indexOf('/'); names.set(i < 0 ? rest : rest.slice(0, i), i < 0 ? 'file' : 'dir') }
    if (names.size === 0) throw new Error('ENOENT')
    return { value: [...names].map(([name, kind]) => ({ name, kind, size: kind === 'file' ? (disk[dir + name] ?? '').length : 0, mtimeMs: NOW, isLink: false })) } as never
  })
  on('fs.read', (_, e) => {
    const { offset = 0, length } = e as { offset?: number; length?: number }
    const path = (e as { path: string }).path.replaceAll('\\', '/')
    if (!(path in disk)) throw new Error('ENOENT') // e.g. the helpers' status file
    seen.reads++
    return { value: (disk[path] ?? '').slice(offset, length === undefined ? undefined : offset + length) } as never
  })
  const put = (key: string, value: unknown) => store.set(key, { value, version: (store.get(key)?.version ?? 0) + 1 })
  return { clock, seen, put }
}
const P = 'C:/home/.claude/projects/'

test('the pane shows the totals of every transcript, counting each answer once, then only what was added', async ($, on) => {
  const disk: Record<string, string> = {
    [P + 'p1/s1.jsonl']: [answer('a', 1, { output_tokens: 5 }), answer('b', 3, { output_tokens: 7 }), answer('e', 20, { output_tokens: 13 })].join('\n') + '\n',
    [P + 'p1/s1/subagents/x.jsonl']: answer('c', 10, { input_tokens: 11 }) + '\n',
    [P + 'p2/fork.jsonl']: answer('a', 1, { output_tokens: 5 }) + '\n' + answer('d', 0.5, { output_tokens: 2 }), // last line unfinished
  }
  const { clock, seen, put } = engine(on, disk)
  const line = async () => {
    const ui = await $.ui.mount(PANE)
    const found = (await ui.find({ type: 'Text', text: /2 days|count|could not draw/ }))?.text
    await ui.unmount()
    return found
  }
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.advance(1000)
  await clock.settle()
  // 'a' once (the fork copies it), 'd' not counted while its line is unfinished
  expect(await line()).toBe('2 days 5 · week 12 · 2 weeks 23 · month 36')
  const status = ((await $.command.run({ command: 'activity', args: '' } as never)) as { text: string }).text
  expect(status).toContain('token totals: 3 transcripts')

  // a file that grew is read from where the count stopped; the others are not opened
  disk[P + 'p2/fork.jsonl'] += '\n'
  put('totals', { d2: 0, d7: 0, d14: 0, d30: 0, days: [], at: 0, files: 0 }) // the last result is too old
  const before = seen.reads
  await clock.advance(60_000)
  await clock.settle()
  expect(await line()).toBe('2 days 7 · week 14 · 2 weeks 25 · month 38')
  expect(seen.reads - before).toBe(1)

  // a transcript rewritten shorter is read again, and its answers are not counted twice
  disk[P + 'p1/s1.jsonl'] = answer('a', 1, { output_tokens: 5 }) + '\n' + answer('f', 1, { output_tokens: 1 }) + '\n'
  put('totals', { d2: 0, d7: 0, d14: 0, d30: 0, days: [], at: 0, files: 0 })
  await clock.advance(60_000)
  await clock.settle()
  expect(await line()).toBe('2 days 8 · week 15 · 2 weeks 26 · month 39')
})

test('a result another session counted within the minute is shown as it is, and nothing is read', async ($, on) => {
  const days = Array.from({ length: 30 }, () => 1)
  const { clock, seen } = engine(on, { [P + 'p/s.jsonl']: answer('a', 1, { output_tokens: 5 }) + '\n' }, { totals: { d2: 2_000_000, d7: 3_000_000_000, d14: 4, d30: 5, days, at: NOW, files: 7 } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.advance(1000)
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /2 days/ }))?.text).toBe('2 days 2.0M · week 3.00B · 2 weeks 4 · month 5')
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  await ui.unmount()
  expect(seen.lists).toBe(0)
})

test('no transcript yet: zeros, and no pile of retries', async ($, on) => {
  const { clock, seen } = engine(on, {})
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.advance(1000)
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /2 days/ }))?.text).toBe('2 days 0 · week 0 · 2 weeks 0 · month 0')
  await ui.unmount()
  await clock.advance(59_000)
  expect(seen.lists).toBe(1)
})

test('a folder that cannot be read for a moment does not undo the count', async ($, on) => {
  const disk: Record<string, string> = { [P + 'p/s.jsonl']: answer('a', 1, { output_tokens: 5 }) + '\n' }
  const { clock, seen, put } = engine(on, disk)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.advance(1000)
  await clock.settle()
  const line = async () => { const ui = await $.ui.mount(PANE); const t = (await ui.find({ type: 'Text', text: /2 days/ }))?.text; await ui.unmount(); return t }
  const kept = disk[P + 'p/s.jsonl']!
  delete disk[P + 'p/s.jsonl']
  put('totals', { d2: 5, d7: 5, d14: 5, d30: 5, days: [], at: 0, files: 1 })
  await clock.advance(60_000)
  await clock.settle()
  expect(await line()).toContain('2 days 5')
  disk[P + 'p/s.jsonl'] = kept
  const before = seen.reads
  await clock.advance(60_000)
  await clock.settle()
  expect(await line()).toContain('2 days 5')
  expect(seen.reads).toBe(before) // and it is not read again from the start
})

test('while another session is counting, this one waits for its result', async ($, on) => {
  const { clock, seen, put } = engine(on, { [P + 'p/s.jsonl']: answer('a', 1, { output_tokens: 5 }) + '\n' }, { totalsLease: { until: Date.now() + 60_000 } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.advance(1000)
  await clock.settle()
  expect(seen.lists).toBe(0)
  put('totalsLease', { until: 0 }) // that session was closed halfway
  await clock.advance(5000)
  await clock.settle()
  expect(seen.lists).toBeGreaterThan(0)
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /2 days/ }))?.text).toContain('2 days 5')
  await ui.unmount()
})

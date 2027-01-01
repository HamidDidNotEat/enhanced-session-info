// A whole turn as the engine raises it: what the header and the log say at each point
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const pane = (placement: 'dock' | 'widget' = 'dock') => ({
  plugin: 'enhanced-session-info', component: 'Pane', requestId: 'ps-activity', surface: 'desktop',
  props: { title: 'PS> Activity', isFocused: false, bodyColumns: 80, placement, scroll: { offset: 0, bodyRows: 80 }, view: {} },
}) as const

type Chunk = { kind: string; index?: number; text?: string; json?: string; id?: string; name?: string; stopReason?: string; usage?: unknown }
type Loose = {
  turn: { start: (e: unknown) => Promise<unknown>; step: (e: unknown) => AsyncIterable<unknown>; complete: (e: unknown) => Promise<unknown> }
  tool: { call: (e: unknown) => Promise<unknown> }
  session: { state: (e: unknown) => Promise<unknown>; attach: (e: unknown) => Promise<unknown>; detach: (e: unknown) => Promise<unknown> }
  agent: { spawn: (e: unknown) => Promise<unknown> }
  classic: { PreCompact: (e: unknown) => Promise<unknown>; PostCompact: (e: unknown) => Promise<unknown> }
}

function engine(on: On, w: { chunks?: Chunk[]; onChunk?: (i: number) => Promise<void>; windows?: () => string[]; usage?: object; messages?: unknown[]; tool?: () => object | Promise<object> } = {}) {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { DELEGATIONS_STATUS_FILE: 'C:\\none.json' })
  const reads = { status: 0 }
  on('fs.read', () => { reads.status++; throw new Error('ENOENT') })
  on('fs.list', () => { throw new Error('ENOENT') })
  on('session.surfaces', () => ({ value: w.windows ? w.windows() : ['desktop'] }) as never)
  on('session.messages', (_, e) => ({ value: (w.messages ?? []).slice(-((e as { last?: number }).last ?? 4096)) }) as never)
  on('agent.list', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'ps-activity', title: 'x', isShown: true, isPlaced: true, isFocused: false }] }))
  on('command.register', () => ({ value: { command: 'activity' } }))
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  on('session.usage', () => ({ value: w.usage ?? { startedAt: 0, context: { window: 1000, tokens: 10 }, rateLimits: [] } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  on('session.detach', (_, e) => ({ clientId: e.clientId }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('session.measure', (_, e) => ({ changed: e.changed }) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('tool.call', () => (w.tool ? w.tool() : { result: {}, text: 'ok' }) as never)
  on('agent.spawn', () => ({ model: 'm', agentId: 'A1' }) as never)
  on('classic.PreCompact', () => ({}) as never)
  on('classic.PostCompact', () => ({}) as never)
  on('turn.step', async function* () {
    for (const [i, c] of (w.chunks ?? []).entries()) { await w.onChunk?.(i); yield c as never }
    return { turnId: 't1', index: 0, answer: '', toolUses: [], stopReason: 'tool_use', usage: null } as never
  })
  return { clock, reads }
}
const USE = { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50 }
const over = (more: object = {}) => ({ turnId: 't1', reason: 'answer', answer: 'ok', durationMs: 1000, isAborted: false, ...more })

test('thinking, a call being written, and the call running: each is said while it happens', async ($, on) => {
  const go = $ as unknown as Loose
  const said: string[] = []
  const look = async () => {
    const ui = await $.ui.mount(pane())
    const lines = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    said.push(lines.find(l => /^(◆|¶|✎|▸|⋯|⏸) ?(thinking|writing|waiting|Write)/.test(l)) ?? '-')
    await ui.unmount()
  }
  engine(on, {
    chunks: [
      { kind: 'thinking', index: 0, text: 'let me' }, { kind: 'thinking', index: 0, text: ' see' },
      { kind: 'text', index: 1, text: 'I will write it.' },
      { kind: 'tool', index: 2, id: 'u1', name: 'Write' }, { kind: 'input', index: 2, json: 'x'.repeat(5000) },
      { kind: 'stop', stopReason: 'tool_use', usage: USE },
    ],
    onChunk: async i => { if ([0, 1, 3, 4].includes(i)) await look() },
    tool: () => ({ isError: true, result: 'x', text: 'EACCES: no\naccess' }),
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await go.turn.start({ text: 'write the file', turnId: 't1' })
  for await (const _ of go.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-6', effort: 'max', messageCount: 1 })) { /* the engine reads on */ }
  expect(said[0]).toMatch(/^⋯ waiting for the model to answer · 0s/)
  expect(said[1]).toMatch(/^◆ thinking · 0s/)
  expect(said[2]).toMatch(/^¶ writing its answer/)
  expect(said[3]).toMatch(/^✎ writing its Write call/)

  await go.tool.call({ tool: 'Write', tool_use_id: 'u1', file_path: 'C:\\app\\a.txt', content: 'x' })
  const ui = await $.ui.mount(pane())
  // the row the model wrote became the call's: one row, with what went wrong under it
  const rows = (await ui.findAll({ type: 'Text', text: /▸ Write/ })).filter(t => t.text.startsWith('├─'))
  expect(rows).toHaveLength(1)
  expect(rows[0]!.text).toMatch(/^├─ ▸ Write · a\.txt ✗/)
  expect((await ui.find({ type: 'Text', text: /EACCES/ }))?.text).toContain('EACCES: no access')
  // 100 tokens out, of which the text and the call took all: nothing left to call thinking
  expect((await ui.find({ type: 'Text', text: /◆ thinking ✓/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /● running/ }))?.text).toContain('1 step · 1 tool · 100 tok out')
  await ui.unmount()

  await go.turn.complete(over())
  const end = await $.ui.mount(pane())
  expect((await end.find({ type: 'Text', text: /■ answered/ }))?.text).toMatch(/· 1 tool · 100 tok out/)
  expect((await end.find({ type: 'Text', text: /○ idle/ }))?.text).toBeDefined()
  await end.unmount()
})

test('hidden thinking still says how much it was', async ($, on) => {
  const go = $ as unknown as Loose
  engine(on, { chunks: [{ kind: 'thinking', index: 0, text: '' }, { kind: 'text', index: 1, text: 'x'.repeat(400) }, { kind: 'stop', stopReason: 'end_turn', usage: { ...USE, output_tokens: 5800 } }] })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await go.turn.start({ text: 'think', turnId: 't1' })
  for await (const _ of go.turn.step({ turnId: 't1', index: 0, model: 'm', messageCount: 1 })) { /* reads on */ }
  const ui = await $.ui.mount(pane())
  expect((await ui.find({ type: 'Text', text: /├─ ◆/ }))?.text).toBe('├─ ◆ thinking (text hidden by the API) · ≈ 5.7k tokens ✓')
  await ui.unmount()
})

test('Stop closes what was still open, and says so', async ($, on) => {
  const go = $ as unknown as Loose
  engine(on, { chunks: [{ kind: 'tool', index: 0, id: 'u1', name: 'Bash' }] })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await go.turn.start({ text: 'go', turnId: 't1' })
  for await (const _ of go.turn.step({ turnId: 't1', index: 0, model: 'm', messageCount: 1 })) { /* cut before the call ran */ }
  await go.turn.complete(over({ reason: 'aborted', isAborted: true }))
  const ui = await $.ui.mount(pane())
  expect((await ui.find({ type: 'Text', text: /├─ ▸ Bash/ }))?.text).toContain('✗')
  expect((await ui.findAll({ type: 'Text', text: /stopped/ })).length).toBeGreaterThanOrEqual(2) // under the row, and at the turn's end
  expect(await ui.find({ type: 'Text', text: / …/ })).toBeUndefined() // nothing looks as if it still ran
  await ui.unmount()
})

test('waiting on the person shows, in the pane and minimized, and goes away', async ($, on) => {
  const go = $ as unknown as Loose
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await go.turn.start({ text: 'go', turnId: 't1' })
  await go.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  for (const placement of ['dock', 'widget'] as const) {
    const ui = await $.ui.mount(pane(placement))
    expect((await ui.find({ type: 'Text', text: /⏸/ }))?.text).toMatch(/^⏸ waiting for you to allow or refuse a step · 0s/)
    await ui.unmount()
  }
  await go.session.state({ status: 'busy' })
  const ui = await $.ui.mount(pane())
  expect(await ui.find({ type: 'Text', text: /⏸/ })).toBeUndefined()
  await ui.unmount()
})

test('minimized, the pane is a few lines without buttons', async ($, on) => {
  const go = $ as unknown as Loose
  engine(on, { usage: { startedAt: 0, context: { window: 1000, tokens: 250 }, rateLimits: [{ kind: 'five_hour', percentUsed: 23.5 }] } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await go.turn.start({ text: 'go', turnId: 't1' })
  const ui = await $.ui.mount(pane('widget'))
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['● running 0s', '⋯ waiting for the model to answer · 0s', '5h session 23.5% · context 25%'])
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

test('minimized, a long step keeps its time in sight', async ($, on) => {
  const go = $ as unknown as Loose
  let seen: string | undefined
  engine(on, { tool: async () => { // looked at while the call runs
    const ui = await $.ui.mount(pane('widget'))
    seen = (await ui.findAll({ type: 'Text' }))[1]?.text
    await ui.unmount()
    return { result: {}, text: 'ok' }
  } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await go.turn.start({ text: 'go', turnId: 't1' })
  await go.tool.call({ tool: 'Bash', tool_use_id: 'u1', command: 'x', description: 'Build the whole project and then run every one of its tests twice' })
  expect(seen).toMatch(/^▸ Bash · Build the whole project.*… · 0s$/)
})

test('the prompt cache: how long it lasts, then what a message costs without it', async ($, on) => {
  const cache = { isWarm: true, ttl: '1h', expiresAt: Date.now() + 40 * 60_000, recacheTokens: 214_000 }
  const { clock } = engine(on, { usage: { startedAt: 0, context: { window: 1000, tokens: 10 }, rateLimits: [], promptCache: cache } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.settle()
  let ui = await $.ui.mount(pane())
  expect((await ui.find({ type: 'Text', text: /prompt cache/ }))?.text).toContain('warm, expires in 40m')
  await ui.unmount()
  cache.expiresAt = Date.now() - 1000
  await $.session.measure({ context: { window: 1000 }, rateLimits: [], changed: ['promptCache'] } as never)
  await clock.settle()
  ui = await $.ui.mount(pane())
  expect((await ui.find({ type: 'Text', text: /prompt cache/ }))?.text).toContain('expired, the next message re-reads 214.0k tokens')
  await ui.unmount()
})

test('the call that launched a subagent gives way to the subagent\'s own row', async ($, on) => {
  const go = $ as unknown as Loose
  engine(on, { chunks: [{ kind: 'tool', index: 0, id: 'u9', name: 'Agent' }] })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await go.turn.start({ text: 'go', turnId: 't1' })
  for await (const _ of go.turn.step({ turnId: 't1', index: 0, model: 'm', messageCount: 1 })) { /* reads on */ }
  await go.turn.start({ text: 'the prompt', turnId: 's1', agentId: 'A1' }) // whichever comes first
  await go.agent.spawn({ tool_use_id: 'u9', prompt: 'the prompt', description: 'Check the tests', subagentType: 'Explore' })
  const ui = await $.ui.mount(pane())
  expect(await ui.find({ type: 'Text', text: /▸ Agent/ })).toBeUndefined()
  expect(await ui.findAll({ type: 'Text', text: /⎇ Explore · Check the tests …/ })).toHaveLength(1)
  await ui.unmount()
})

test('compacting shows while it runs', async ($, on) => {
  const go = $ as unknown as Loose
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await go.turn.start({ text: 'go', turnId: 't1' })
  await go.classic.PreCompact({ trigger: 'auto', custom_instructions: null })
  let ui = await $.ui.mount(pane())
  expect((await ui.find({ type: 'Text', text: /^⇣ compacting the conversation · 0s/ }))?.text).toBeDefined()
  await ui.unmount()
  await go.classic.PostCompact({ trigger: 'auto', compact_summary: 's' })
  ui = await $.ui.mount(pane())
  expect((await ui.find({ type: 'Text', text: /├─ ⇣ compacting the conversation · the context is full ✓/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('a session opened again shows its last turns, read back from the conversation', async ($, on) => {
  const { clock } = engine(on, { messages: [
    { role: 'user', text: 'fix the bug', toolUses: [] },
    { role: 'assistant', text: 'Fixed.', toolUses: [{ tool_use_id: 'u1', tool: 'Edit', input: { file_path: 'C:\\a\\b.ts' } }] },
  ] })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.settle()
  const ui = await $.ui.mount(pane())
  expect((await ui.find({ type: 'Text', text: /fix the bug/ }))?.text).toContain('C:\\Claude>')
  expect((await ui.find({ type: 'Text', text: /▸ Edit · b\.ts/ }))?.text).toBe('├─ ▸ Edit · b.ts ✓') // no time: it isn't known
  expect((await ui.find({ type: 'Text', text: /○ idle/ }))?.text).toContain('read back from the conversation')
  // nothing used in this run yet: no column of zeros
  expect((await ui.find({ type: 'Text', text: /^Tokens since opened/ }))?.text).toBe('Tokens since opened: none yet')
  expect(await ui.find({ type: 'Text', text: /Cache read/ })).toBeUndefined()
  await ui.unmount()
})

test('a reopened session looks further back when its last turn is very long', async ($, on) => {
  const long = [{ role: 'user', text: 'the big job', toolUses: [] }, ...Array.from({ length: 700 }, (_, i) => ({ role: 'assistant', text: '', toolUses: [{ tool_use_id: `u${i}`, tool: 'Bash', input: { command: `step ${i}` } }] }))]
  const { clock } = engine(on, { messages: long })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.settle()
  const ui = await $.ui.mount(pane())
  expect((await ui.find({ type: 'Text', text: /the big job/ }))?.text).toContain('C:\\Claude>')
  expect((await ui.find({ type: 'Text', text: /step 699/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('with no window on the session, the timers rest; they start again when one is back', async ($, on) => {
  const go = $ as unknown as Loose
  let windows = ['desktop']
  const { clock, reads } = engine(on, { windows: () => windows })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.advance(5000)
  expect(reads.status).toBeGreaterThan(3)
  windows = []
  await go.session.detach({ surface: 'desktop', clientId: 'app', reason: 'detach' })
  await clock.advance(3000)
  const before = reads.status
  await clock.advance(20_000)
  expect(reads.status).toBe(before)
  windows = ['desktop']
  await go.session.attach({ surface: 'desktop', clientId: 'app' })
  await clock.advance(5000)
  expect(reads.status).toBeGreaterThan(before + 3)
})

test('a very long turn draws the newest rows, and the rest on a press', async ($, on) => {
  const go = $ as unknown as Loose
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await go.turn.start({ text: 'a long job', turnId: 't1' })
  for (let i = 0; i < 320; i++) await go.tool.call({ tool: 'Bash', command: `step ${i}`, tool_use_id: `u${i}` })
  const ui = await $.ui.mount(pane())
  const rows = async () => (await ui.findAll({ type: 'Text', text: /^├─ ▸ Bash/ })).length
  expect((await ui.find({ type: 'Text', text: /a long job/ }))?.text).toBeDefined() // its prompt still heads it
  expect(await rows()).toBe(79)
  expect((await ui.find({ type: 'Text', text: /older steps/ }))?.text).toContain('show 220 older steps')
  await ui.press({ key: 'fold-older' })
  expect(await rows()).toBe(299)
  await ui.unmount()
})

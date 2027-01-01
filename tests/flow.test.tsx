import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'enhanced-session-info',
  component: 'Pane',
  requestId: 'ps-activity',
  props: { title: 'PS> Activity', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

const done = (turnId: string, agentId?: string) =>
  ({ turnId, agentId, reason: 'answer', answer: 'ok', durationMs: 1000, isAborted: false }) as never

// $ with loose types, for inputs whose full types are too deep for TypeScript
const loose = ($: unknown) => $ as { tool: { call: (e: unknown) => Promise<unknown> }; turn: { start: (e: unknown) => Promise<unknown> } }

// The engine beneath the plugin, as a session has it
function engine(on: On, onOpen: () => void = () => {}, onRead: () => void = () => {}) {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { DELEGATIONS_STATUS_FILE: 'C:\\none.json' })
  on('fs.read', () => { onRead(); throw new Error('ENOENT') })
  on('session.surfaces', () => ({ value: [] })) // a window, when there is one, comes in session.start or session.attach
  on('session.messages', () => ({ value: [] }))
  on('agent.list', () => ({ value: [{ id: 'a1', type: 'Explore', description: 'Look into the logs' }] }) as never)
  on('ui.open', () => { onOpen(); return { value: { isPlaced: true } } })
  on('ui.panes', () => ({ value: [] }))
  on('command.register', () => ({ value: { command: 'activity' } }))
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000, tokens: 10 }, rateLimits: [] } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('tool.call', () => ({ result: {} }) as never)
  return clock
}

test('a subagent row closes when it finishes and stays with its turn', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })

  await $.turn.start({ text: 'first prompt', turnId: 'm1' })
  await loose($).tool.call({ tool: 'Bash', command: 'ls' })
  await loose($).turn.start({ text: 'look into the logs', turnId: 's1', agentId: 'a1' })
  await loose($).tool.call({ tool: 'Read', file_path: 'C:\\x\\app.log', agentId: 'a1' })

  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // its type and task head the row; its own steps sit under it, one level deeper than the main loop's
  expect((await ui.find({ type: 'Text', text: /├─ ⎇ Explore/ }))?.text).toMatch(/Look into the logs …/)
  const read = await ui.find({ type: 'Text', text: /▸ Read/ })
  const bash = await ui.find({ type: 'Text', text: /▸ Bash/ })
  expect(read!.text.indexOf('▸')).toBeGreaterThan(bash!.text.indexOf('▸'))
  await ui.unmount()

  await $.turn.complete(done('s1', 'a1'))
  await $.turn.complete(done('m1'))
  // a new prompt keeps the previous turn, and its subagent with it
  await $.turn.start({ text: 'second prompt', turnId: 'm2' })

  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /├─ ⎇ Explore/ }))?.text).toMatch(/Look into the logs ✓ {2}▸ 1 step$/)
  expect((await ui.find({ type: 'Text', text: /first prompt/ }))?.text).toContain('C:\\Claude>')
  expect((await ui.find({ type: 'Text', text: /answered/ }))?.text).toContain('■')
  // done, it folds its steps away until pressed
  expect(await ui.find({ type: 'Text', text: /▸ Read/ })).toBeUndefined()
  await ui.press({ key: 'fold-agent:a1' })
  expect((await ui.find({ type: 'Text', text: /▸ Read/ }))?.text).toContain('app.log')
  await ui.unmount()
})

test('/clear empties the pane but keeps the text color', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'color-Amber' })
  await ui.unmount()

  await $.turn.start({ text: 'old conversation', turnId: 'm1' })
  await $.turn.complete(done('m1'))
  await $.session.end({ reason: 'clear', sessionId: 'x' } as never)

  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /old conversation/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /Waiting for the first prompt/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /● Amber/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('a script run (claude -p) opens no pane and reads no status file', async ($, on) => {
  let opened = 0
  let reads = 0
  const clock = engine(on, () => { opened++ }, () => { reads++ })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await $.turn.start({ text: 'scripted', turnId: 'm1' })
  await clock.advance(5000)
  expect(opened).toBe(0)
  expect(reads).toBe(0) // no poll of the helpers file
})

test('the desktop (SDK mode, window attached later) gets the pane and the poll', async ($, on) => {
  let opened = 0
  let reads = 0
  const clock = engine(on, () => { opened++ }, () => { reads++ })
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  expect(opened).toBe(0)
  await $.session.attach({ surface: 'desktop', clientId: 'app' } as never)
  await clock.advance(1500)
  expect(opened).toBeGreaterThan(0)
  expect(reads).toBeGreaterThan(0) // the poll reads the helpers file
})

test('a repeated id (a retried step) still gives every row its own key', async ($, on) => {
  engine(on)
  on('command.run', () => ({ text: '' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await $.turn.start({ text: 'retry prompt', turnId: 'm1' })
  await loose($).tool.call({ tool: 'Bash', command: 'first try', tool_use_id: 'same-id' })
  await loose($).tool.call({ tool: 'Bash', command: 'second try', tool_use_id: 'same-id' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /first try/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /second try/ }))?.text).toBeDefined()
  await ui.unmount()
  const r = (await $.command.run({ command: 'activity', args: '' } as never)) as { text: string }
  expect(r.text).toMatch(/feed: \d+ rows, 0 repeated ids/)
})

test('/activity feed 1 draws only the newest row; dump saves the rows', async ($, on) => {
  engine(on)
  let saved = ''
  on('fs.write', (_, e) => { saved = String((e as { text?: string }).text ?? ''); return { value: undefined } })
  on('command.run', () => ({ text: '' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await $.turn.start({ text: 'older prompt', turnId: 'm1' })
  await $.turn.start({ text: 'newest prompt', turnId: 'm2' })
  const run = async (args: string) => ((await $.command.run({ command: 'activity', args } as never)) as { text: string }).text
  expect(await run('feed 1')).toContain('the newest 1 rows')
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /newest prompt/ }))?.text).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /older prompt/ })).toBeUndefined()
  await ui.unmount()
  expect(await run('feed all')).toContain('all rows')
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /older prompt/ }))?.text).toBeDefined()
  await ui.unmount()
  expect(await run('dump')).toContain('enhanced-session-info-feed.json')
  expect(saved).toContain('newest prompt')
})

test('every row of the log is drawn on one line, thinking text included', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await $.turn.start({ text: 'a prompt\nover two lines', turnId: 'm1' })
  await loose($).tool.call({ tool: 'Bash', command: 'echo a\necho b' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const texts = await ui.findAll({ type: 'Text' })
  expect(texts.filter(t => t.text.includes('\n')).map(t => t.text)).toEqual([])
  await ui.unmount()
})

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
  expect((await ui.find({ type: 'Text', text: /subagent/ }))?.text).toContain('…')
  await ui.unmount()

  await $.turn.complete(done('s1', 'a1'))
  await $.turn.complete(done('m1'))
  // a new prompt keeps the previous turn, and its subagent with it
  await $.turn.start({ text: 'second prompt', turnId: 'm2' })

  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /subagent/ }))?.text).toContain('✓')
  expect((await ui.find({ type: 'Text', text: /first prompt/ }))?.text).toContain('C:\\Claude>')
  expect((await ui.find({ type: 'Text', text: /answered/ }))?.text).toContain('■')
  // the subagent's own tool sits one level deeper than the main loop's
  const read = await ui.find({ type: 'Text', text: /▸ Read/ })
  const bash = await ui.find({ type: 'Text', text: /▸ Bash/ })
  expect(read!.text.indexOf('▸')).toBeGreaterThan(bash!.text.indexOf('▸'))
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

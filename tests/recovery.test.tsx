import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'enhanced-session-info',
  component: 'Pane',
  requestId: 'ps-activity',
  props: { title: 'PS> Activity', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

type Pane = { id: string; title: string; isShown: boolean; isFocused: boolean; isPlaced: boolean }
const listed = (p: Partial<Pane>): Pane[] => [{ id: 'ps-activity', title: 'PS> Activity', isShown: true, isFocused: false, isPlaced: true, ...p }]

// The engine beneath the plugin: `panes` is what $.ui.panes() lists, `surfaces` what draws
function engine(on: On, w: { panes: () => Pane[]; surfaces: () => string[]; opened: () => void; status?: string }) {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { DELEGATIONS_STATUS_FILE: 'C:\\fixture\\status.json' })
  on('fs.read', () => {
    if (w.status === undefined) throw new Error('ENOENT')
    return { value: w.status }
  })
  on('ui.open', () => { w.opened(); return { value: { isPlaced: true } } })
  on('ui.panes', () => ({ value: w.panes() }) as never)
  on('session.surfaces', () => ({ value: w.surfaces() }) as never)
  on('command.register', () => ({ value: { command: 'activity' } }))
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000, tokens: 10 }, rateLimits: [] } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  on('command.run', () => ({ text: '' }))
  return clock
}

test('a pane the engine lists but never placed is opened when the window connects', async ($, on) => {
  let opened = 0
  engine(on, { panes: () => listed({ isPlaced: false, isShown: false }), surfaces: () => [], opened: () => { opened++ } })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await $.session.attach({ surface: 'desktop', clientId: 'app' } as never)
  expect(opened).toBeGreaterThan(0)
})

test('a shown pane still blank 3 s after the window connects is opened again, once', async ($, on) => {
  let opened = 0
  const clock = engine(on, { panes: () => listed({}), surfaces: () => ['desktop'], opened: () => { opened++ } })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await $.session.attach({ surface: 'desktop', clientId: 'app' } as never)
  expect(opened).toBe(0) // listed, placed and shown: no open yet (no flicker)
  await clock.advance(3500) // ...but nothing has drawn it
  expect(opened).toBe(1)
  await clock.advance(10_000)
  expect(opened).toBe(1) // only once
})

test('a pane that draws is not opened again (no flicker)', async ($, on) => {
  let opened = 0
  const clock = engine(on, { panes: () => listed({}), surfaces: () => ['desktop'], opened: () => { opened++ } })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await $.session.attach({ surface: 'desktop', clientId: 'app' } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' }) // the window draws it
  await clock.advance(3500)
  expect(opened).toBe(0)
  await ui.unmount()
})

test('without an attach event, the live work starts once a window is there', async ($, on) => {
  let opened = 0
  let windows: string[] = []
  const clock = engine(on, { panes: () => [], surfaces: () => windows, opened: () => { opened++ } })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.advance(4000)
  expect(opened).toBe(0) // nothing draws yet
  windows = ['desktop'] // the app connects, and no session.attach comes
  await clock.advance(2500)
  expect(opened).toBeGreaterThan(0)
})

test('/activity reopens the pane and says what the mod sees', async ($, on) => {
  let opened = 0
  engine(on, { panes: () => listed({}), surfaces: () => ['desktop'], opened: () => { opened++ } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.unmount()
  const before = opened
  const r = (await $.command.run({ command: 'activity', args: '' } as never)) as { text: string }
  expect(opened).toBe(before + 1)
  expect(r.text).toContain('Activity pane reopened.')
  expect(r.text).toContain('live: yes · windows attached: desktop')
  expect(r.text).toContain('pane: placed, shown')
  expect(r.text).toMatch(/drawn: [1-9]\d* times/)
  expect(r.text).toContain('last drawing error: none')
})

test('an odd status file hides only the Helpers box, the pane still draws', async ($, on) => {
  const odd = JSON.stringify({ codex: { state: 'idle', active: [], limits: { windows: 'not a list' } } })
  const clock = engine(on, { panes: () => [], surfaces: () => ['desktop'], opened: () => {}, status: odd })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.advance(1500) // the poll reads the file
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Helpers: the status file couldn't be read/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /Windows PowerShell · Claude/ }))?.text).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /could not draw/ })).toBeUndefined()
  await ui.unmount()
})

test('/activity minimal draws only the header; show all brings the rest back', async ($, on) => {
  engine(on, { panes: () => listed({}), surfaces: () => ['desktop'], opened: () => {} })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  const run = async (args: string) => ((await $.command.run({ command: 'activity', args } as never)) as { text: string }).text
  expect(await run('minimal')).toContain('Showing the header only')
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Windows PowerShell · Claude/ }))?.text).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Text color:/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Tokens: measuring|Context/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /PS C:\Claude> _/ })).toBeUndefined()
  await ui.unmount()
  expect(await run('show tokens')).toContain('Showing: tokens.')
  expect(await run('hide nonsense')).toContain('Unknown section')
  expect(await run('show all')).toContain('hidden sections: none')
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Text color:/ }))?.text).toBeDefined()
  await ui.unmount()
})

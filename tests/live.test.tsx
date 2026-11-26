import { expect, mock, test } from 'claude-code/testing'

const TICK = { plugin: 'enhanced-session-info', key: 'tick' } as const

test('the pane ticks every second while Claude works, then slows down', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('command.register', () => ({ value: { command: 'activity' } }))
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000, tokens: 10 }, rateLimits: [] } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'done' }))
  let ticks = 0
  on('state.set', (_, e, next) => {
    if ((e as { key?: string }).key === TICK.key) ticks++
    return next(e)
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  const read = async () => ticks

  await $.turn.start({ text: 'hi', turnId: 't1' })
  const before = await read()
  await clock.advance(5000)
  const during = await read()
  expect(during - before).toBeGreaterThanOrEqual(4)

  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'ok', durationMs: 5000, isAborted: false } as never)
  const idle0 = await read()
  await clock.advance(5000)
  expect((await read()) - idle0).toBe(0) // idle: only every 30 s
  await clock.advance(30_000)
  expect((await read()) - idle0).toBeGreaterThanOrEqual(1)
})

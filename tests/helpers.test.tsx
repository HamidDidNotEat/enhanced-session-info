import { expect, mock, test, type TestBody } from 'claude-code/testing'

const PANE = {
  plugin: 'enhanced-session-info',
  component: 'Pane',
  requestId: 'ps-activity',
  props: { title: 'PS> Activity', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString()
const day = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// A fixture shaped like the real file: one live Codex run, one stale one
// (its wrapper was killed), and Gemini idle with a run that just finished.
const STATUS = {
  updated: iso(0),
  codex: {
    state: 'running',
    active: [
      {
        id: 'codex-1', pid: 111, task: 'Count the scripts', step: 'Running: dir /b *.ps1',
        dir: 'C:\\x', mode: 'read-only', model: 'codex-model', started: iso(-8000), heartbeat: iso(0),
        tokens: { input: 31574, cached: 24832, output: 141, reasoning: 0, total: 31715, context_window: 258400 },
      },
      { id: 'codex-2', pid: 222, task: 'Killed run', step: 'Planning', started: iso(-60000), tokens: null },
    ],
    today: { day: day(), runs: 2, tokens: 63364, models: {} },
    limits: {
      source: 'codex', plan: 'example', limit_reached: null, checked: iso(0),
      windows: [{ name: 'primary', used_percent: 1, left_percent: 99, window_minutes: 43200, resets_at: '2026-12-25T00:42:38+01:00' }],
    },
  },
  gemini: {
    state: 'idle',
    active: [],
    last: {
      id: 'gemini-1', task: 'Summarize the wrapper', status: 'done', ended: iso(-20000), seconds: 12,
      tokens: { total: 17188 }, model: 'gemini-3-flash-preview', preview: 'It wraps the Gemini CLI.',
      transcript: 'C:\\Users\\me\\.claude\\delegations\\x-gemini.txt',
    },
    today: { day: '2020-01-01', runs: 1, tokens: 17188, models: {} }, // an old day: counts as 0
    limits: { source: 'local-estimate', models: { 'gemini-3-flash-preview': { tokens_today: 17188, requests_today_est: 3, requests_per_day: null, requests_left_est: null } } },
  },
}

test('Codex and Gemini show live from the status file, with stale runs dropped', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { DELEGATIONS_STATUS_FILE: 'C:\\fixture\\status.json' })
  let reads = 0
  on('fs.read', (_, e) => {
    if (e.path !== 'C:\\fixture\\status.json') return { value: '' }
    reads++
    // the 2nd read is half-written: the previous state must stay
    return { value: reads === 2 ? '{"codex": {"sta' : '\uFEFF' + JSON.stringify(STATUS) }
  })
  on('process.run', (_, e) => {
    const pid = String(e.argv[2]).replace('PID eq ', '')
    return { value: { exitCode: 0, stdout: pid === '111' ? `"powershell.exe","111"` : 'INFO: No tasks', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('command.register', () => ({ value: { command: 'activity' } }))
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000, tokens: 10 }, rateLimits: [] } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))

  // as the desktop app starts it: SDK mode (isInteractive false), the window attaching afterwards
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await $.session.attach({ surface: 'desktop', clientId: 'app' } as never)
  await clock.advance(1000) // 1st poll: good read
  await clock.advance(1000) // 2nd poll: half-written file

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^Codex/ }))?.text).toContain('working')
    expect((await ui.find({ type: 'Text', text: /Count the scripts/ }))?.text).toContain('codex-model')
    expect((await ui.find({ type: 'Text', text: /↳/ }))?.text).toContain('Running: dir /b *.ps1')
    expect((await ui.find({ type: 'Text', text: /tokens: 31\.7k/ }))?.text).toContain('24.8k cached')
    expect((await ui.find({ type: 'Text', text: /30-day 99% left/ }))?.text).toContain('Dec 25')
    expect(await ui.find({ type: 'Text', text: /Killed run/ })).toBeUndefined() // pid 222 is gone
    expect((await ui.find({ type: 'Text', text: /^Gemini/ }))?.text).toContain('idle')
    expect((await ui.find({ type: 'Text', text: /last: Summarize/ }))?.text).toContain('✓ done')
    // limits and today share one line; Codex's day is today, Gemini's is an old one and counts as 0
    expect((await ui.find({ type: 'Text', text: /30-day 99% left/ }))?.text).toContain('today: 2 runs · 63.4k tok')
    expect((await ui.find({ type: 'Text', text: /no daily limits set/ }))?.text).toContain('today: 0 runs · 0 tok')
    await ui.unmount()
  }
})

const pacificDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

async function geminiLine($: Parameters<TestBody>[0], on: Parameters<TestBody>[1], gemini: unknown, limits: unknown) {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { DELEGATIONS_STATUS_FILE: 'C:\\fixture\\status.json' })
  on('fs.read', (_, e) => {
    if (e.path === 'C:\\fixture\\status.json') return { value: JSON.stringify({ updated: iso(0), gemini }) }
    if (e.path === 'C:\\fixture\\limits.json') return { value: JSON.stringify(limits) }
    throw new Error('ENOENT')
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('session.surfaces', () => ({ value: ['desktop'] }) as never)
  on('command.register', () => ({ value: { command: 'activity' } }))
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000, tokens: 10 }, rateLimits: [] } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.advance(1000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const text = (await ui.find({ type: 'Text', text: /today: \d+ runs/ }))?.text
  await ui.unmount()
  return text
}

const LIMITS = { gemini: { 'gemini-3.1-pro-preview': { requests_per_day: 20 }, 'gemini-3.1-pro-preview-customtools': { requests_per_day: 20 }, 'gemini-3-flash-preview': { requests_per_day: 200 }, 'gemini-x': { requests_per_day: null } } }

test('Gemini shows Pro and Flash requests left today from limits.json', async ($, on) => {
  const text = await geminiLine($, on, {
    state: 'idle', active: [],
    today: { day: pacificDay(), runs: 2, tokens: 30000, models: { 'gemini-3-flash-preview': { runs: 2, tokens: 30000, api_calls_est: 7 } } },
  }, LIMITS)
  expect(text).toMatch(/^ *Pro ~20\/20 left · Flash ~193\/200 left · resets \d\d:\d\d · today: 2 runs · 30\.0k tok$/)
})

test('a run that Google stopped for quota shows it, until the Pacific day ends', async ($, on) => {
  const text = await geminiLine($, on, {
    state: 'idle', active: [],
    last: { id: 'g', task: 'Big read', status: 'fail', ended: iso(-60_000), seconds: 30, preview: "QUOTA: Google's daily quota reached (HTTP 429) for auto" },
    today: { day: pacificDay(), runs: 1, tokens: 0, models: {} },
  }, LIMITS)
  expect(text).toContain('Google says the quota is used up (429) · Pro ~20/20 left · Flash ~200/200 left')
})

test('no status file: no helpers box', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, { DELEGATIONS_STATUS_FILE: 'C:\\missing.json' })
  on('fs.read', () => { throw new Error('ENOENT') })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^Helpers/ })).toBeUndefined()
  await ui.unmount()
})

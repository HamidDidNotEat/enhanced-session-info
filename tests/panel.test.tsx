import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'enhanced-session-info',
  component: 'Pane',
  requestId: 'ps-activity',
  props: { title: 'PS> Activity', isFocused: false, bodyColumns: 70, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

const USAGE = {
  startedAt: Date.now() - 2 * 3_600_000,
  cost: { usd: 9.8 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 11, resetsAt: new Date(Date.now() + 30 * 60_000).toISOString() },
    { kind: 'seven_day', percentUsed: 1, resetsAt: new Date(Date.now() + 6 * 86_400_000).toISOString() },
  ],
  context: {
    window: 1_000_000,
    tokens: 266_200,
    breakdown: {
      categories: [
        { name: 'System prompt', tokens: 10_600, color: 'x', isDeferred: false, kind: 'used' },
        { name: 'MCP tools', tokens: 14_300, color: 'x', isDeferred: false, kind: 'used' },
        { name: 'Memory files', tokens: 658, color: 'x', isDeferred: false, kind: 'used' },
        { name: 'Skills', tokens: 6_700, color: 'x', isDeferred: false, kind: 'used' },
        { name: 'Messages', tokens: 209_500, color: 'x', isDeferred: false, kind: 'used' },
        { name: 'Free space', tokens: 700_000, color: 'x', isDeferred: false, kind: 'free' },
      ],
      totalTokens: 266_200, maxTokens: 1_000_000, rawMaxTokens: 1_000_000, autocompactSource: 'model-default',
      percentage: 27, gridRows: [], model: 'claude-opus-5-5',
      memoryFiles: [{ path: 'C:\\Users\\me\\.claude\\CLAUDE.md', type: 'User', tokens: 658 }],
      mcpTools: [
        { name: 'a', serverName: 'server-a', tokens: 9000, isLoaded: true },
        { name: 'b', serverName: 'server-b', tokens: 5300, isLoaded: true },
      ],
      agents: [],
      skills: { totalSkills: 30, includedSkills: 28, tokens: 6700, skillFrontmatter: [{ name: 'docs', source: 'plugin', tokens: 900 }] },
      autoCompactThreshold: 800_000, isAutoCompactEnabled: true, apiUsage: null,
    },
  },
}

test('the token panel shows the extra figures and folds out lists', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('command.register', () => ({ value: { command: 'activity' } }))
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  on('session.usage', () => ({ value: USAGE }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await clock.settle() // let the first measurement land

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /auto-compact at 800\.0k/ }))?.text).toContain('533.8k left')
    expect((await ui.find({ type: 'Text', text: /Free space/ }))?.text).toContain('700.0k')
    expect((await ui.find({ type: 'Text', text: /pace:/ }))?.text).toContain('measuring')
    expect((await ui.find({ type: 'Text', text: /^Context/ }))?.text).toContain('266.2k / 1.00M (27%)')
    // the bold name sits inside its row
    expect((await ui.find({ type: 'Text', text: /System prompt.*10\.6k/ }))?.text).toContain('├─')
    // $/h counts from when the app opened the session, not the session's first launch
    expect(await ui.find({ type: 'Text', text: /Since opened/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /server-a/ })).toBeUndefined()
    await ui.press({ key: 'fold-mcp' })
    expect((await ui.find({ type: 'Text', text: /server-a/ }))?.text).toContain('9.0k · 1 tools')
    await ui.press({ key: 'fold-mcp' }) // fold it back for the next surface
    await ui.unmount()
  }
})

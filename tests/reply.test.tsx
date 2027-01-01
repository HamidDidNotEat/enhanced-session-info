import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'enhanced-session-info',
  component: 'Pane',
  requestId: 'ps-activity',
  props: { title: 'PS> Activity', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const REPLY = `# Title here

Some **bold** and \`code\` and *italic* text with a [link](https://example.com).

- first item
- second item
  1. nested

| Col A | Col B |
|---|---|
| 1 | two |

\`\`\`ts
const x = 1
\`\`\`

> a quote

---
`

test('the app colors the replies itself: its own drawing stays, only the words change color', async ($, on) => {
  const looks: { style?: { AssistantMessage?: { color?: string; padding?: number } } }[] = []
  on('theme.set', (_, e) => { looks.push(e as never); return { value: { isDrawn: true, requestId: 'look' } } })
  on('store.set', () => ({ value: undefined }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'color-Green' })
  expect(looks.at(-1)?.style?.AssistantMessage).toMatchObject({ color: '#3ff23f', padding: 0 })
  const ui = await $.ui.mount({ plugin: 'enhanced-session-info', surface: 'desktop', component: 'AssistantMessage', props: { text: REPLY, isFirstOfReply: true } })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
  await pane.press({ key: 'color-White' })
  expect(looks.at(-1)?.style).toBeUndefined() // white is the app's own
  await pane.unmount()
})

// An app that can't color replies: the mod draws them
const noStyle = (on: On) => on('theme.set', (_, e) => {
  if ('style' in e) throw new Error('unknown attribute style')
  return { value: { isDrawn: true, requestId: 'look' } }
})

test('a reply is redrawn in the chosen color, with its formatting', async ($, on) => {
  noStyle(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('store.set', () => ({ value: undefined }))

  for (const surface of ['desktop'] as const) {
    const pane = await $.ui.mount({ ...PANE, surface })
    await pane.press({ key: 'color-Green' })
    await pane.unmount()

    const ui = await $.ui.mount({
      plugin: 'enhanced-session-info', surface, component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    const bold = await ui.find({ type: 'Text', text: /^bold$/ })
    expect(bold?.text).toBe('bold')
    const row = await ui.find({ type: 'Text', text: /Col A/ })
    expect(row?.text).toContain('│')
    const item = await ui.find({ type: 'Text', text: /second item/ })
    expect(item?.text).toContain('•')
    await ui.unmount()
  }
})

test('odd markdown still draws (empty or unclosed code, lone pipes, deep lists)', async ($, on) => {
  noStyle(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('store.set', () => ({ value: undefined }))
  // anything that reaches the engine's own drawing is a refusal of ours
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>ENGINE FALLBACK</Text>
  })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'color-Cyan' })
  await pane.unmount()

  const ODD = [
    '```', '```', // empty code block
    '|', '| only one cell |', '|---|',
    '- a', '  - b', '    - c', '      - d',
    '1) first', '10. tenth',
    '# H1', '###### H6', '#nothashtag',
    '**unclosed bold and `unclosed code',
    '> quote with **bold**',
    '***', '___',
    'line with a [link](https://example.com) and *it*',
    '```python', 'print("never closed")',
  ].join('\n')
  const ui = await $.ui.mount({
    plugin: 'enhanced-session-info', surface: 'desktop', component: 'AssistantMessage',
    props: { text: ODD, isFirstOfReply: true },
  })
  expect(await ui.find({ type: 'Text', text: /ENGINE FALLBACK/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /tenth/ }))?.text).toContain('10.')
  // not a heading: it joins the next line into one paragraph, as markdown does
  expect((await ui.find({ type: 'Text', text: /#nothashtag/ }))?.text).toBe('#nothashtag **unclosed bold and `unclosed code')
  expect((await ui.find({ type: 'Text', text: /^ +◦ d$/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('white keeps the app\'s own drawing, and the terminal is untouched', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'enhanced-session-info', surface, component: 'AssistantMessage',
      props: { text: 'hello **world**', isFirstOfReply: true },
    })
    expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
    await ui.unmount()
  }
})

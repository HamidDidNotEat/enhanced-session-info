import { expect, test } from 'claude-code/testing'
import { addNode, arrange, closeLoop, currentStep, describeTool, keepTurns, pastFeed, promptLabel, trimFeed } from '../hooks/feed.js'
import type { FeedNode, TurnInfo } from '../types'

const node = (id: string, kind: FeedNode['kind'], more: Partial<FeedNode> = {}): FeedNode =>
  ({ id, turnId: 't1', kind, label: id, isDone: true, at: 1000, ...more })
const TURN: TurnInfo = { turnId: 't1', startedAt: 1000, tools: 0, steps: 1, outTokens: 0 }
const ids = (list: readonly FeedNode[], opened: string[] = []) => arrange(list, opened).map(r => r.node.id)

test('a call is told by its purpose, with the exact command or path under it', () => {
  expect(describeTool('Bash', { command: 'npm test\nnpm run lint', description: 'Run the tests' })).toEqual({ title: 'Run the tests', detail: 'npm test npm run lint' })
  expect(describeTool('Edit', { file_path: 'C:\\app\\src\\main.ts', old_string: 'a' })).toEqual({ title: 'main.ts', detail: 'C:\\app\\src\\main.ts' })
  expect(describeTool('Grep', { pattern: 'foo' })).toEqual({ title: 'foo' })
  expect(describeTool('Bash', { command: 'ls' })).toEqual({ detail: 'ls' })
  expect(describeTool('AskUserQuestion', { questions: [{ question: 'Which one?' }] })).toEqual({ title: 'Which one?' })
  expect(describeTool('ToolSearch', { query: 'select:mcp__srv_a__read_doc,WebSearch' })).toEqual({ title: 'read_doc, WebSearch' })
  expect(describeTool('mcp__x__do', { action: 'screenshot' })).toEqual({ title: 'screenshot' })
  expect(describeTool('mcp__x__do', { items: [1, 2] })).toEqual({})
})

test('a long turn keeps its prompt and what still runs when old steps drop off', () => {
  let list: FeedNode[] = [node('prompt', 'prompt'), node('slow', 'tool', { isDone: false })]
  for (let i = 0; i < 400; i++) list = addNode(list, node(`s${i}`, 'tool')).list
  expect(list).toHaveLength(300)
  expect(list[0]!.id).toBe('prompt')
  expect(list[1]!.id).toBe('slow')
  expect(list[list.length - 1]!.id).toBe('s399')
})

test('a subagent leaves the log together with its steps', () => {
  const list = [node('p', 'prompt'), node('a', 'agent', { agentId: 'A' }), node('a1', 'tool', { agentId: 'A' }), node('b', 'tool'), node('a2', 'tool', { agentId: 'A' }), node('c', 'tool')]
  expect(trimFeed(list, 5).map(n => n.id)).toEqual(['p', 'b', 'c'])
})

test('newest turn first, newest step right under the prompt', () => {
  const list = [node('p1', 'prompt'), node('x', 'tool'), node('p2', 'prompt', { turnId: 't2' }), node('y', 'tool', { turnId: 't2' }), node('z', 'text', { turnId: 't2' })]
  expect(ids(list)).toEqual(['p2', 'z', 'y', 'p1', 'x'])
})

test('two subagents at work keep their own steps, on top, without swapping places', () => {
  const run = { isDone: false }
  const list = [
    node('p', 'prompt'), node('A', 'agent', { agentId: 'A', ...run }), node('B', 'agent', { agentId: 'B', ...run }),
    node('b1', 'tool', { agentId: 'B' }), node('a1', 'tool', { agentId: 'A' }), node('b2', 'tool', { agentId: 'B' }), node('m', 'tool'),
  ]
  expect(ids(list)).toEqual(['p', 'A', 'a1', 'B', 'b2', 'b1', 'm'])
  // once done, a subagent folds to its own row, in its place in time; a press shows its steps
  const over = list.map(n => ({ ...n, isDone: true }))
  expect(ids(over)).toEqual(['p', 'm', 'B', 'A'])
  expect(ids(over, ['agent:B'])).toEqual(['p', 'm', 'B', 'b2', 'b1', 'A'])
  expect(arrange(over).find(r => r.node.id === 'B')!.fold).toEqual({ key: 'agent:B', isOpen: false, steps: 2 })
})

test('a subagent at work shows its last six steps, and follows into the next turn', () => {
  const steps = Array.from({ length: 9 }, (_, i) => node(`s${i}`, 'tool', { agentId: 'A' }))
  const list = [node('p1', 'prompt'), node('A', 'agent', { agentId: 'A', isDone: false }), ...steps, node('p2', 'prompt', { turnId: 't2' }), node('p3', 'prompt', { turnId: 't3' }), node('p4', 'prompt', { turnId: 't4' })]
  const kept = keepTurns(list, 2) // its own turn is long gone
  expect(ids(kept)).toEqual(['p4', 'A', 's8', 's7', 's6', 's5', 's4', 's3', 'p3'])
  expect(ids(kept, ['agent:A'])).toHaveLength(12)
})

test('rows that share an id still get a key each', () => {
  const keys = arrange([node('p', 'prompt'), node('same', 'tool'), node('same', 'tool')]).map(r => r.key)
  expect(new Set(keys).size).toBe(3)
  expect(addNode([node('same', 'tool')], node('same', 'tool')).id).toBe('same~2')
})

test('closing a loop leaves the other loops alone, and tells a call that never ran', () => {
  const open = { isDone: false }
  const list = [node('m', 'tool', open), node('d', 'tool', { ...open, isDraft: true }), node('A', 'agent', { ...open, agentId: 'A' }), node('a1', 'tool', { ...open, agentId: 'A' })]
  const main = closeLoop(list, undefined, 5000)
  expect(main.map(n => [n.id, n.isDone, n.note])).toEqual([['m', true, undefined], ['d', true, 'did not run'], ['A', false, undefined], ['a1', false, undefined]])
  expect(main[0]!.endedAt).toBe(5000)
  expect(closeLoop(list, undefined, 5000, 'stopped')[0]).toMatchObject({ isDone: true, isError: true, note: 'stopped' })
})

test('what Claude is doing right now', () => {
  const open = { isDone: false, at: 2000 }
  const say = (list: FeedNode[], t: TurnInfo | null = TURN) => { const n = currentStep(list, t); return n && `${n.icon} ${n.text}` }
  expect(say([], null)).toBeNull()
  expect(say([], { ...TURN, endedAt: 9 })).toBeNull()
  expect(say([node('p', 'prompt')])).toBe('⋯ waiting for the model to answer')
  expect(say([node('k', 'think', open)])).toBe('◆ thinking')
  expect(say([node('k', 'text', open)])).toBe('¶ writing its answer')
  expect(say([node('k', 'tool', { ...open, label: 'Write', isDraft: true, detail: '8.2k characters so far' })])).toBe('✎ writing its Write call · 8.2k characters so far')
  expect(say([node('k', 'tool', { ...open, label: 'Bash', title: 'Run the tests' }), node('l', 'tool', { ...open, label: 'Read' })])).toBe('▸ Bash · Run the tests (and 1 more)')
  expect(say([node('A', 'agent', { ...open, agentId: 'A', label: 'Explore', title: 'Find it' }), node('a1', 'tool', { ...open, agentId: 'A' })])).toBe('⎇ Explore · Find it')
  expect(say([node('A', 'agent', { ...open, agentId: 'A' }), node('B', 'agent', { ...open, agentId: 'B' })])).toBe('⎇ 2 subagents at work')
  // the wait for the model counts from the last thing that ended
  expect(currentStep([node('p', 'prompt'), node('t', 'tool', { endedAt: 7000 })], TURN)!.since).toBe(7000)
})

test('a conversation opened again gives its last turns back, without the notices in it', () => {
  const say = (role: 'user' | 'assistant', text: string, more = {}) => ({ role, text, toolUses: [], ...more })
  const past = pastFeed([
    say('user', 'one'), say('assistant', 'first answer'),
    say('user', 'two'), say('user', 'three'), say('user', '<system-reminder>be quiet</system-reminder>'),
    say('user', '<pasted_content id="1">four</pasted_content>'),
    say('assistant', 'on it', { toolUses: [{ tool_use_id: 'u1', tool: 'mcp__srv__look', input: { query: 'cats' } }, { tool_use_id: 'u2', tool: 'Bash', input: { command: 'x' }, isError: true, text: 'boom\nbad' }] }),
    say('user', '', { toolResults: [{}] }), say('user', '[Request interrupted by user]'),
  ])
  expect(past.filter(n => n.kind === 'prompt').map(n => n.label)).toEqual(['two', 'three', 'four'])
  expect(past.filter(n => n.kind === 'tool').map(n => [n.label, n.title ?? n.detail, n.note])).toEqual([['mcp:look', 'cats', undefined], ['Bash', 'x', 'boom bad']])
  expect(past.every(n => n.isDone && n.at === 0)).toBe(true)
})

test('steps without the message that began them still show, under a heading of their own', () => {
  const past = pastFeed([
    { role: 'user', text: 'This session is being continued from a previous conversation' },
    { role: 'assistant', text: 'Going on.', toolUses: [{ tool_use_id: 'u1', tool: 'Bash', input: { command: 'ls' } }] },
  ])
  expect(past.map(n => n.label)).toEqual(['(the last steps of an earlier message)', 'wrote', 'Bash'])
  expect(pastFeed([])).toEqual([])
})

test('a turn nobody typed says what woke Claude', () => {
  expect(promptLabel('')).toBe('(continue)')
  expect(promptLabel('<task-notification><task-id>x</task-id></task-notification>')).toBe('(a background task reported back)')
  expect(promptLabel('make the <Button> blue')).toBe('make the <Button> blue')
})

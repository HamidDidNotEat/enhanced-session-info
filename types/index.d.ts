export type NodeKind = 'prompt' | 'think' | 'text' | 'tool' | 'agent' | 'done'

export type FeedNode = {
  id: string
  turnId: string
  kind: NodeKind
  label: string
  detail?: string
  depth: number
  isDone: boolean
  isError?: boolean
  at: number
}

export type TurnInfo = {
  turnId: string
  startedAt: number
  endedAt?: number
  tools: number
  steps: number
  outTokens: number
}

export type UsageInfo = {
  contextTokens: number
  window: number
  categories: { name: string; tokens: number }[]
  limits: { kind: string; percentUsed: number; resetsAt?: string }[]
  usd?: number
  startedAt: number
  model: string
  free: number
  autoCompactAt?: number
  autoCompactOn: boolean
  mcpServers: { name: string; tokens: number; tools: number }[]
  memory: { name: string; tokens: number }[]
  skills: { name: string; tokens: number }[]
  skillsIncluded: number
  skillsTotal: number
}

// Things the pane remembers across turns
export type Extra = {
  history: { at: number; kind: string; p: number }[] // limit readings
  turnStartUsd?: number
  lastTurnUsd?: number
  lastTurnSecs?: number
  toolCounts: { name: string; count: number }[]
  runStartAt?: number // when the app opened this session (for $/h)
  runStartUsd?: number
}

export type OutSplit = {
  thinking: number
  text: number
  tools: number
  input: number
  cacheRead: number
  cacheWrite: number
  thinkingHidden: boolean // some thinking came without its text (the API hides it)
}

declare module 'claude-code' {
  interface PluginState {
    'enhanced-session-info': {
      feed: Shaped<FeedNode[]>
      turn: Shaped<TurnInfo | null>
      usage: Shaped<UsageInfo | null>
      split: Shaped<OutSplit>
      textColor: Shaped<number>
      tick: Shaped<number>
      extra: Shaped<Extra>
      open: Shaped<string[]>
      helperRev: Shaped<number>
      hidden: Shaped<string[]>
      feedMax: Shaped<number>
    }
  }
}

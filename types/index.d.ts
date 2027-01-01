export type NodeKind = 'prompt' | 'think' | 'text' | 'tool' | 'agent' | 'compact' | 'done'

export type FeedNode = {
  id: string
  turnId: string
  kind: NodeKind
  label: string
  title?: string // what it is about, in a few words
  detail?: string // the longer line under it
  note?: string // what went wrong, in one line
  isDone: boolean
  isError?: boolean
  isDraft?: boolean // a tool call Claude is still writing
  at: number // when it started; 0 for a row read back from the conversation
  endedAt?: number
  agentId?: string // the subagent this row belongs to, or is
}

export type TurnInfo = {
  turnId: string
  startedAt: number
  endedAt?: number
  tools: number
  steps: number
  outTokens: number
  model?: string
  effort?: string
}

// Tokens of every Claude Code session on this computer, over 2, 7, 14 and 30
// days, and day by day (30 figures, today last). `pct` is there while the very
// first count is still reading the transcripts.
export type TokenTotals = { d2: number; d7: number; d14: number; d30: number; days: number[]; at: number; files: number; pct?: number }

export type UsageInfo = {
  contextTokens: number
  window: number
  categories: { id: string; name: string; tokens: number }[]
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
  cache?: { ttl: '5m' | '1h'; expiresAt?: number; recacheTokens?: number } // the prompt cache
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

// Claude waits on the person: for what, and since when
export type Waiting = { for: string; since: number }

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
      totals: Shaped<TokenTotals | null>
      waiting: Shaped<Waiting | null>
    }
  }
}

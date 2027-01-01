import { expect, test } from 'claude-code/testing'

import { appendReadings, burnRate, fmt, fmtBig, fmtDur, fmtHM, mergeToolCounts, resetIn, shortTool, splitOutput } from '../hooks/calc.js'
import type { Reading } from '../hooks/calc.js'

test('hidden thinking is what is left of the output, not tool calls', async () => {
  // 1000 output tokens; 400 chars of text (~100 tok), 350 chars of tool JSON (~100 tok)
  const s = splitOutput(1000, 400, 350, true)
  expect(Math.round(s.text)).toBe(100)
  expect(Math.round(s.tools)).toBe(100)
  expect(Math.round(s.thinking)).toBe(800)
  expect(Math.round(s.text + s.tools + s.thinking)).toBe(1000)
})

test('no thinking block: the output is shared by text and tool calls', async () => {
  const s = splitOutput(300, 400, 800, false)
  expect(s.thinking).toBe(0)
  expect(Math.round(s.text)).toBe(100)
  expect(Math.round(s.tools)).toBe(200)
  expect(splitOutput(50, 0, 0, false)).toEqual({ thinking: 0, text: 50, tools: 0 })
  expect(splitOutput(0, 10, 10, true)).toEqual({ thinking: 0, text: 0, tools: 0 })
})

test('estimates larger than the real count are scaled down, never negative thinking', async () => {
  const s = splitOutput(100, 4000, 0, true) // ~1000 tok estimated, only 100 real
  expect(s.thinking).toBe(0)
  expect(Math.round(s.text)).toBe(100)
})

test('readings every 3 s still keep 3 hours of history', async () => {
  let h: Reading[] = []
  const t0 = 1_000_000_000
  // 3 h of readings every 3 s, the 5h limit climbing 1 point every 10 minutes
  for (let t = 0; t <= 3 * 3_600_000; t += 3000) {
    h = appendReadings(h, t0 + t, [{ kind: 'five_hour', p: 10 + Math.floor(t / 600_000) }, { kind: 'seven_day', p: 2 }])
  }
  const five = h.filter(r => r.kind === 'five_hour')
  expect(t0 + 3 * 3_600_000 - five[0]!.at).toBeGreaterThan(2.9 * 3_600_000) // the oldest is ~3 h back
  expect(h.length).toBeLessThan(500) // one reading a minute per kind at most
  expect(Math.abs(burnRate(h, 'five_hour')! - 6)).toBeLessThan(0.5) // 1 point / 10 min = 6 %/h
  expect(burnRate(h, 'seven_day')).toBe(0)
})

test('the pace restarts after a reset, and waits for 5 minutes of data', async () => {
  const h: Reading[] = [
    { at: 0, kind: 'five_hour', p: 80 },
    { at: 600_000, kind: 'five_hour', p: 90 },
    { at: 700_000, kind: 'five_hour', p: 1 }, // the window reset
    { at: 800_000, kind: 'five_hour', p: 2 },
  ]
  expect(burnRate(h, 'five_hour')).toBeUndefined() // only 100 s since the reset
  h.push({ at: 700_000 + 3_600_000, kind: 'five_hour', p: 13 })
  expect(Math.abs(burnRate(h, 'five_hour')! - 12)).toBeLessThan(1e-9)
})

test('MCP tool names are shortened, even when the server name has underscores', async () => {
  expect(shortTool('mcp__ccd_turn__update_plan')).toBe('mcp:update_plan')
  expect(shortTool('mcp__claude-in-chrome__computer')).toBe('mcp:computer')
  expect(shortTool('mcp__1a59c906-04da-521d-bda7-7f71b9f9e01c__batch')).toBe('mcp:batch')
  expect(shortTool('Bash')).toBe('Bash')
  // counts kept under the old long names merge with the new short ones
  expect(mergeToolCounts([
    { name: 'Edit', count: 50 },
    { name: 'mcp__ccd_turn__update_plan', count: 21 },
    { name: 'mcp:update_plan', count: 4 },
  ])).toEqual([{ name: 'Edit', count: 50 }, { name: 'mcp:update_plan', count: 25 }])
})

test('durations and reset times never read "60m"', () => {
  expect([0, 59.4, 59.6, 125, 3599.6, 4500].map(fmtDur)).toEqual(['0s', '59s', '1m 00s', '2m 05s', '1h 00m', '1h 15m'])
  expect([30_000, 3_599_000, 7_199_000, 86_399_000, 270_000_000].map(fmtHM)).toEqual(['1m', '1h 00m', '2h 00m', '1d 0h', '3d 3h'])
  const now = Date.now()
  expect(resetIn(new Date(now + 3 * 3_600_000 - 20_000).toISOString(), now)).toMatch(/^resets in 3h 00m \(\d\d:\d\d\)$/)
  expect(resetIn(new Date(now + 6 * 86_400_000).toISOString(), now)).toBe('resets in 6d 0h')
  expect(resetIn(new Date(now - 1).toISOString(), now)).toBe('')
  expect(resetIn(undefined, now)).toBe('')
})

test('token counts keep their unit at the edges', () => {
  expect([950, 12_345, 999_949, 999_950, 1_250_000].map(fmt)).toEqual(['950', '12.3k', '999.9k', '1.00M', '1.25M'])
  expect([999_950, 1_672_960, 9_949_999, 9_950_000, 362_400_000, 999_600_000, 2_220_000_000].map(fmtBig)).toEqual(['1.0M', '1.7M', '9.9M', '10M', '362M', '1.00B', '2.22B'])
})

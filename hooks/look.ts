// The look: console black, and Claude's replies in the text color picked in the
// pane. The rest of the app stays white and grey on black: its theme has one
// grey scale for every text and border (sidebar, input box, footer), so a
// tinted theme would tint all of them.
import type { EngineInterface, ThemeSetArgs } from 'claude-code'

import { makeColors } from './make-colors.js'

export const TEXT_COLORS = [
  { name: 'White', primary: '#ececec', secondary: '#cccccc' },
  { name: 'Gray', primary: '#cccccc', secondary: '#b4b4b4' },
  { name: 'Green', primary: '#3ff23f', secondary: '#2fd02f' },
  { name: 'Amber', primary: '#ffb000', secondary: '#e09a00' },
  { name: 'Cyan', primary: '#61d6d6', secondary: '#4dbaba' },
] as const

const { theme, problems } = makeColors({
  label: 'PowerShell',
  only: 'dark',
  roles: {
    accent: '#f9f1a5', // PS yellow (commands)
    danger: '#e74856',
    success: '#16c60c',
    warning: '#f9a825',
    pro: '#d670d6',
  },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#000000',
        'surface-1': '#000000',
        'surface-2': '#050505',
        'surface-3': '#0a0a0a',
        'text-primary': '#ececec',
        'text-secondary': '#cccccc',
        'text-muted': '#a6a6a6',
      },
    },
  },
})
const BLACK: ThemeSetArgs = { colors: theme, backdrop: { color: '#000000' } }

// Whether the app colors replies itself. It keeps its own drawing then (links,
// tables, lists, code); a build that can't leaves it to the mod's drawing.
let appColorsReplies = false
export const mustDrawReplies = (surface: string, color: number) =>
  color !== 0 && (surface === 'mobile' || (surface === 'desktop' && !appColorsReplies))

/** Paints the app black, with Claude's replies in the color. */
export async function applyLook($: EngineInterface, color: number): Promise<void> {
  const unpainted = problems.find(line => line.startsWith("Desktop won't paint"))
  if (unpainted !== undefined) $.ui.toast(unpainted)
  const c = TEXT_COLORS[color]
  if (color !== 0 && c) {
    try {
      // the box is black on black, with no room of its own: only the words change
      await $.theme.set({ ...BLACK, style: { AssistantMessage: { color: c.primary, backgroundColor: '#000000', padding: 0, radius: 0 } } })
      appColorsReplies = true
      return
    } catch {
      appColorsReplies = false // an older build, which takes no `style`
    }
  }
  await $.theme.set(BLACK)
}

/** The color picked in the pane, in whichever session. */
export async function savedColor($: EngineInterface): Promise<number> {
  const i = Number((await $.store.get('textColor')) ?? 0)
  return Number.isInteger(i) && i >= 0 && i < TEXT_COLORS.length ? i : 0
}

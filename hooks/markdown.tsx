// A small markdown drawer: Claude's replies redrawn with Text in one color,
// keeping headings, bold, italics, inline code, lists, quotes, tables and
// code blocks (code blocks use the app's own Code element and colors).
import type { RenderElement } from 'claude-code'

type Els = {
  Box: (props: Record<string, unknown>, ...children: unknown[]) => RenderElement
  Text: (props: Record<string, unknown>, ...children: unknown[]) => RenderElement
  Code: (props: Record<string, unknown>) => RenderElement
}
type Piece = string | RenderElement

const INLINE = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\*[^*\s\n][^*\n]*\*|\[[^\]\n]+\]\([^)\s]+\))/g

function inline(els: Els, src: string, color: string): Piece[] {
  const { Text } = els
  const out: Piece[] = []
  let last = 0
  for (const m of src.matchAll(INLINE)) {
    const tok = m[0]
    const at = m.index ?? 0
    if (at > last) out.push(src.slice(last, at))
    if (tok.startsWith('**') || tok.startsWith('__')) {
      out.push(<Text color={color} bold>{tok.slice(2, -2)}</Text>)
    } else if (tok.startsWith('`')) {
      out.push(<Text mono color={color} backgroundColor="#1c1c1c">{tok.slice(1, -1)}</Text>)
    } else if (tok.startsWith('[')) {
      const label = tok.slice(1, tok.indexOf(']'))
      out.push(<Text color={color} underline>{label}</Text>)
    } else {
      out.push(<Text color={color} italic>{tok.slice(1, -1)}</Text>)
    }
    last = at + tok.length
  }
  if (last < src.length) out.push(src.slice(last))
  return out
}

function table(els: Els, rows: string[], color: string): RenderElement {
  const { Box, Text } = els
  const cells = rows
    .filter(r => r.replace(/[-:|\s]/g, '') !== '') // drop the |---|---| line
    .map(r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim().replace(/\*\*|`/g, '')))
  const widths: number[] = []
  for (const row of cells) row.forEach((c, i) => { widths[i] = Math.max(widths[i] ?? 0, c.length) })
  return (
    <Box flexDirection="column">
      {cells.map((row, ri) => (
        <Text mono color={color} bold={ri === 0}>
          {row.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  │  ')}
        </Text>
      ))}
    </Box>
  )
}

export function drawMarkdown(els: Els, text: string, color: string): RenderElement {
  const { Box, Text, Code } = els
  const lines = text.replace(/\r/g, '').split('\n')
  const blocks: RenderElement[] = []
  let para: string[] = []
  let list: RenderElement[] = []

  const flushPara = () => {
    if (para.length) blocks.push(<Text color={color}>{inline(els, para.join(' '), color)}</Text>)
    para = []
  }
  const flushList = () => {
    if (list.length) blocks.push(<Box flexDirection="column">{list}</Box>)
    list = []
  }
  const flush = () => { flushPara(); flushList() }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const fence = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/)
    if (fence) {
      flush()
      const close = fence[1] ?? '```'
      const body: string[] = []
      i++
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith(close)) body.push(lines[i++] ?? '')
      const lang = fence[2] ?? ''
      blocks.push(lang ? <Code source={body.join('\n')} language={lang} /> : <Code source={body.join('\n')} />)
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flush()
      const rows: string[] = []
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] ?? '')) rows.push(lines[i++] ?? '')
      i--
      blocks.push(table(els, rows, color))
      continue
    }
    if (line.trim() === '') { flush(); continue }
    const hd = line.match(/^(#{1,6})\s+(.*)$/)
    if (hd) {
      flush()
      const level = (hd[1] ?? '#').length
      blocks.push(
        <Text color={color} bold size={level === 1 ? 'title' : level === 2 ? 'heading' : 'body'}>
          {inline(els, hd[2] ?? '', color)}
        </Text>,
      )
      continue
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); blocks.push(<Text dimColor>{'─'.repeat(40)}</Text>); continue }
    const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)
    if (li) {
      flushPara()
      const depth = Math.floor((li[1] ?? '').length / 2)
      const mark = /\d/.test(li[2] ?? '') ? (li[2] ?? '') : depth > 0 ? '◦' : '•'
      list.push(<Text color={color}>{'   '.repeat(depth)}{mark} {inline(els, li[3] ?? '', color)}</Text>)
      continue
    }
    const q = line.match(/^\s*>\s?(.*)$/)
    if (q) { flush(); blocks.push(<Text color={color} italic dimColor>│ {inline(els, q[1] ?? '', color)}</Text>); continue }
    if (list.length && /^\s{2,}\S/.test(line)) {
      list.push(<Text color={color}>{'     '}{inline(els, line.trim(), color)}</Text>)
      continue
    }
    flushList()
    para.push(line.trim())
  }
  flush()
  return <Box flexDirection="column" gap={1}>{blocks}</Box>
}

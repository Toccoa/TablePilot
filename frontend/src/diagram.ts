import type { Entity, Link } from './model'
type Point = { x: number; y: number }
export function arrange(nodes: Entity[], links: Link[], grid = false) {
  const result = new Map<string, Point>()
  const heights = [28, 28, 28]
  const referenced = new Set(links.map((l) => l.parent))
  const linked = (n: string) => referenced.has(n) || parents.get(n)!.size > 0
  const left = new Map(nodes.map((n) => [n.obj.name, n]))
  const parents = new Map(nodes.map((n) => [n.obj.name, new Set<string>()]))
  for (const l of links)
    if (l.table !== l.parent && left.has(l.parent)) parents.get(l.table)?.add(l.parent)
  // Place referenced tables first. Break cycles deterministically and use
  // the shortest lane for disconnected components.
  while (left.size) {
    const pending = (s: string) => [...parents.get(s)!].filter((p) => left.has(p)).length
    const name = [...left.keys()].sort(
      (a, b) =>
        Number(linked(b)) - Number(linked(a)) ||
        pending(a) - pending(b) ||
        parents.get(b)!.size - parents.get(a)!.size ||
        a.localeCompare(b),
    )[0]
    const n = left.get(name)!
    const x = [...parents.get(name)!].map((p) => result.get(p)?.x ?? -1)
    const right = Math.max(-1, ...x)
    const lane =
      grid || !linked(name)
        ? heights.indexOf(Math.min(...heights))
        : right < 0
          ? 0
          : Math.min(2, 1 + Math.floor(right / 349))
    result.set(name, { x: 28 + lane * 349, y: heights[lane] })
    heights[lane] += n.fields.length * 24 + 84
    left.delete(name)
  }
  return result
}
function escape(s: string) {
  return s
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
export function svgMap(
  items: Entity[],
  links: Link[],
  pos: (name: string) => Point,
  w: number,
  h: number,
) {
  const out = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      w +
      '" height="' +
      h +
      '" viewBox="0 0 ' +
      w +
      ' ' +
      h +
      '" font-family="system-ui,sans-serif" font-size="12"><rect width="100%" height="100%" fill="#f2f7fe"/>',
  ]
  function y(table: string, field: string) {
    const i = items.find((n) => n.obj.name === table)!.fields.findIndex((f) => f.name === field)
    return pos(table).y + (i < 0 ? 20 : 52 + 24 * i)
  }
  for (const l of links) {
    const a = pos(l.table),
      b = pos(l.parent),
      x = a.x + (a.x <= b.x ? 249 : 0),
      end = b.x + (b.x <= a.x ? 249 : 0)
    const mid = a.x === b.x ? x + 56 : (x + end) / 2,
      from = y(l.table, l.column),
      to = y(l.parent, l.key)
    out.push(
      '<path d="M ' +
        x +
        ' ' +
        from +
        ' C ' +
        mid +
        ' ' +
        from +
        ' ' +
        mid +
        ' ' +
        to +
        ' ' +
        end +
        ' ' +
        to +
        '" stroke="' +
        (l.guess ? '#889ab5" stroke-dasharray="5 4' : '#1878e9') +
        '" fill="none" stroke-width="1.7"><title>' +
        escape(l.table + '.' + l.column + ' → ' + l.parent + '.' + l.key) +
        '</title></path>',
    )
  }
  items.forEach(({ obj, fields }, i) => {
    const { x, y } = pos(obj.name)
    out.push(
      '<g transform="translate(' +
        x +
        ' ' +
        y +
        ')"><rect width="249" height="' +
        (40 + fields.length * 24) +
        '" rx="12" stroke="#b9d2ef" fill="white"/><clipPath id="c' +
        i +
        '"><rect width="239" height="' +
        (40 + fields.length * 24) +
        '"/></clipPath><g clip-path="url(#c' +
        i +
        ')"><text x="14" y="25" font-weight="bold" fill="#085eb3">' +
        escape(obj.name) +
        '</text>',
    )
    fields.forEach((f, j) =>
      out.push(
        '<text x="14" y="' +
          (56 + j * 24) +
          '" fill="#22384d">' +
          (f.primary ? 'PK · ' : '') +
          escape(f.name) +
          '<tspan fill="#7288a3">　' +
          escape(f.type) +
          '</tspan></text>',
      ),
    )
    out.push('</g></g>')
  })
  out.push('</svg>')
  return out.join('')
}

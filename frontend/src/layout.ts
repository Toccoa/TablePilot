export type Layout = {
  positions: [string, { x: number; y: number }][]
  zoom: number
  left: number
  top: number
  guess: boolean
  compact: boolean
  page: number
  filter: string
}
export function layoutKey(id: string, schema: string, smoke: boolean) {
  return (smoke ? 'tablepilot.smoke.er.' : 'tablepilot.er.') + JSON.stringify([id, schema])
}
export function readLayout(text: string | null): Layout | undefined {
  if (!text || text.length > 200000) return
  try {
    const d: Layout = JSON.parse(text)
    const coord = (v: number) => Number.isFinite(v) && v >= 0 && v <= 100000
    if (
      !Array.isArray(d.positions) ||
      d.positions.length > 24 ||
      !d.positions.every(([s, p]) => typeof s === 'string' && coord(p.x) && coord(p.y))
    )
      return
    if (
      !coord(d.left) ||
      !coord(d.top) ||
      !Number.isFinite(d.zoom) ||
      d.zoom < 0.15 ||
      d.zoom > 2 ||
      typeof d.guess !== 'boolean' ||
      typeof d.compact !== 'boolean' ||
      !Number.isInteger(d.page) ||
      d.page < 0 ||
      d.page > 209 ||
      typeof d.filter !== 'string'
    )
      return
    return d
  } catch {
    return
  }
}

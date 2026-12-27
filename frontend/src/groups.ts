export type Group = { id: string; name: string; parent: string }
export type ProjectState = { groups: Group[]; links: Record<string, string>; selected: string }
export const emptyProjects: ProjectState = { groups: [], links: {}, selected: '' }
export function loadProjects(raw: string | null): ProjectState {
  if (!raw) return emptyProjects
  try {
    const d = JSON.parse(raw) as ProjectState
    if (!Array.isArray(d.groups) || d.groups.length > 256 || typeof d.links !== 'object' || !d.links)
      return emptyProjects
    const seen = new Set<string>()
    for (const g of d.groups) {
      if (
        !g ||
        !/^g-[\w-]+$/.test(g.id) ||
        seen.has(g.id) ||
        typeof g.name !== 'string' ||
        !g.name.trim() ||
        g.name.length > 60 ||
        typeof g.parent !== 'string'
      )
        return emptyProjects
      seen.add(g.id)
    }
    const roots = d.groups.filter((g) => !g.parent).map((g) => g.id)
    if (d.groups.some((g) => g.parent && !roots.includes(g.parent))) return emptyProjects
    return {
      groups: d.groups,
      selected: roots.includes(d.selected) ? d.selected : '',
      links: Object.fromEntries(Object.entries(d.links).filter(([, v]) => seen.has(v))),
    }
  } catch {
    return emptyProjects
  }
}
export function removeGroup(d: ProjectState, g: Group) {
  const groups = d.groups.filter((n) => n.id !== g.id && n.parent !== g.id)
  const links = Object.fromEntries(
    Object.entries(d.links)
      .map(([k, v]) => [k, v === g.id ? g.parent : v])
      .filter(([, v]) => groups.some((n) => n.id === v)),
  )
  return { groups, links, selected: d.selected === g.id ? '' : d.selected }
}
export function projectOf(d: ProjectState, id: string) {
  const group = d.groups.find((g) => g.id === d.links[id])
  return group?.parent || group?.id || ''
}

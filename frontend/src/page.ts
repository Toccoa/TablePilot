export type Filter = { field: string; op: string; value: string }
export type Page = {
  index: number
  size: number
  sort: string
  desc: boolean
  any: boolean
  filters: Filter[]
}
export const initialPage: Page = { index: 0, size: 50, sort: '', desc: false, any: false, filters: [] }
export type ServerPage = {
  page: Page
  more: boolean
  columns: string[]
  busy: boolean
  change: (p: Page) => void
}

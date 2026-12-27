import type { Page } from './page'
import type { EditColumn, Snapshot } from './changes'
export type Session = { token: string; revision: string }
export type ConsoleReview = Review & { target: string; columns: EditColumn[] }
import type { EditView, Change, Review, Outcome } from './changes'
import { Call } from '@wailsio/runtime'
import type { Profile, Connection, DBObject, Column, Batch } from './data'
import { receiveQueryBatch } from './queryDelivery'
export async function call<T>(method: string, ...args: unknown[]): Promise<T> {
  return await Call.ByName('tablepilot/internal/desktop.Service.' + method, ...args)
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
import type { Job, Options, Sample, Review as FileReview } from './Transfer'
import type { Pair, Difference } from './Compare'
export const api = {
  pickDir: () => call<string>('PickProjectDirectory'),
  releaseDir: (key: string) => call<void>('ReleaseDirectory', key),
  directory: (key: string) =>
    call<{ path: string; files: string[]; partial: boolean }>('ProjectDirectory', key),
  projectSQL: (key: string, path: string) => call<string>('ProjectSQL', key, path),
  versions: (id: string, s: string) => call<import('./migrate').Version[]>('Versions', id, s),
  version: (id: string, s: string, key: string) =>
    call<import('./migrate').Shape[]>('ReadVersion', id, s, key),
  saveVersion: (id: string, s: string, name: string) =>
    call<import('./migrate').Version>('SaveVersion', id, s, name),
  deleteVersion: (id: string, s: string, key: string, name: string) =>
    call<void>('DeleteVersion', id, s, key, name),
  openSQL: () => call<import('./data').SQLFile>('OpenSQL'),
  saveSQL: (token: string, text: string) => call<import('./data').SQLFile>('SaveSQL', token, text),
  releaseSQL: (token: string) => call<void>('ReleaseSQL', token),
  definition: (id: string, schema: string, item: import('./model').Item) =>
    call<{ text: string; reason: string }>('Definition', id, schema, item.kind, item.name, item.owner),
  catalog: (id: string, schema: string) => call<import('./model').Catalog>('Catalog', id, schema),
  metrics: (id: string) => call<import('./model').Metrics>('Metrics', id),
  attributes: (id: string, o: DBObject) =>
    call<import('./Relations').Attr[]>('Attributes', id, o.schema, o.name),
  compareRows: (p: Pair) => call<Difference>('CompareRows', p),
  previewSync: (p: Pair, revision: string, ids: number[]) =>
    call<ConsoleReview>('PreviewSync', p, revision, ids),
  applySync: (token: string, table: string, prod: string, remove: boolean) =>
    call<void>('ApplySync', token, table, prod, remove),
  script: (id: string, text: string, manual: boolean) =>
    call<{ sql: string; line: number; write: boolean }[]>('Script', id, text, manual),
  pickStream: (id: string, o: DBObject) => call<Job>('PickStream', id, o.schema, o.name),
  sampleStream: (token: string, opts: Options) => call<Sample>('SampleStream', token, opts),
  reviewStream: (token: string, opts: Options) => call<FileReview>('ReviewStream', token, opts),
  applyStream: (token: string, id: string, table: string, prod: string) =>
    call<void>('ApplyStream', token, id, table, prod),
  newExport: (id: string) => call<Job>('NewExport', id),
  exportStream: (token: string, o: DBObject | undefined, page: Page, query: string, format: string) =>
    call<number>('ExportStream', token, {
      table: o?.name || '',
      schema: o?.schema || '',
      page,
      query,
      format,
    }),
  transferProgress: (token: string) => call<number>('TransferProgress', token),
  closeTransfer: (token: string) => call<void>('CloseTransfer', token),
  previewDesign: (id: string, d: import('./Design').DesignRequest) =>
    call<import('./Design').DesignReview>('PreviewDesign', id, d),
  applyDesign: (token: string, table: string, prod: string) =>
    call<void>('ApplyDesign', token, table, prod),
  pickCSV: () => call<{ name: string; base64: string }>('PickCSV'),
  parseDelimited: (text: string, sep: string, header: boolean) =>
    call<import('./bulk').RecordRow[]>('ParseDelimited', text, sep, header),
  openConsole: (id: string, tab: string, name: string, manual: boolean) =>
    call<Session>('OpenConsole', id, tab, name, manual),
  previewSQL: (token: string, text: string) => call<ConsoleReview>('PreviewSQL', token, text),
  readSQL: (token: string, text: string) => call<Batch>('ReadSQL', token, text),
  browse: (id: string, o: DBObject, page: Page) =>
    call<Batch & { sql: string; more: boolean; metadata: Column[] }>(
      'Browse',
      id,
      o.schema,
      o.name,
      page,
    ),
  pageEdit: (token: string, page: Page) => call<Snapshot>('PageEdit', token, page),
  openEdit: (id: string, tab: string, o: DBObject, confirmation: string, page: Page) =>
    call<EditView>('OpenPageEdit', id, tab, o.schema, o.name, confirmation, page),
  previewEdit: (token: string, changes: Change[], manual: boolean) =>
    call<Review>('PreviewEdit', token, changes, manual),
  dismissPreview: (token: string, id: string) => call<void>('DismissPreview', token, id),
  applyEdit: (token: string, preview: string, confirmation: string, allowDelete: boolean) =>
    call<Outcome>('ApplyEdit', token, preview, confirmation, allowDelete),
  finishEdit: (token: string, revision: string, commit: boolean, confirmation: string) =>
    call<Outcome>('FinishEdit', token, revision, commit, confirmation),
  closeEdit: (token: string) => call<void>('CloseEdit', token),
  profiles: () => call<Profile[]>('Profiles'),
  test: (p: Profile, pw: string) => call<string>('Test', p, pw),
  create: (p: Profile, pw: string) => call<Connection>('Create', p, pw),
  connect: (id: string, pw = '', saved = true) => call<Connection>('Connect', id, pw, saved),
  disconnect: (id: string) => call<void>('Disconnect', id),
  remove: (id: string) => call<void>('Remove', id),
  objects: (id: string) => call<DBObject[]>('Objects', id),
  columns: (id: string, obj: DBObject) => call<Column[]>('Columns', id, obj.schema, obj.name),
  pick: () => call<string>('PickSQLite'),
  statement: (id: string, text: string, cursor: number) => call<string>('Statement', id, text, cursor),
  start: (id: string, tab: string, sql: string, plan: boolean) =>
    call<string>('StartConsole', id, tab, sql, plan),
  startCached: (id: string, tab: string, sql: string, extended = false) =>
    call<string>(extended ? 'StartExtended' : 'StartCached', id, tab, sql),
  cacheProgress: (token: string) =>
    call<{ count: number; pages: number; bytes: number }>('CacheProgress', token),
  filterCache: (token: string, q: import('./Cache').Filter) =>
    call<import('./Cache').DiskPage>('FilterCache', token, q),
  cachePage: (token: string, index: number) =>
    call<import('./Cache').DiskPage>('CachePage', token, index),
  next: (token: string) => call<Batch>('Next', token),
  pull: (token: string, sequence: number, active: () => boolean) =>
    receiveQueryBatch(
      () => Call.ByName('tablepilot/internal/desktop.Service.PullConsole', token, sequence),
      active,
    ),
  cancel: (token: string) => call<void>('Cancel', token),
  save: (mode: string, text: string) => call<boolean>('SaveExport', mode, text),
}

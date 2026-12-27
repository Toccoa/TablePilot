import { Parser as mysql } from 'node-sql-parser/build/mysql.js'
import { Parser as pg } from 'node-sql-parser/build/postgresql.js'
import { Parser as sqlite } from 'node-sql-parser/build/sqlite.js'
import { projectRefs, type Identity, resolveSymbol, parseCompatible } from './symbols'
import type { Kind } from './data'
const parsers = { MySQL: new mysql(), PostgreSQL: new pg(), SQLite: new sqlite() }
self.onmessage = ({
  data: { doc, pos, kind, id, target },
}: MessageEvent<{ target?: Identity; doc: string; pos?: number; kind: Kind; id: number }>) => {
  const parse = (sql: string) => parseCompatible(sql, kind, (engine, src) => parsers[engine].astify(src))
  try {
    if (target) self.postMessage({ id, found: projectRefs(doc, kind, target, parse) })
    else if (pos == null) {
      parse(doc)
      self.postMessage({ id })
    } else self.postMessage({ id, symbol: resolveSymbol(doc, pos, kind, parse) })
  } catch (e: any) {
    const at = e.location?.start?.offset
    self.postMessage({
      id,
      at: at ?? 0,
      error:
        at == null
          ? String(e.message).slice(0, 100)
          : kind +
            ' 无法解析' +
            (at >= doc.length ? '语句末尾' : '「' + doc.slice(at, at + 12).split('\n')[0] + '」附近') +
            '，请检查语法或方言扩展',
    })
  }
}

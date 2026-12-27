import { test } from 'node:test'
import assert from 'node:assert/strict'
import { suggestions } from '../src/complete.ts'
test('completion resolves qualified joins, limits lookup and ignores quoted SQL', async () => {
  const objects = ['public', 'sales'].map((schema) => ({ schema, name: 'orders' }))
  let calls = 0
  const complete = (doc) =>
    suggestions(doc, doc.indexOf('|'), true, 'PostgreSQL', objects, async (o) => {
      calls++
      assert.equal(o.schema, 'sales')
      return [{ name: 'order name', type: 'text' }]
    })
  const r = await complete('SELECT x.| FROM sales.orders AS x JOIN public.orders y ON x.id=y.id')
  assert.equal(r.options[0].apply, '"order name"')
  await complete('SELECT x.or| FROM sales.orders x')
  assert.equal(calls, 1)
  assert.equal(await complete("SELECT 'x.|' FROM orders x"), null)
  assert.equal(await complete('SELECT 1 -- x.|'), null)
  assert.equal((await complete('SELECT * FROM sales.|')).options[0].label, 'orders')
})

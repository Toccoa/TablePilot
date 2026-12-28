import assert from 'node:assert/strict'
import fs from 'node:fs'

const binaries = process.argv.slice(2)
assert.ok(binaries.length > 0, 'Pass the production binaries to check')
const fixture = fs.readFileSync(new URL('../internal/desktop/sample.sql', import.meta.url), 'utf8')
const sampleRow = fixture.split(/\r?\n/).find((line) => line.includes('member1@example.com'))
assert.ok(sampleRow, 'Expected a known fixture row')

for (const path of binaries) {
  const binary = fs.readFileSync(path)
  assert.ok(!binary.includes(fixture), path + ': embedded fixture SQL')
  assert.ok(!binary.includes(sampleRow), path + ': embedded fixture row')
  assert.ok(!binary.includes('main.Probe.Stage'), path + ': smoke test binding')
  console.log('Verified production build has no demo fixture or smoke bindings:', path)
}

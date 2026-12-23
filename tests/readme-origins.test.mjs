import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

test('the README security note names every external origin the policy allows', () => {
  const note = read('README.md').split('\n').find(line => line.startsWith('- **Security**'))
  const policies = [read('index.html').match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1],
    read('_headers').match(/Content-Security-Policy: (.+)/)[1]]
  for (const policy of policies) {
    const origins = [...policy.matchAll(/https?:\/\/[^\s;]+/g)].map(([url]) => new URL(url).host)
    assert.ok(origins.length > 0)
    for (const host of origins) assert.ok(note.includes(`\`${host}\``), `README does not name ${host}`)
  }
})

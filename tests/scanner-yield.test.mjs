import test from 'node:test'
import assert from 'node:assert/strict'
import { importApp } from './import-app.mjs'

const { PasswordScanner } = await importApp('password-scanner.js')
globalThis.fetch = async () => ({ ok: true, text: async () => Array.from({ length: 60 }, (_, i) => `w${i}`).join('\n') })

// Each check blocks for 5 ms, about what an AES-256 file costs.
function slowCheck(result) {
  const end = performance.now() + 5
  while (performance.now() < end);
  return result()
}

for (const [name, result] of [
  ['checks that fail', () => ({ authenticated: false })],
  ['checks that throw', () => { throw new Error('bad candidate') }],
]) {
  test(`slow ${name} give control back between short runs`, async () => {
    const scanner = new PasswordScanner()
    let sinceYield = 0, longestRun = 0
    const timer = setInterval(() => { sinceYield = 0 }, 0)
    await scanner.scan({ securityHandler: { authenticateWithString() {
      longestRun = Math.max(longestRun, ++sinceYield)
      return slowCheck(result)
    } } })
    clearInterval(timer)
    assert.ok(longestRun <= 12, `${longestRun} checks ran without a break`)
  })
}

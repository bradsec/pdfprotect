import test from 'node:test'
import assert from 'node:assert/strict'
import { installDom, importRepo, stubFileReader, chooseFile, tick, deferred, waitFor } from './harness.mjs'

for (const [mode, prefix] of [['locked', ''], ['owner-locked', 'owner-']]) {
  test(`cancel while a word list downloads stops the pending scan (${mode})`, async () => {
    const element = globalThis.document?.getElementById ?? installDom()
    stubFileReader(() => Uint8Array.of(37, 80, 68, 70))
    const { PDFSession } = await importRepo('pdf-session.js')
    await importRepo('app.js')
    const list = deferred()
    globalThis.fetch = () => list.promise
    let attempts = 0
    const check = () => { attempts++; return { authenticated: false } }
    PDFSession.load = async () => ({ isEncrypted: true, isAuthenticated: mode === 'owner-locked',
      hasOwnerAccess: () => false, getSecurity: () => ({}),
      getSecurityHandler: () => ({ authenticateWithString: check, tryOwnerPassword: check }) })

    chooseFile(element, 'locked.pdf')
    await tick()
    assert.equal(element('card').dataset.state, mode)
    // A different list per mode: loaded lists are cached.
    element(`${prefix}scan-trigger-${mode === 'locked' ? '10k' : '100k'}`).listeners.click()
    element(`${prefix}scan-cancel-btn`).listeners.click()
    list.resolve({ ok: true, text: async () => 'one\ntwo' })
    await new Promise(r => setTimeout(r, 30))
    assert.equal(attempts, 0)
    assert.equal(element(`${prefix}scan-panel`).hidden, true)
    assert.equal(element(`${prefix}scan-not-found`).hidden, true)

    element(`${prefix}scan-trigger-${mode === 'locked' ? '10k' : '100k'}`).listeners.click()
    await waitFor(() => !element(`${prefix}scan-not-found`).hidden, 'second scan finished')
    assert.equal(attempts, 2, 'a new scan still runs after cancelling')
  })
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { installDom, importRepo, stubFileReader, chooseFile, waitFor } from './harness.mjs'
import { objectStreamPdf, decryptedText } from './fixtures.mjs'

const lib = await importRepo('vendor/libpdf-core.js')
const element = installDom()
let current
stubFileReader(() => current)
globalThis.fetch = async () => ({ ok: true, text: async () => 'alpha\nuserpw\nownerpw' })
const { PDFSession } = await importRepo('pdf-session.js')
await importRepo('app.js')

const state = () => element('card').dataset.state
async function open(name, options) {
  current = await objectStreamPdf(lib.PDF, options)
  chooseFile(element, name)
  await waitFor(() => state() !== 'idle', `${name} opened`)
}
const submit = (prefix, password) => {
  element(`${prefix}-password`).value = password
  element(`${prefix}-form`).listeners.submit({ preventDefault() {} })
}

for (const plainCatalog of [false, true]) {
  test(`encrypted object streams reach the locked state and unlock (plain catalog: ${plainCatalog})`, async () => {
    element('reset-btn').listeners.click()
    await open('objstm.pdf', { userPassword: 'userpw', ownerPassword: 'ownerpw', plainCatalog })
    assert.equal(state(), 'locked')
    assert.equal(element('locked-algo').textContent, 'AES-256')

    submit('unlock', 'wrong')
    await waitFor(() => !element('unlock-error').hidden, 'wrong password message')
    assert.match(element('unlock-error-text').textContent, /^Incorrect password/)

    submit('unlock', 'ownerpw')
    await waitFor(() => state() === 'ready', 'unlocked')
  })
}

test('the password scan works on a file with encrypted object streams', async () => {
  element('reset-btn').listeners.click()
  await open('scan.pdf', { userPassword: 'userpw', ownerPassword: 'ownerpw' })
  element('scan-trigger-10k').listeners.click()
  await waitFor(() => !element('scan-found-banner').hidden, 'password found')
  assert.equal(element('unlock-password').value, 'userpw')
})

test('a wrong owner password on a permissions-only object-stream file is called incorrect', async () => {
  element('reset-btn').listeners.click()
  await open('owner.pdf', { userPassword: '', ownerPassword: 'ownerpw' })
  assert.equal(state(), 'owner-locked')
  submit('owner-unlock', 'wrong')
  await waitFor(() => !element('owner-unlock-error').hidden, 'wrong password message')
  assert.match(element('owner-unlock-error-text').textContent, /^Incorrect owner password/)
  submit('owner-unlock', 'ownerpw')
  await waitFor(() => state() === 'ready', 'unlocked')
})

test('saved copies of an object-stream file keep their content', async () => {
  const bytes = await objectStreamPdf(lib.PDF, { userPassword: 'userpw', ownerPassword: 'ownerpw' })
  const session = await PDFSession.loadWithCredentials(bytes, 'ownerpw')
  await assert.rejects(session.removeProtection('wrong'), { message: 'Incorrect owner password' })
  await assert.rejects(session.removeProtection('userpw'), { message: 'Owner password required to remove protection' })
  const plain = await lib.PDF.load(await session.removeProtection())
  assert.equal(plain.isEncrypted, false)
  assert.match(decryptedText(plain, lib), /SECRETTEXT/)
  const next = await lib.PDF.load(await session.protect({ userPassword: 'next' }), { credentials: 'next' })
  assert.match(decryptedText(next, lib), /SECRETTEXT/)
})

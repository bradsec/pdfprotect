import test from 'node:test'
import assert from 'node:assert/strict'
import { importRepo } from './harness.mjs'

const { PDF } = await importRepo('vendor/libpdf-core.js')
const { PDFSession } = await importRepo('pdf-session.js')

// Built with the engine directly, as another tool would: PDFSession trims.
async function encrypted(password) {
  const src = PDF.create()
  src.addPage({ size: 'letter' })
  const pdf = await PDF.load(await src.save())
  pdf.setProtection({ userPassword: password, ownerPassword: password, algorithm: 'AES-256' })
  return pdf.save()
}

test('a password with significant surrounding spaces unlocks and removes protection', async () => {
  const session = await PDFSession.loadWithCredentials(await encrypted(' secret '), ' secret ')
  assert.equal(session.hasOwnerAccess(), true)
  for (const password of [' secret ', null]) {
    const plain = await PDF.load(await session.removeProtection(password))
    assert.equal(plain.isEncrypted, false)
  }
  assert.equal((await PDF.load(await session.protect({ userPassword: 'next' }))).isEncrypted, true)
})

test('stray pasted spaces still unlock a password without them', async () => {
  const session = await PDFSession.loadWithCredentials(await encrypted('secret'), ' secret\t')
  assert.equal(session.hasOwnerAccess(), true)
  assert.equal((await PDF.load(await session.removeProtection('secret '))).isEncrypted, false)
})

test('a wrong password is still rejected', async () => {
  await assert.rejects(PDFSession.loadWithCredentials(await encrypted(' secret '), 'secret'))
})

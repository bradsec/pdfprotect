import test from 'node:test'
import assert from 'node:assert/strict'
import { importRepo } from './harness.mjs'
import { plainPdf, legacyPdf } from './fixtures.mjs'

const { PDFSession } = await importRepo('pdf-session.js')
const PREFIX = Buffer.from('X-Mail-Gateway: scanned\r\n')
const REFUSED = /damaged and appears to contain encrypted data/
const prepend = bytes => new Uint8Array(Buffer.concat([PREFIX, bytes]))
const breakStartXref = bytes => new Uint8Array(Buffer.from(
  Buffer.from(bytes).toString('latin1').replace(/startxref\n\d+/, 'startxref\n0'), 'latin1'))

test('a damaged encrypted PDF is refused instead of treated as unprotected', async () => {
  const aes = await (await PDFSession.load(plainPdf())).protect({ userPassword: 'secret1' })
  const rc4 = legacyPdf(Buffer.from('abc'), Buffer.from('abc'))  // /Encrypt written inline
  for (const bytes of [aes, rc4]) {
    for (const damaged of [prepend(bytes), breakStartXref(bytes)]) {
      await assert.rejects(PDFSession.load(damaged), REFUSED)
    }
  }
})

test('an encrypted PDF cut off before its trailer is refused while its dictionary remains', async () => {
  const aes = Buffer.from(await (await PDFSession.load(plainPdf())).protect({ userPassword: 'secret1' }))
  const cut = aes.toString('latin1').lastIndexOf('trailer')
  assert.ok(cut > 0)
  await assert.rejects(PDFSession.load(new Uint8Array(aes.subarray(0, cut))), REFUSED)
})

test('a damaged plain PDF still loads, even when its text mentions encryption', async () => {
  const source = plainPdf({ info: '/Title (The /Encrypt key, /EncryptMetadata true and /Filter /Standard)' })
  assert.equal((await PDFSession.load(source)).wasRepaired, false)
  for (const damaged of [prepend(source), breakStartXref(source)]) {
    const session = await PDFSession.load(damaged)
    assert.equal(session.wasRepaired, true)
    assert.equal(session.isEncrypted, false)
    assert.ok((await session.protect({ userPassword: 'x' })).length > 0)
  }
})

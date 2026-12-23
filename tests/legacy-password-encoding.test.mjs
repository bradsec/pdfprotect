import test from 'node:test'
import assert from 'node:assert/strict'
import { importRepo } from './harness.mjs'
import { legacyPdf, decryptedText } from './fixtures.mjs'

const lib = await importRepo('vendor/libpdf-core.js')
const { PDFSession, passwordBytes } = await importRepo('pdf-session.js')
const { PasswordScanner } = await importRepo('password-scanner.js')
const USER = 'pässwort', OWNER = 'mañana€'
const pdfDoc = Buffer.from('ma\xF1ana\xA0', 'latin1')  // the euro sign is 0xA0 in PDFDocEncoding
const file = legacyPdf(Buffer.from(USER, 'latin1'), pdfDoc)

test('non-ASCII passwords open revision 3 files that use PDFDocEncoding', async () => {
  assert.equal((await PDFSession.loadWithCredentials(file, USER)).hasOwnerAccess(), false)
  assert.equal((await PDFSession.loadWithCredentials(file, ` ${OWNER} `)).hasOwnerAccess(), true)
  await assert.rejects(PDFSession.loadWithCredentials(file, 'pässwört'), { message: 'Incorrect password' })
})

test('non-ASCII passwords stored as UTF-8 still open revision 3 files', async () => {
  const utf8 = legacyPdf(Buffer.from(USER), Buffer.from(OWNER))
  assert.equal((await PDFSession.loadWithCredentials(utf8, OWNER)).hasOwnerAccess(), true)
})

test('protect and remove keep the content of a PDFDocEncoding file', async () => {
  const session = await PDFSession.loadWithCredentials(file, OWNER)
  for (const password of [OWNER, null]) {
    const plain = await lib.PDF.load(await session.removeProtection(password))
    assert.equal(plain.isEncrypted, false)
    assert.match(decryptedText(plain, lib), /SECRETTEXT/)
  }
  await assert.rejects(session.removeProtection(USER), { message: 'Owner password required to remove protection' })
  const next = await lib.PDF.load(await session.protect({ userPassword: 'next' }), { credentials: 'next' })
  assert.match(decryptedText(next, lib), /SECRETTEXT/)
})

test('the scanner finds PDFDocEncoding passwords in both modes', async () => {
  globalThis.fetch = async () => ({ ok: true, text: async () => `alpha\n${USER}\n${OWNER}` })
  const securityHandler = (await PDFSession.load(file)).getSecurityHandler()
  for (const [ownerOnly, expected] of [[false, USER], [true, OWNER]]) {
    const found = await new Promise((resolve, reject) => new PasswordScanner().scan({
      securityHandler, ownerOnly, onFound: resolve, onComplete: () => resolve(null), onError: reject }))
    assert.equal(found, expected)
  }
})

test('only revision 4 and below get a second byte form', () => {
  assert.equal(passwordBytes('é', 6).length, 1)
  assert.equal(passwordBytes('é', 4).length, 2)
  assert.equal(passwordBytes('plain', 4).length, 1)
  assert.equal(passwordBytes('日本', 4).length, 1)
})

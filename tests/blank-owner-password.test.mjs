import test from 'node:test'
import assert from 'node:assert/strict'
import { installDom, importRepo, stubFileReader, chooseFile, waitFor } from './harness.mjs'
import { plainPdf, decryptedText } from './fixtures.mjs'

test('a blank owner password opens with owner access on load', async () => {
  const element = installDom()
  const lib = await importRepo('vendor/libpdf-core.js')
  const { PDFSession } = await importRepo('pdf-session.js')
  const source = await lib.PDF.load(plainPdf())
  source.setProtection({ userPassword: '', ownerPassword: '', permissions: { print: false } })
  const bytes = await source.save()

  const session = await PDFSession.load(bytes)
  assert.equal(session.hasOwnerAccess(), true)
  assert.match(decryptedText(await lib.PDF.load(await session.removeProtection()), lib), /SECRETTEXT/)
  assert.equal((await lib.PDF.load(await session.protect({ userPassword: 'new' }))).isAuthenticated, false)

  stubFileReader(() => bytes)
  await importRepo('app.js')
  chooseFile(element, 'blank-owner.pdf')
  await waitFor(() => element('card').dataset.state !== 'idle', 'file opened')
  assert.equal(element('card').dataset.state, 'ready')
  assert.match(element('encryption-badge').innerHTML, /Owner Password/)
  assert.doesNotMatch(element('encryption-badge').innerHTML, /Open Password/)
  assert.equal(element('remove-btn').hidden, false)
})

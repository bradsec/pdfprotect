import assert from 'node:assert/strict'
import test from 'node:test'
import { importApp } from './import-app.mjs'
import { plainPdf, decryptedText } from './fixtures.mjs'

const lib = await importApp('vendor/libpdf-core.js')
const { PDF, PdfDict, PdfStream } = lib
const { PDFSession } = await importApp('pdf-session.js')
const SECRETS = /Secret title|Secret author|secret-/

async function source() {
  const pdf = PDF.create()
  pdf.addPage({ size: 'letter' })
  pdf.setMetadata({ title: 'Secret title', author: 'Secret author', subject: 'Secret subject', keywords: ['secret'], creator: 'Secret creator', producer: 'Secret producer', creationDate: new Date('2020-01-01'), modificationDate: new Date('2020-01-02') })
  pdf.getCatalog().set('Metadata', pdf.ctx.registry.register(new PdfStream(new PdfDict(), new TextEncoder().encode('<xmp>secret-xmp</xmp>'))))
  return pdf.save()
}

// Searches decrypted objects: encrypted bytes never contain the plain text.
function assertStripped(pdf) {
  assert.equal(pdf.ctx.info.trailer.has('Info'), false)
  assert.equal(pdf.getCatalog().has('Metadata'), false)
  assert.doesNotMatch(decryptedText(pdf, lib), SECRETS)
}

test('protected output removes Info and XMP and still opens with password', async () => {
  const session = await PDFSession.load(await source())
  const open = async removeMetadata => PDF.load(
    await session.protect({ userPassword: 'open-secret', removeMetadata }), { credentials: 'open-secret' })
  assert.match(decryptedText(await open(false), lib), /secret-xmp/, 'the search can see kept metadata')
  const pdf = await open(true)
  assert.equal(pdf.isAuthenticated, true)
  assertStripped(pdf)
})

test('unlocked output removes Info and XMP when enabled', async () => {
  const protectedBytes = await (await PDFSession.load(await source())).protect({ userPassword: 'open-secret', removeMetadata: false })
  const session = await PDFSession.loadWithCredentials(protectedBytes, 'open-secret')
  const pdf = await PDF.load(await session.removeProtection(null, true))
  assert.equal(pdf.isEncrypted, false)
  assertStripped(pdf)
})

const stream = (dict, data) => `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`

test('metadata on pages, images and nested objects is removed, content is not', async () => {
  const bytes = plainPdf({
    page: '/Metadata 7 0 R /PieceInfo << /Editor << /Private (secret-page-piece) >> >> /Annots [<< /Type /Annot /Subtype /Stamp /Rect [0 0 1 1] /AP << /N 9 0 R >> >>]',
    // Free-form names that match the metadata keys must survive.
    catalog: '/Names 10 0 R /StructTreeRoot << /RoleMap << /Metadata /P >> >>',
    extra: [
      stream('/Type /Metadata /Subtype /XML', 'secret-page-xmp'),
      stream('/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Metadata 7 0 R', 'I'),
      stream('/Type /XObject /Subtype /Form /BBox [0 0 1 1] /PieceInfo 11 0 R /Resources << /XObject << /Image 8 0 R /Metadata 12 0 R >> /Font << /PieceInfo 5 0 R >> >>', 'q Q'),
      '<< /Loop 10 0 R >>',
      '<< /Editor << /Private (secret-form-piece) >> >>',
      stream('/Subtype /Form /BBox [0 0 1 1]', '% kept form'),
    ],
  })
  const session = await PDFSession.load(bytes)
  const open = await PDF.load(await session.protect({ userPassword: 'pw', removeMetadata: true }), { credentials: 'pw' })
  const unlocked = await PDF.load(await (await PDFSession.loadWithCredentials(
    await session.protect({ userPassword: 'pw', removeMetadata: false }), 'pw')).removeProtection(null, true))
  for (const pdf of [open, unlocked]) {
    const text = decryptedText(pdf, lib)
    assert.doesNotMatch(text, /secret-/)
    for (const kept of [/SECRETTEXT/, /% kept form/, /\/RoleMap\n\/Metadata/, /\/Font\n\/PieceInfo/, /\/DeviceGray|\/BitsPerComponent/]) {
      assert.match(text, kept)
    }
  }
  assert.equal(open.isEncrypted, true)
})

test('with removal off, removing protection leaves metadata exactly as it was', async () => {
  const info = "/Title (T) /Keywords (red apple, green pear;  two  spaces) /CreationDate (D:20240102100000+10'00') /Custom (keepme)"
  const bytes = plainPdf({ info, catalog: '/Metadata 7 0 R /Lang (en-AU)',
    extra: [stream('/Type /Metadata /Subtype /XML', 'kept-xmp')] })
  const session = await PDFSession.loadWithCredentials(
    await (await PDFSession.load(bytes)).protect({ userPassword: 'pw', removeMetadata: false }), 'pw')
  for (const password of [null, 'pw']) {
    const pdf = await PDF.load(await session.removeProtection(password, false))
    const saved = pdf.ctx.registry.resolve(pdf.ctx.info.trailer.getRef('Info'))
    const value = key => saved.getString(key).asString()
    assert.equal(value('Title'), 'T')
    assert.equal(value('Keywords'), 'red apple, green pear;  two  spaces')
    assert.equal(value('CreationDate'), "D:20240102100000+10'00'")
    assert.equal(value('Custom'), 'keepme')
    assert.equal(pdf.getCatalog().getString('Lang').asString(), 'en-AU')
    assert.match(decryptedText(pdf, lib), /kept-xmp/)
  }
})

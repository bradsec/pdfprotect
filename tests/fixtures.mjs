// Hand-built PDFs that the bundled engine can read but not write.
import { createHash } from 'node:crypto'

const TEXT = 'BT /F1 24 Tf 72 700 Td (SECRETTEXT) Tj ET'
const latin1 = text => Buffer.from(text, 'latin1')
const hex = bytes => `<${Buffer.from(bytes).toString('hex')}>`

// One page of text. Extra objects are numbered from 7.
export function plainPdf({ info = '/Title (Hello)', catalog = '', page = '', extra = [] } = {}) {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> ${page} >>`,
    `<< /Length ${TEXT.length} >>\nstream\n${TEXT}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< ${info} >>`,
    ...extra,
  ]
  let body = '%PDF-1.7\n'
  const offsets = objects.map((object, i) => {
    const offset = body.length
    body += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const id = '<00112233445566778899aabbccddeeff>'
  const rows = offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  return new Uint8Array(latin1(`${body}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}` +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R /ID [${id} ${id}] >>\nstartxref\n${body.length}\n%%EOF\n`))
}

// AES-256 file with its page tree (and catalog, unless plainCatalog) in an
// encrypted object stream and a cross-reference stream instead of a table.
export async function objectStreamPdf(PDF, { userPassword, ownerPassword, plainCatalog = false }) {
  const source = await PDF.load(plainPdf())
  source.setProtection({ userPassword, ownerPassword })
  const handler = (await PDF.load(await source.save(), { credentials: ownerPassword })).ctx.info.securityHandler
  const e = handler.encryption
  const catalog = '<< /Type /Catalog /Pages 2 0 R >>'
  const packed = [
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ]
  if (!plainCatalog) packed.unshift([1, catalog])
  let index = '', content = ''
  for (const [number, object] of packed) { index += `${number} ${content.length} `; content += `${object} ` }

  const parts = [latin1('%PDF-2.0\n')]
  const rows = [[0, 0, 255]]
  const position = () => parts.reduce((sum, part) => sum + part.length, 0)
  const add = (number, dict, stream) => {
    rows[number] = [1, position(), 0]
    parts.push(latin1(`${number} 0 obj\n${dict}\n`))
    if (stream) parts.push(latin1('stream\n'), Buffer.from(stream), latin1('\nendstream\n'))
    parts.push(latin1('endobj\n'))
  }
  const encrypted = (text, number) => handler.encryptStream(new Uint8Array(latin1(text)), number, 0)
  if (plainCatalog) add(1, catalog)
  const contents = encrypted(TEXT, 4)
  add(4, `<< /Length ${contents.length} >>`, contents)
  const objStm = encrypted(index + content, 6)
  add(6, `<< /Type /ObjStm /N ${packed.length} /First ${index.length} /Length ${objStm.length} >>`, objStm)
  add(7, `<< /Filter /Standard /V 5 /R 6 /Length 256 /O ${hex(e.ownerHash)} /U ${hex(e.userHash)} ` +
    `/OE ${hex(e.ownerEncryptionKey)} /UE ${hex(e.userEncryptionKey)} /P ${e.permissionsRaw} /Perms ${hex(e.permsValue)} ` +
    '/CF << /StdCF << /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF >>')
  packed.forEach(([number], i) => { rows[number] = [2, 6, i] })
  const start = position()
  rows[8] = [1, start, 0]
  add(8, `<< /Type /XRef /Size 9 /W [1 3 1] /Root 1 0 R /Encrypt 7 0 R /ID [${hex(handler.fileId)} ${hex(handler.fileId)}] /Length ${rows.length * 5} >>`,
    rows.flatMap(([type, a, b]) => [type, a >> 16 & 255, a >> 8 & 255, a & 255, b]))
  parts.push(latin1(`startxref\n${start}\n%%EOF\n`))
  return new Uint8Array(Buffer.concat(parts))
}

const md5 = bytes => createHash('md5').update(bytes).digest()
const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex')
const pad = bytes => Buffer.concat([bytes, PAD]).subarray(0, 32)
function rc4(key, data) {
  const s = [...Array(256).keys()]
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]] }
  let a = 0, b = 0
  return Buffer.from(data.map(byte => {
    a = (a + 1) & 255; b = (b + s[a]) & 255; [s[a], s[b]] = [s[b], s[a]]
    return byte ^ s[(s[a] + s[b]) & 255]
  }))
}

// RC4-128 revision 3 file (ISO 32000-1 7.6.3), passwords given as raw bytes.
export function legacyPdf(userBytes, ownerBytes) {
  const id = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
  const repeat = (start, count, step) => { let v = start; for (let i = 0; i < count; i++) v = step(v, i); return v }
  const ownerKey = repeat(md5(pad(ownerBytes)), 50, md5)
  const O = repeat(pad(userBytes), 20, (v, i) => rc4(ownerKey.map(c => c ^ i), v))
  const key = repeat(md5(Buffer.concat([pad(userBytes), O, Buffer.from([0xFC, 255, 255, 255]), id])), 50, md5)
  const U = Buffer.concat([repeat(md5(Buffer.concat([PAD, id])), 20, (v, i) => rc4(key.map(c => c ^ i), v)), Buffer.alloc(16)])
  const streamKey = md5(Buffer.concat([key, Buffer.from([4, 0, 0, 0, 0])]))
  const text = Buffer.from(plainPdf({ info: '' })).toString('latin1')
    .replace(TEXT, () => rc4(streamKey, latin1(TEXT)).toString('latin1'))
    .replace('/ID [', () => `/Encrypt << /Filter /Standard /V 2 /R 3 /Length 128 /P -4 /O ${hex(O)} /U ${hex(U)} >> /ID [`)
  return new Uint8Array(latin1(text))
}

// Everything a reader with the password can see, unreferenced objects included.
export function decryptedText(pdf, { PdfRef, PdfDict, PdfStream, PdfString, PdfArray }) {
  const { registry } = pdf.ctx
  const out = []
  const visit = value => {
    if (value instanceof PdfString) out.push(value.asString())
    if (value instanceof PdfStream) out.push(Buffer.from(value.getDecodedData()).toString('latin1'))
    if (value instanceof PdfDict) for (const [key, item] of value) { out.push(`/${key.value}`); visit(item) }
    if (value instanceof PdfArray) for (const item of value) visit(item)
  }
  for (let n = 1; n < registry.nextObjectNumber; n++) visit(registry.resolve(PdfRef.of(n, 0)))
  return out.join('\n')
}

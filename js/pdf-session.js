import { PDF, PdfArray, PdfDict, PdfRef, PdfStream, PdfString } from './vendor/libpdf-core.js?v=1.5.1'

const textEncoder = new TextEncoder()

// A minimal PDF with a dummy RC4 dictionary. Loading it is the only way to
// reach libpdf's security handler class, which the bundle does not export.
const HANDLER_SEED = `%PDF-1.4
1 0 obj
<</Type/Catalog>>
endobj
xref
0 2
0000000000 65535 f\x20
0000000009 00000 n\x20
trailer
<</Size 2/Root 1 0 R/ID[<00><00>]/Encrypt<</Filter/Standard/V 1/R 2/P -4/O<${'00'.repeat(32)}>/U<${'00'.repeat(32)}>>>>>
startxref
42
%%EOF`

let handlerAccess = null

// libpdf encodes passwords as UTF-8 only and discards the security handler when
// a load fails. Credentials that carry an authenticate(handler) callback get the
// handler before any encrypted object is read, which covers both cases.
function enableHandlerAccess() {
  return handlerAccess ??= PDF.load(textEncoder.encode(HANDLER_SEED)).then(seed => {
    const proto = Object.getPrototypeOf(seed.ctx.info.securityHandler)
    const original = proto.authenticateWithCredential
    proto.authenticateWithCredential = function (credential) {
      return credential.authenticate
        ? credential.authenticate(this)
        : original.call(this, credential)
    }
  })
}

// Byte forms of a password to try: UTF-8, plus PDFDocEncoding for revision 4 and
// below, which uses that encoding. Text it cannot hold comes back as UTF-16.
export function passwordBytes(password, revision) {
  const forms = [textEncoder.encode(password)]
  if (revision <= 4 && forms[0].length !== password.length) {
    const { bytes } = PdfString.fromString(password)
    if (bytes[0] !== 0xFE || bytes[1] !== 0xFF) forms.push(bytes)
  }
  return forms
}

// Owner first: when one password is valid for both roles, or both are blank, the
// user keeps full control of the file.
function authenticate(handler, password) {
  const forms = passwordBytes(password, handler.revision)
  return forms.some(bytes => handler.tryOwnerPassword(bytes).isOwner) ||
    forms.some(bytes => handler.tryUserPassword(bytes).authenticated)
}

// Looks for a trailer reference to encryption, or for a standard encryption
// dictionary when the trailer is lost. It searches the whole file, attachments
// included: refusing a damaged plain file is safer than missing an encrypted one.
function hasEncryptionTraces(bytes) {
  const text = new TextDecoder('latin1').decode(bytes)
  if (/\/Encrypt[\s\0]*(?:\d+[\s\0]+\d+[\s\0]+R|<<)/.test(text)) return true
  for (const { index } of text.matchAll(/\/Filter[\s\0]*\/Standard(?![\w#.-])/g)) {
    const nearby = text.slice(Math.max(0, index - 4096), index + 4096)
    if (/\/O[\s\0]*[(<]/.test(nearby) && /\/U[\s\0]*[(<]/.test(nearby)) return true
  }
  return false
}

// Every load goes through here. onHandler receives the security handler of an
// encrypted file even if the load then fails.
async function loadWithPassword(bytes, password, onHandler) {
  await enableHandlerAccess()
  const pdf = await PDF.load(bytes, {
    credentials: {
      type: 'password',
      authenticate(handler) {
        onHandler?.(handler)
        // Stop here: without the key, encrypted object streams look like damage.
        if (!authenticate(handler, password)) throw new Error('Incorrect password')
      },
    },
  })
  // Recovery rebuilds the trailer without /Encrypt, so the still encrypted
  // content would pass as a plain file and be saved unreadable.
  if (pdf.recoveredViaBruteForce && hasEncryptionTraces(bytes)) {
    throw new Error('This PDF is damaged and appears to contain encrypted data, so it cannot be opened safely. Repair it in another PDF tool first.')
  }
  return pdf
}

async function loadWithOwnerCredentials(bytes, password) {
  let handler = null
  try {
    const pdf = await loadWithPassword(bytes, password, h => { handler = h })
    if (pdf.hasOwnerAccess()) return pdf
  } catch (err) {
    if (!handler || handler.isAuthenticated) throw err
    throw new Error('Incorrect owner password', { cause: err })
  }
  throw new Error('Owner password required to remove protection')
}

// Object keys can also be free-form names (a font or image called "Metadata"),
// so the value must look like metadata before the entry is dropped.
function isMetadataEntry(key, value) {
  if (key === 'Metadata') {
    if (!(value instanceof PdfStream) || value.has('PatternType') || value.has('ShadingType')) return false
    const kind = (value.getName('Type') ?? value.getName('Subtype'))?.value
    return kind === undefined || kind === 'Metadata' || kind === 'XML'
  }
  return key === 'PieceInfo' && value instanceof PdfDict &&
    !(value instanceof PdfStream) && !value.has('Type')
}

function stripMetadata(pdf) {
  pdf.ctx.info.trailer.delete('Info')
  const catalog = pdf.getCatalog()
  catalog.delete('Metadata')

  const resolve = value => value instanceof PdfRef ? pdf.ctx.registry.resolve(value) : value
  const seen = new Set()
  const pending = [catalog]
  while (pending.length > 0) {
    const obj = resolve(pending.pop())
    if (seen.has(obj)) continue
    if (obj instanceof PdfDict) {  // streams included
      seen.add(obj)
      for (const [key, value] of [...obj]) {
        if (isMetadataEntry(key.value, resolve(value))) obj.delete(key)
        else pending.push(value)
      }
    } else if (obj instanceof PdfArray) {
      seen.add(obj)
      for (const item of obj) pending.push(item)
    }
  }
}

// Spaces can be part of a password set in another tool, so the exact text is
// tried first; the trimmed text covers stray spaces from copy and paste.
async function loadWithSpacingFallback(load, bytes, password) {
  try {
    return { pdf: await load(bytes, password), credentials: password }
  } catch (err) {
    const trimmed = password.trim()
    if (!trimmed || trimmed === password) throw err
    return { pdf: await load(bytes, trimmed), credentials: trimmed }
  }
}

export class PDFSession {
  #bytes       // Uint8Array — original file bytes, never exposed or mutated
  #pdf         // authenticated PDF instance
  #credentials // password that opened the file (blank if none was needed)

  constructor(bytes, pdf, credentials = '') {
    this.#bytes = bytes
    this.#pdf = pdf
    this.#credentials = credentials
  }

  static async load(bytes) {
    let handler = null
    try {
      return new PDFSession(bytes, await loadWithPassword(bytes, '', h => { handler = h }))
    } catch (err) {
      if (!handler || handler.isAuthenticated) throw err
      // Needs a password: a stand-in that only answers the security getters.
      const info = { isEncrypted: true, isAuthenticated: false, securityHandler: handler }
      return new PDFSession(bytes, Object.create(PDF.prototype, { ctx: { value: { info } } }))
    }
  }

  static async loadWithCredentials(bytes, password) {
    if (!password) throw new Error('Password is required')
    const { pdf, credentials } =
      await loadWithSpacingFallback(loadWithPassword, bytes, password)
    if (!pdf.isAuthenticated) throw new Error('Incorrect password')
    return new PDFSession(bytes, pdf, credentials)
  }

  // True when the file was damaged and libpdf had to rebuild its structure.
  get wasRepaired() { return this.#pdf.recoveredViaBruteForce === true }
  get isEncrypted() { return this.#pdf.isEncrypted }
  get isAuthenticated() { return this.#pdf.isAuthenticated }
  hasOwnerAccess() { return this.#pdf.hasOwnerAccess() }
  getSecurity() { return this.#pdf.getSecurity() }
  getSecurityHandler() { return this.#pdf?.ctx?.info?.securityHandler ?? null }

  // Always reloads from original bytes so setProtection is called on a
  // fresh, unmodified instance — eliminates the double-protect mutation bug.
  async protect(options) {
    const userPassword = options?.userPassword?.trim?.() ?? ''
    const ownerPassword = options?.ownerPassword?.trim?.() ?? ''
    const effectiveOwnerPassword = ownerPassword || userPassword
    if (!userPassword && !ownerPassword) {
      throw new Error('A user or owner password is required for protection')
    }
    const pdf = await loadWithPassword(this.#bytes, this.#credentials)
    pdf.setProtection({
      ...options,
      userPassword: userPassword || undefined,
      ownerPassword: effectiveOwnerPassword || undefined,
    })
    if (options.removeMetadata) stripMetadata(pdf)
    return pdf.save()
  }

  async removeProtection(ownerPassword = null, removeMetadata = false) {
    if (!this.isEncrypted) throw new Error('Document is not protected')
    if (ownerPassword?.trim()) {
      const { pdf } =
        await loadWithSpacingFallback(loadWithOwnerCredentials, this.#bytes, ownerPassword)
      pdf.removeProtection()
      if (removeMetadata) stripMetadata(pdf)
      return pdf.save()
    }

    // No owner password supplied — only allowed if the session was opened
    // with owner-level credentials. Rejects user-only auth (bug fix #1).
    if (!this.hasOwnerAccess()) {
      throw new Error('Owner password required to remove protection')
    }

    const pdf = await loadWithPassword(this.#bytes, this.#credentials)
    pdf.removeProtection()
    if (removeMetadata) stripMetadata(pdf)
    return pdf.save()
  }
}

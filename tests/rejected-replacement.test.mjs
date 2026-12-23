import test from 'node:test'
import assert from 'node:assert/strict'
import { installDom, importRepo, stubFileReader, chooseFile, tick, deferred } from './harness.mjs'

const element = installDom()
const PDF_BYTES = Uint8Array.of(37, 80, 68, 70)
let revoked = 0
URL.createObjectURL = () => 'blob:first'
URL.revokeObjectURL = () => { revoked++ }
const { PDFSession } = await importRepo('pdf-session.js')
await importRepo('app.js')

const settle = async () => { for (let i = 0; i < 4; i++) await tick() }
const session = extra => ({ isEncrypted: false, isAuthenticated: true, hasOwnerAccess: () => true,
  getSecurityHandler: () => null, protect: async () => new Uint8Array(3), ...extra })
async function loadFirst() {
  element('toasts').children.length = 0  // the DOM stub never removes toasts itself
  stubFileReader(() => PDF_BYTES)
  PDFSession.load = async () => session()
  chooseFile(element, 'first.pdf')
  await settle()
  element('user-password').value = element('user-password-confirm').value = 'pw'
  element('protection-form').listeners.submit({ preventDefault() {} })
  await settle()
  element('user-password').value = 'typed'
  revoked = 0
}
function assertFirstKept() {
  assert.equal(element('card').dataset.state, 'ready')
  assert.equal(element('ready-filename').textContent, 'first.pdf')
  assert.equal(element('user-password').value, 'typed')
  assert.equal(element('success-banner').hidden, false)
  assert.equal(revoked, 0, 'the earlier download link still works')
  assert.equal(element('file-input').value, '', 'the same file can be chosen again')
}

const rejections = {
  'has no PDF signature': () => stubFileReader(() => Uint8Array.of(1, 2, 3, 4)),
  'cannot be read': () => { globalThis.FileReader = class { readAsArrayBuffer() { this.onerror() } } },
  'cannot be parsed': () => { PDFSession.load = async () => { throw new Error('damaged') } },
  'uses unsupported encryption': () => { PDFSession.load = async () => session({ isEncrypted: true }) },
}
for (const [reason, arrange] of Object.entries(rejections)) {
  test(`a replacement that ${reason} leaves the current session alone`, async () => {
    await loadFirst()
    arrange()
    chooseFile(element, 'second.pdf')
    await settle()
    assertFirstKept()
  })
}

test('an accepted replacement clears the previous session', async () => {
  await loadFirst()
  chooseFile(element, 'second.pdf')
  await settle()
  assert.equal(element('ready-filename').textContent, 'second.pdf')
  assert.equal(element('user-password').value, '')
  assert.equal(revoked, 1)
})

test('an error after a file is accepted is reported', async () => {
  await loadFirst()
  PDFSession.load = async () => session({ isEncrypted: true, isAuthenticated: false,
    getSecurityHandler: () => ({}), getSecurity: () => { throw new Error('bad dictionary') } })
  chooseFile(element, 'second.pdf')
  await settle()
  assert.match(element('toasts').children.at(-1).children[1].textContent, /Failed to load PDF: bad dictionary/)
  assert.equal(element('card').dataset.state, 'idle')
})

test('a repaired file opens with a warning, an intact one without', async () => {
  await loadFirst()
  assert.ok(!element('toasts').children.some(toast => /damaged/.test(toast.children[1].textContent)))
  PDFSession.load = async () => session({ wasRepaired: true })
  chooseFile(element, 'second.pdf')
  await settle()
  assert.equal(element('card').dataset.state, 'ready')
  assert.match(element('toasts').children.at(-1).children[1].textContent, /damaged and was repaired/)
})

test('a slow read or a late failure of a superseded file is ignored', async () => {
  await loadFirst()
  const readers = []
  globalThis.FileReader = class { constructor() { readers.push(this) } readAsArrayBuffer() {} }
  const finish = reader => { reader.result = PDF_BYTES.buffer; reader.onload({ target: reader }) }
  const loads = []
  PDFSession.load = () => { const load = deferred(); loads.push(load); return load.promise }
  chooseFile(element, 'slow.pdf')
  chooseFile(element, 'unreadable.pdf')
  chooseFile(element, 'newer.pdf')
  finish(readers[0])
  await settle()
  assert.equal(loads.length, 0, 'the superseded read is not parsed')
  const shown = element('toasts').children.length
  readers[1].onerror()
  await settle()
  assert.equal(element('toasts').children.length, shown, 'the superseded read error is not reported')
  finish(readers[2])
  await settle()
  chooseFile(element, 'newest.pdf')
  const before = element('toasts').children.length
  loads[0].reject(new Error('late'))
  await settle()
  assert.equal(element('toasts').children.length, before, 'the superseded failure is not reported')
  assertFirstKept()
})

test('a slow replacement is dropped after a newer choice or a reset', async () => {
  await loadFirst()
  const slow = deferred()
  PDFSession.load = () => slow.promise
  chooseFile(element, 'slow.pdf')
  await tick()
  PDFSession.load = async () => session()
  chooseFile(element, 'newer.pdf')
  await settle()
  slow.resolve(session())
  await settle()
  assert.equal(element('ready-filename').textContent, 'newer.pdf')

  const late = deferred()
  PDFSession.load = () => late.promise
  chooseFile(element, 'late.pdf')
  await tick()
  element('reset-btn').listeners.click()
  late.resolve(session())
  await settle()
  assert.equal(element('card').dataset.state, 'idle')
})

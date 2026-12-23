import test from 'node:test'
import assert from 'node:assert/strict'
import { installDom, importRepo, stubFileReader, chooseFile, tick, deferred } from './harness.mjs'

const element = installDom()
stubFileReader(() => Uint8Array.of(37, 80, 68, 70))
URL.createObjectURL = () => 'blob:test'
URL.revokeObjectURL = () => {}
const { PDFSession } = await importRepo('pdf-session.js')
await importRepo('app.js')

const TEXT_FIELDS = ['user-password', 'user-password-confirm', 'owner-password', 'owner-password-confirm', 'remove-owner-password']
const TOGGLES = ['perm-print', 'perm-copy', 'perm-modify', 'perm-annotate', 'perm-fill', 'perm-assemble', 'remove-metadata']
const locked = () => [...TEXT_FIELDS.map(id => Boolean(element(id).readOnly)), ...TOGGLES.map(id => element(id).disabled)]
const allLocked = value => assert.ok(locked().every(field => field === value), `fields locked: ${locked()}`)
const settle = async () => { for (let i = 0; i < 4; i++) await tick() }
const submit = form => element(form).listeners.submit({ preventDefault() {} })
function apply() {
  element('user-password').value = element('user-password-confirm').value = 'pw'
  submit('protection-form')
}
async function load(session) {
  PDFSession.load = async () => ({ isEncrypted: true, isAuthenticated: true, hasOwnerAccess: () => true,
    getSecurityHandler: () => ({}), ...session })
  delete globalThis.window.showSaveFilePicker
  element('toasts').children.length = 0  // the DOM stub never removes toasts itself
  chooseFile(element, 'file.pdf')
  await settle()
  assert.equal(element('card').dataset.state, 'ready')
}
const bytes = async () => new Uint8Array(3)
const cancelPicker = async () => { throw Object.assign(new Error('cancelled'), { name: 'AbortError' }) }

test('Apply and Remove cannot overlap, and the submitted fields are locked', async () => {
  const calls = []
  let pending = deferred()
  const record = name => () => { calls.push(name); return pending.promise }
  await load({ protect: record('protect'), removeProtection: record('remove') })

  apply()
  submit('remove-form')
  assert.deepEqual(calls, ['protect'])
  allLocked(true)
  assert.equal(element('operation-status').textContent, 'Protecting PDF…')
  pending.resolve(new Uint8Array(3))
  await settle()
  allLocked(false)

  pending = deferred()
  submit('remove-form')
  apply()
  assert.deepEqual(calls, ['protect', 'remove'])
  allLocked(true)
  pending.reject(new Error('Incorrect owner password'))
  await settle()
  allLocked(false)
  assert.equal(element('protect-btn').disabled, false)
  assert.equal(element('confirm-remove-btn').disabled, false)
})

test('starting over during a save releases the lock', async () => {
  await load({ protect: () => new Promise(() => {}) })
  apply()
  allLocked(true)
  element('reset-btn').listeners.click()
  allLocked(false)
})

for (const [name, save] of [['Apply', apply], ['Remove', () => submit('remove-form')]]) {
  test(`a stale ${name} for file A does not release the lock of file B`, async () => {
    const a = deferred(), b = deferred()
    await load({ protect: () => a.promise, removeProtection: () => a.promise })
    save()
    await load({ protect: () => b.promise, removeProtection: () => b.promise })
    allLocked(false)
    save()
    const status = element('operation-status').textContent
    a.resolve(new Uint8Array(3))
    await settle()
    allLocked(true)
    assert.equal(element('protect-btn').disabled, true)
    assert.equal(element('confirm-remove-btn').disabled, true)
    assert.equal(element('operation-status').textContent, status)
    assert.equal(element('success-banner').hidden, true)
    b.resolve(new Uint8Array(3))
    await settle()
    allLocked(false)
    assert.equal(element('success-banner').hidden, false)
  })
}

test('a failed Remove does not leave an earlier success banner beside the error', async () => {
  await load({ protect: bytes, removeProtection: async () => { throw new Error('Incorrect owner password') } })
  apply()
  await settle()
  assert.equal(element('success-banner').hidden, false)
  submit('remove-form')
  await settle()
  assert.equal(element('remove-error').hidden, false)
  assert.equal(element('success-banner').hidden, true)
})

test('cancelling a second save keeps the banner of the first', async () => {
  await load({ protect: bytes, removeProtection: bytes })
  globalThis.window.showSaveFilePicker = cancelPicker
  apply()
  await settle()
  assert.equal(element('success-banner').hidden, true, 'nothing was saved yet')

  delete globalThis.window.showSaveFilePicker
  apply()
  await settle()
  globalThis.window.showSaveFilePicker = cancelPicker
  for (const save of [apply, () => submit('remove-form')]) {
    save()
    assert.equal(element('success-banner').hidden, true)
    await settle()
    assert.equal(element('success-banner').hidden, false)
  }
})

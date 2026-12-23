import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseFile, importRepo, installDom, stubFileReader } from './harness.mjs'

const element = installDom()
const { PDF } = await importRepo('vendor/libpdf-core.js')
const src = PDF.create()
src.addPage({ size: 'letter' })
const source = await src.save()
stubFileReader(() => source)
URL.createObjectURL = () => 'blob:test'
URL.revokeObjectURL = () => {}
await importRepo('app.js')

const permissions = ['print', 'copy', 'modify', 'annotate', 'fill', 'assemble'].map(name => element(`perm-${name}`))
const submit = () => element('protection-form').listeners.submit({ preventDefault() {} })
const waitFor = async check => {
  for (let i = 0; i < 400 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(check(), 'timed out')
}
async function load() {
  chooseFile(element, 'file.pdf')
  await waitFor(() => element('card').dataset.state === 'ready')
}
function setPasswords(user, owner = '') {
  for (const [id, value] of [['user-password', user], ['user-password-confirm', user],
    ['owner-password', owner], ['owner-password-confirm', owner]]) element(id).value = value
  element('user-password').listeners.input()
}

test('permissions chosen for one file reset for the next', async () => {
  await load()
  permissions[0].checked = false
  await load()
  assert.ok(permissions.every(toggle => toggle.checked))
})

test('submitting without a password explains what is missing', async () => {
  await load()
  setPasswords('')
  submit()
  assert.equal(element('password-required-error').hidden, false)
  setPasswords('secret')
  assert.equal(element('password-required-error').hidden, true)
})

test('warns when restrictions do not bind the user password holder', async () => {
  await load()
  const note = element('permissions-owner-note')
  setPasswords('open-secret')
  assert.equal(note.hidden, true)
  permissions[1].checked = false
  permissions[1].listeners.change()
  assert.equal(note.hidden, false)
  setPasswords('open-secret', 'owner-secret')
  assert.equal(note.hidden, true)
})

test('disabling print also disables high-quality print in the saved PDF', async () => {
  await load()
  let saved
  globalThis.window.showSaveFilePicker = async () => ({ name: 'out.pdf', createWritable: async () => ({
    write: async blob => { saved = new Uint8Array(await blob.arrayBuffer()) }, close: async () => {} }) })
  setPasswords('', 'owner-secret')
  permissions[0].checked = false
  submit()
  await waitFor(() => element('success-banner').hidden === false && saved)
  const flags = (await PDF.load(saved)).getPermissions()
  assert.equal(flags.print, false)
  assert.equal(flags.printHighQuality, false)
  assert.equal(flags.copy, true)
})

test('a failed write to the chosen location does not download a copy elsewhere', async () => {
  await load()
  let downloads = 0
  URL.createObjectURL = () => { downloads++; return 'blob:test' }
  globalThis.window.showSaveFilePicker = async () => ({ name: 'out.pdf',
    createWritable: async () => { throw new Error('disk full') } })
  setPasswords('open-secret')
  submit()
  await waitFor(() => !element('protect-btn').disabled)
  assert.equal(downloads, 0)
  assert.equal(element('success-banner').hidden, true)
})

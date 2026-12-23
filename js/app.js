import { PDFSession } from './pdf-session.js?v=1.6.0'
import { PasswordScanner } from './password-scanner.js?v=1.6.0'
import { loadCommonPasswords, isCommonPassword } from './common-password-checker.js?v=1.6.0'
import { passwordStrength } from './password-strength.js?v=1.6.0'
import { showToast } from './toast.js?v=1.6.0'

const MAX_FILE_BYTES = 50 * 1024 * 1024  // 50 MB

// ── Protection type constants ────────────────────────────────
const PROT = Object.freeze({ USER: 'user', OWNER: 'owner', BOTH: 'user+owner' })

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function isMobile() {
  const mobileUA = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
  const touch = 'ontouchstart' in window || navigator.maxTouchPoints > 0
  const small = window.innerWidth <= 768 || window.innerHeight <= 768
  return mobileUA.test(navigator.userAgent) || (touch && small) || isIOS
}

function validateFile(mimeType, size, fileName = '') {
  // Some platforms report no MIME type (or a generic one) for PDFs; accept
  // those when the name says .pdf and let the magic-byte check verify content.
  const ambiguousMime = mimeType === '' || mimeType === 'application/octet-stream'
  const looksLikePdf = mimeType === 'application/pdf' ||
    (ambiguousMime && fileName.toLowerCase().endsWith('.pdf'))
  if (!looksLikePdf) return 'Please select a PDF file.'
  if (size > MAX_FILE_BYTES) {
    return `File too large (${(size / 1024 / 1024).toFixed(1)} MB). Maximum is 50 MB.`
  }
  return null
}

function validatePdfMagic(bytes) {
  // Readers accept a header anywhere in the first 1024 bytes, and some
  // generators and mail gateways do prepend data.
  const limit = Math.min(bytes.length - 3, 1024)
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 &&
        bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46) return true
  }
  return false
}

let fileLoadSerial = 0      // changes when the loaded file changes
let fileRequestSerial = 0   // changes when a file is chosen; it may still be rejected
let scanSerial = 0          // changes when a scan is requested or cancelled

// ── State ────────────────────────────────────────────────────
const state = {
  current: 'idle',
  session: null,           // PDFSession — set when 'ready'
  pdfBytes: null,          // raw bytes — kept during 'locked'/'owner-locked' for unlock retry
  fileName: '',
  wasEncrypted: false,
  protectionType: null,    // 'user' | 'owner' | 'user+owner' — set on load, used in ready badge
  userAuthenticated: false,// true when user pw was accepted but owner pw is still needed
  securityInfo: null,
  securityHandler: null,   // libpdf StandardSecurityHandler — used for password scanning
  blobUrl: null,           // fallback download URL — revoked on reset
}

// ── DOM refs ─────────────────────────────────────────────────
const card              = document.getElementById('card')
const dropZone          = document.getElementById('drop-zone')
const browseBtn         = document.getElementById('browse-btn')
const fileInput         = document.getElementById('file-input')
const customListInput   = document.getElementById('custom-list-input')
const customListStatus  = [document.getElementById('custom-list-locked-status'), document.getElementById('custom-list-owner-status')]
const lockedFilename    = document.getElementById('locked-filename')
const lockedAlgo        = document.getElementById('locked-algo')
const unlockForm        = document.getElementById('unlock-form')
const unlockPassword    = document.getElementById('unlock-password')
const unlockBtn         = document.getElementById('unlock-btn')
const unlockButtonHTML  = unlockBtn.innerHTML
const unlockError       = document.getElementById('unlock-error')
const unlockErrorText   = document.getElementById('unlock-error-text')
const changeFileLocked  = document.getElementById('change-file-locked-btn')
const ownerLockedFilename  = document.getElementById('owner-locked-filename')
const ownerLockedAlgo      = document.getElementById('owner-locked-algo')
const ownerLockedNote      = document.getElementById('owner-locked-note')
const ownerLockedPills     = document.getElementById('owner-locked-pills')
const ownerUnlockForm      = document.getElementById('owner-unlock-form')
const ownerUnlockPassword  = document.getElementById('owner-unlock-password')
const ownerUnlockBtn       = document.getElementById('owner-unlock-btn')
const ownerUnlockButtonHTML = ownerUnlockBtn.innerHTML
const ownerUnlockError     = document.getElementById('owner-unlock-error')
const changeFileOwnerLocked = document.getElementById('change-file-owner-locked-btn')
const readyFilename     = document.getElementById('ready-filename')
const encryptionBadge   = document.getElementById('encryption-badge')
const userPassword      = document.getElementById('user-password')
const userPasswordConfirm = document.getElementById('user-password-confirm')
const matchIndicator    = document.getElementById('match-indicator')
const ownerPassword     = document.getElementById('owner-password')
const ownerPasswordConfirm = document.getElementById('owner-password-confirm')
const ownerConfirmField = document.getElementById('owner-confirm-field')
const ownerMatchIndicator = document.getElementById('owner-match-indicator')
const userPwWarning     = document.getElementById('user-pw-warning')
const ownerPwWarning    = document.getElementById('owner-pw-warning')
const passwordRequired  = document.getElementById('password-required-error')
const ENCRYPTION_ALGO   = 'AES-256'
const strengthBar       = document.getElementById('strength-bar')
const strengthSegments  = document.querySelectorAll('#strength-segments .segment')
const strengthHint      = document.getElementById('strength-hint')
const ownerStrengthBar  = document.getElementById('owner-strength-bar')
const ownerStrengthSegs = document.querySelectorAll('#owner-strength-segments .segment')
const ownerStrengthHint = document.getElementById('owner-strength-hint')
const permPrint         = document.getElementById('perm-print')
const permCopy          = document.getElementById('perm-copy')
const permModify        = document.getElementById('perm-modify')
const permAnnotate      = document.getElementById('perm-annotate')
const permFill          = document.getElementById('perm-fill')
const permAssemble      = document.getElementById('perm-assemble')
const permissionToggles = [permPrint, permCopy, permModify, permAnnotate, permFill, permAssemble]
const permissionsOwnerNote = document.getElementById('permissions-owner-note')
const removeMetadata    = document.getElementById('remove-metadata')
const protectionForm    = document.getElementById('protection-form')
const protectBtn        = document.getElementById('protect-btn')
const protectButtonHTML = protectBtn.innerHTML
const removeBtn         = document.getElementById('remove-btn')
const ownerPwRow        = document.getElementById('owner-pw-row')
const removeForm        = document.getElementById('remove-form')
const removeOwnerPw     = document.getElementById('remove-owner-password')
const confirmRemoveBtn  = document.getElementById('confirm-remove-btn')
const operationStatus   = document.getElementById('operation-status')
const removeError       = document.getElementById('remove-error')
// ── Scan UI refs ──────────────────────────────────────────────
const scanPanel         = document.getElementById('scan-panel')
const scanLabel         = document.getElementById('scan-label')
const scanFill          = document.getElementById('scan-fill')
const scanCounter       = document.getElementById('scan-counter')
const scanCancelBtn     = document.getElementById('scan-cancel-btn')
const scanFoundBanner   = document.getElementById('scan-found-banner')
const scanFoundPw       = document.getElementById('scan-found-pw')
const scanNotFound      = document.getElementById('scan-not-found')
const scanBtn10k        = document.getElementById('scan-btn-10k')
const scanBtn100k       = document.getElementById('scan-btn-100k')

const ownerScanPanel       = document.getElementById('owner-scan-panel')
const ownerScanLabel       = document.getElementById('owner-scan-label')
const ownerScanFill        = document.getElementById('owner-scan-fill')
const ownerScanCounter     = document.getElementById('owner-scan-counter')
const ownerScanCancelBtn   = document.getElementById('owner-scan-cancel-btn')
const ownerScanFoundBanner = document.getElementById('owner-scan-found-banner')
const ownerScanFoundPw     = document.getElementById('owner-scan-found-pw')
const ownerScanNotFound    = document.getElementById('owner-scan-not-found')
const ownerScanBtn10k      = document.getElementById('owner-scan-btn-10k')
const ownerScanBtn100k     = document.getElementById('owner-scan-btn-100k')

const forgotPasswordBtn           = document.getElementById('forgot-password-btn')
const scanChoices                 = document.getElementById('scan-choices')
const scanTrigger10k              = document.getElementById('scan-trigger-10k')
const scanTrigger100k             = document.getElementById('scan-trigger-100k')
const ownerForgotPasswordBtn      = document.getElementById('owner-forgot-password-btn')
const ownerScanChoices            = document.getElementById('owner-scan-choices')
const ownerScanTrigger10k         = document.getElementById('owner-scan-trigger-10k')
const ownerScanTrigger100k        = document.getElementById('owner-scan-trigger-100k')
const ownerUnlockErrorText        = document.getElementById('owner-unlock-error-text')

const resetBtn          = document.getElementById('reset-btn')
const successBanner      = document.getElementById('success-banner')
const successFilename    = document.getElementById('success-filename')
const successRedownload  = document.getElementById('success-redownload')
const themeToggle       = document.getElementById('theme-toggle')

// ── Password scanner ──────────────────────────────────────────
const scanner = new PasswordScanner()

/** Which list is currently selected for each panel. */
const scanListKey = { locked: '10k', 'owner-locked': '10k' }

/** Reset scan UI for a given mode ('locked' | 'owner-locked'). */
function resetScanUI(mode) {
  const isOwner   = mode === 'owner-locked'
  const panel     = isOwner ? ownerScanPanel             : scanPanel
  const found     = isOwner ? ownerScanFoundBanner       : scanFoundBanner
  const nf        = isOwner ? ownerScanNotFound          : scanNotFound
  const fill      = isOwner ? ownerScanFill              : scanFill
  const counter   = isOwner ? ownerScanCounter           : scanCounter
  const label     = isOwner ? ownerScanLabel             : scanLabel
  const fpBtn     = isOwner ? ownerForgotPasswordBtn     : forgotPasswordBtn
  const choices   = isOwner ? ownerScanChoices           : scanChoices
  const foundPw   = isOwner ? ownerScanFoundPw           : scanFoundPw
  panel.hidden         = true
  found.hidden         = true
  foundPw.textContent  = ''
  nf.hidden            = true
  fill.style.width     = '0%'
  counter.textContent  = '0'
  label.textContent    = 'Scanning…'
  label.classList.remove('scanning')
  fpBtn.hidden         = false
  choices.hidden       = true
}

function updateScanListButtons(mode, listKey) {
  const isOwner = mode === 'owner-locked'
  const btn10k  = isOwner ? ownerScanBtn10k  : scanBtn10k
  const btn100k = isOwner ? ownerScanBtn100k : scanBtn100k
  btn10k.classList.toggle('active', listKey === '10k')
  btn100k.classList.toggle('active', listKey === '100k')
  btn10k.setAttribute('aria-pressed', String(listKey === '10k'))
  btn100k.setAttribute('aria-pressed', String(listKey === '100k'))
}

/**
 * Start a dictionary scan for the given mode.
 * Cancels any in-progress scan first.
 */
async function startScan(mode) {
  const isOwner    = mode === 'owner-locked'
  const handler    = state.securityHandler
  if (!handler) return

  const listKey = scanListKey[mode]
  const panel   = isOwner ? ownerScanPanel       : scanPanel
  const label   = isOwner ? ownerScanLabel       : scanLabel
  const fill    = isOwner ? ownerScanFill        : scanFill
  const track   = document.getElementById(isOwner ? 'owner-scan-track' : 'scan-track')
  const counter = isOwner ? ownerScanCounter     : scanCounter
  const found   = isOwner ? ownerScanFoundBanner : scanFoundBanner
  const foundPw = isOwner ? ownerScanFoundPw     : scanFoundPw
  const nf      = isOwner ? ownerScanNotFound    : scanNotFound
  const pwInput = isOwner ? ownerUnlockPassword  : unlockPassword
  // Derive the real total from the loaded (cached) word list so the counter
  // and progress bar match what the scanner actually iterates, even if a
  // list's length changes. Falls back gracefully if the list fails to load.
  const serial = fileLoadSerial
  const scan = ++scanSerial
  let total = 0
  try { total = (await scanner.loadScanList(listKey)).length } catch { /* scan() surfaces the error */ }
  // The await above can outlive the state it was started for: a reset or new
  // file swaps the handler, a rapid 10k/100k toggle supersedes this list
  // choice, Cancel withdraws the request, and a successful unlock leaves the
  // locked state entirely.
  // Bail out rather than scan a discarded PDF or stale list.
  if (serial !== fileLoadSerial ||
      scan !== scanSerial ||
      handler !== state.securityHandler ||
      listKey !== scanListKey[mode] ||
      state.current !== mode) return
  const fpBtn     = isOwner ? ownerForgotPasswordBtn : forgotPasswordBtn
  const choices   = isOwner ? ownerScanChoices       : scanChoices

  // Reset UI
  found.hidden = true
  nf.hidden    = true
  fill.style.width = '0%'
  track.setAttribute('aria-valuenow', '0')
  counter.textContent = `0 / ${total.toLocaleString()}`
  label.textContent = 'Scanning…'
  label.classList.add('scanning')
  panel.hidden = false

  scanner.scan({
    securityHandler: handler,
    ownerOnly: isOwner,
    listKey,

    onProgress(tried, tot) {
      const pct = (tried / tot) * 100
      fill.style.width = `${pct.toFixed(1)}%`
      track.setAttribute('aria-valuenow', String(Math.round(pct)))
      counter.textContent = `${tried.toLocaleString()} / ${tot.toLocaleString()}`
    },

    onFound(pw) {
      label.textContent = 'Found!'
      label.classList.remove('scanning')
      fill.style.width = '100%'
      panel.hidden = true
      foundPw.textContent = pw
      found.hidden = false
      fpBtn.hidden = true; choices.hidden = true
      // Auto-fill the password input
      pwInput.value = pw
      pwInput.dispatchEvent(new Event('input'))
    },

    onComplete() {
      panel.hidden = true
      label.classList.remove('scanning')
      nf.hidden = false
      fpBtn.hidden = false; choices.hidden = true
    },

    onError(err) {
      console.warn('Password scan error:', err)
      showToast(`Password scan failed: ${err?.message ?? String(err)}`, { type: 'error' })
      panel.hidden = true
      label.classList.remove('scanning')
      fpBtn.hidden = false; choices.hidden = true
    },
  })
}

/** Wire up list-toggle buttons for a given mode. */
function bindScanListButtons(mode) {
  const isOwner = mode === 'owner-locked'
  const btn10k  = isOwner ? ownerScanBtn10k  : scanBtn10k
  const btn100k = isOwner ? ownerScanBtn100k : scanBtn100k
  const found   = isOwner ? ownerScanFoundBanner : scanFoundBanner
  const nf      = isOwner ? ownerScanNotFound    : scanNotFound

  function select(key) {
    if (scanListKey[mode] === key && scanner.isRunning) return
    scanListKey[mode] = key
    updateScanListButtons(mode, key)
    found.hidden = true
    nf.hidden    = true
    scanner.cancel()
    startScan(mode)
  }

  btn10k.addEventListener('click',  () => select('10k'))
  btn100k.addEventListener('click', () => select('100k'))
}

// ── State transitions ─────────────────────────────────────────
function transition(newState) {
  // Leaving a locked state means the password is no longer being sought:
  // stop any running dictionary scan so it cannot burn CPU after unlock or
  // mutate the now-hidden locked-panel inputs via onFound.
  if (newState !== state.current &&
      (state.current === 'locked' || state.current === 'owner-locked')) {
    scanner.cancel()
  }
  state.current = newState
  render()
  // Ready focuses the first field, not the submit button at the end of the
  // form, so the viewport does not jump past the fields the user fills first.
  const focusTarget = { idle: browseBtn, locked: unlockPassword,
    'owner-locked': ownerUnlockPassword, ready: userPassword }[newState]
  focusTarget?.focus()
}

function render() {
  card.dataset.state = state.current
  for (const mode of ['idle', 'locked', 'owner-locked', 'ready']) {
    card.querySelector(`.state-${mode}`).inert = mode !== state.current
  }

  if (state.current === 'locked') {
    lockedFilename.textContent = state.fileName
    lockedFilename.title = state.fileName
    unlockError.hidden = true
    unlockPassword.value = ''
    if (state.securityInfo?.algorithm) {
      lockedAlgo.textContent = state.securityInfo.algorithm
      lockedAlgo.hidden = false
    } else {
      lockedAlgo.hidden = true
    }
  }

  if (state.current === 'owner-locked') {
    ownerLockedFilename.textContent = state.fileName
    ownerLockedFilename.title = state.fileName
    ownerUnlockError.hidden = true
    ownerUnlockPassword.value = ''
    if (state.securityInfo?.algorithm) {
      ownerLockedAlgo.textContent = state.securityInfo.algorithm
      ownerLockedAlgo.hidden = false
    } else {
      ownerLockedAlgo.hidden = true
    }
    ownerLockedNote.textContent = state.userAuthenticated
      ? 'Open password accepted — you can view this PDF. Enter the owner password to add or change protection settings.'
      : 'This PDF is readable but has an owner password that restricts modifications. Enter the owner password to add or change protection settings.'
    // Show open+owner pills when both passwords are known; owner-only otherwise
    ownerLockedPills.innerHTML = state.userAuthenticated
      ? '<span class="protection-pill user">Open Password</span><span class="protection-pill owner">Owner Password</span>'
      : '<span class="protection-pill owner">Owner Password</span>'
  }

  if (state.current === 'ready') {
    readyFilename.textContent = state.fileName
    readyFilename.title = state.fileName
    renderEncryptionBadge()
    removeBtn.hidden = !state.wasEncrypted
    ownerPwRow.hidden = true
    removeError.hidden = true
    successBanner.hidden = true
    successRedownload.hidden = true
  }
}

function renderEncryptionBadge() {
  if (!state.wasEncrypted) {
    encryptionBadge.innerHTML = '<div class="badge-label unprotected">Unprotected</div>'
    return
  }
  const pt = state.protectionType
  let pills = ''
  if (pt === PROT.USER || pt === PROT.BOTH) {
    pills += '<span class="protection-pill user">Open Password</span>'
  }
  if (pt === PROT.OWNER || pt === PROT.BOTH) {
    pills += '<span class="protection-pill owner">Owner Password</span>'
  }
  if (!pills) {
    pills = '<span class="protection-pill user">Password Protected</span>'
  }
  encryptionBadge.innerHTML =
    `<div class="badge-label unlocked">Unlocked</div>` +
    `<div class="protection-pills">${pills}</div>`
}

// Stale async work skips its own cleanup once fileLoadSerial changes, so a
// reset or new file must restore the action buttons itself.
function resetActionControls() {
  unlockBtn.disabled = false
  unlockBtn.innerHTML = unlockButtonHTML
  ownerUnlockBtn.disabled = false
  ownerUnlockBtn.innerHTML = ownerUnlockButtonHTML
  ownerUnlockInFlight = false
  protectBtn.innerHTML = protectButtonHTML
  confirmRemoveBtn.textContent = 'Remove'
  operationStatus.textContent = ''
  setSaveBusy(false)
}

// Apply and Remove share one lock: both save the same session, and the fields
// must keep showing the values that were submitted. Text fields become
// read-only rather than disabled so keyboard focus is not lost.
function setSaveBusy(busy) {
  protectBtn.disabled = busy
  confirmRemoveBtn.disabled = busy
  for (const field of [userPassword, userPasswordConfirm, ownerPassword,
    ownerPasswordConfirm, removeOwnerPw]) field.readOnly = busy
  for (const toggle of [...permissionToggles, removeMetadata]) toggle.disabled = busy
}

function resetToIdle() {
  scanner.cancel()
  scanner.clearCustomList()
  fileLoadSerial++
  fileRequestSerial++
  resetActionControls()
  state.session = null
  state.pdfBytes = null
  state.fileName = ''
  state.wasEncrypted = false
  state.protectionType = null
  state.userAuthenticated = false
  state.securityInfo = null
  state.securityHandler = null
  // Reset scan list selections back to default
  scanListKey['locked'] = '10k'
  scanListKey['owner-locked'] = '10k'
  customListStatus.forEach(status => { status.hidden = true; status.textContent = '' })
  customListInput.value = ''
  removeMetadata.checked = true
  // Restrictions chosen for one file must not silently carry over to the next.
  permissionToggles.forEach(toggle => { toggle.checked = true })
  updateScanListButtons('locked', '10k')
  updateScanListButtons('owner-locked', '10k')
  if (state.blobUrl) { URL.revokeObjectURL(state.blobUrl); state.blobUrl = null }
  // Discard the previous file's recovered passwords and scan results
  resetScanUI('locked')
  resetScanUI('owner-locked')
  fileInput.value = ''
  unlockPassword.value = ''
  unlockError.hidden = true
  ownerUnlockPassword.value = ''
  ownerUnlockError.hidden = true
  removeOwnerPw.value = ''
  userPassword.value = ''
  userPasswordConfirm.value = ''
  ownerPassword.value = ''
  ownerPasswordConfirm.value = ''
  strengthBar.hidden = true
  ownerStrengthBar.hidden = true
  ownerConfirmField.hidden = true
  matchIndicator.hidden = true
  ownerMatchIndicator.hidden = true
  userPwWarning.hidden = true
  ownerPwWarning.hidden = true
  passwordRequired.hidden = true
  updatePermissionsNote()
  transition('idle')
}

// ── Scan event wiring ─────────────────────────────────────────
bindScanListButtons('locked')
bindScanListButtons('owner-locked')

scanCancelBtn.addEventListener('click', () => {
  scanSerial++  // also drops a scan still waiting for its word list
  scanner.cancel()
  scanPanel.hidden = true
  scanLabel.classList.remove('scanning')
  forgotPasswordBtn.hidden = false
  scanChoices.hidden = true
})

ownerScanCancelBtn.addEventListener('click', () => {
  scanSerial++  // also drops a scan still waiting for its word list
  scanner.cancel()
  ownerScanPanel.hidden = true
  ownerScanLabel.classList.remove('scanning')
  ownerForgotPasswordBtn.hidden = false
  ownerScanChoices.hidden = true
})

// ── Init ─────────────────────────────────────────────────────
render()

// ── File I/O ──────────────────────────────────────────────────
function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload  = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('Failed to read file'))
    reader.readAsArrayBuffer(file)
  })
}

async function saveBytes(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/pdf' })
  const size = formatFileSize(blob.size)

  if ('showSaveFilePicker' in window) {
    let handle = null
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'PDF files', accept: { 'application/pdf': ['.pdf'] } }],
      })
    } catch (err) {
      // User cancelled the save dialog — do not force a download
      if (err.name === 'AbortError') return null
      console.warn('showSaveFilePicker failed, falling back to download:', err)
      // Picker unavailable — fall through to traditional download
    }
    if (handle) {
      // Once a location is chosen, a failed write is reported instead of
      // dropping a copy (possibly unprotected) in the downloads folder.
      try {
        const writable = await handle.createWritable()
        await writable.write(blob)
        await writable.close()
      } catch (err) {
        throw new Error(`could not write "${handle.name}" to the chosen location (${err.message})`, { cause: err })
      }
      return { filename: handle.name, size, usedPicker: true }
    }
  }

  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  return { filename, size, usedPicker: false, blobUrl: url }
}

function showSaveResult(result) {
  if (state.blobUrl) { URL.revokeObjectURL(state.blobUrl); state.blobUrl = null }

  successFilename.textContent = `${result.filename} (${result.size})`

  if (result.usedPicker) {
    successRedownload.hidden = true
    showToast(`Saved "${result.filename}" (${result.size})`, { type: 'success' })
  } else {
    state.blobUrl = result.blobUrl
    successRedownload.href = result.blobUrl
    successRedownload.download = result.filename
    successRedownload.textContent = isMobile() ? 'Tap to save again' : 'Download again'
    successRedownload.hidden = false
    const msg = isMobile()
      ? `PDF ready — tap the link to save "${result.filename}" (${result.size})`
      : `"${result.filename}" (${result.size}) — check your downloads`
    showToast(msg, { type: 'success' })
  }

  successBanner.hidden = false
}

// The current file stays loaded and usable until the new one has been accepted.
function handleFileSelected(file) {
  fileInput.value = ''
  const error = validateFile(file?.type ?? '', file?.size ?? 0, file?.name ?? '')
  if (error) { showToast(error, { type: 'warning' }); return }

  const request = ++fileRequestSerial

  readFileAsArrayBuffer(file).then(buffer => {
    if (request !== fileRequestSerial) return
    const bytes = new Uint8Array(buffer)
    if (!validatePdfMagic(bytes)) {
      showToast('Invalid file — content does not appear to be a PDF.', { type: 'error' })
      return
    }
    loadPDF(bytes, file.name, request)
  }).catch(err => {
    if (request !== fileRequestSerial) return
    showToast(`Failed to read file: ${err.message}`, { type: 'error' })
  })
}

// ── Upload event listeners ────────────────────────────────────
browseBtn.addEventListener('click', e => {
  e.stopPropagation()
  fileInput.click()
})
dropZone.addEventListener('click', e => {
  if (e.target !== browseBtn && !browseBtn.contains(e.target)) fileInput.click()
})
fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) handleFileSelected(fileInput.files[0])
})

let dragDepth = 0

dropZone.addEventListener('dragenter', e => {
  e.preventDefault()
  dragDepth++
  dropZone.classList.add('drag-over')
})
dropZone.addEventListener('dragover', e => {
  e.preventDefault()
})
dropZone.addEventListener('dragleave', () => {
  dragDepth--
  if (dragDepth === 0) dropZone.classList.remove('drag-over')
})
// Drops anywhere on the page load the file. Without this, a drop that misses
// the drop zone (or lands while locked/ready, when no drop zone is shown)
// navigates the tab to the PDF and discards the session.
document.addEventListener('dragover', e => e.preventDefault())
document.addEventListener('drop', e => {
  e.preventDefault()
  dragDepth = 0
  dropZone.classList.remove('drag-over')
  const file = e.dataTransfer?.files?.[0]
  if (file) handleFileSelected(file)
})

resetBtn.addEventListener('click', resetToIdle)
changeFileLocked.addEventListener('click', resetToIdle)

/**
 * Prepare shared state fields when transitioning to locked/owner-locked.
 * Called by both loadPDF and attemptUnlock to guarantee symmetry.
 */
function prepareLockedState(bytes, session, protType, userAuthed) {
  state.pdfBytes          = bytes
  state.session           = null
  state.wasEncrypted      = true
  state.protectionType    = protType
  state.userAuthenticated = userAuthed
  state.securityInfo      = session.getSecurity()
  state.securityHandler   = session.getSecurityHandler()
}

async function loadPDF(bytes, fileName, request) {
  try {
    const session = await PDFSession.load(bytes)
    // A reset or a newer file selection during the await supersedes this one.
    if (request !== fileRequestSerial) return
    if (session.isEncrypted && !session.getSecurityHandler()) {
      throw new Error('This PDF uses an encryption method PDFProtect does not support.')
    }

    // Accepted: only now does it replace the current file.
    resetToIdle()
    request = fileRequestSerial  // the reset changed it; later errors are still ours
    state.fileName = fileName

    if (session.isEncrypted && !session.isAuthenticated) {
      prepareLockedState(bytes, session, PROT.USER, false)
      resetScanUI('locked')
      transition('locked')
      return
    }

    // Encrypted but authenticated only via empty user password — owner pw still needed.
    if (session.isEncrypted && session.isAuthenticated && !session.hasOwnerAccess()) {
      prepareLockedState(bytes, session, PROT.OWNER, false)
      resetScanUI('owner-locked')
      transition('owner-locked')
      return
    }

    state.session        = session
    state.pdfBytes       = null
    state.securityHandler = null
    state.wasEncrypted   = session.isEncrypted
    // Opened with owner access and no password: nothing is needed to read it.
    if (session.isEncrypted) state.protectionType = PROT.OWNER
    transition('ready')
    if (session.wasRepaired) {
      showToast('This PDF is damaged and was repaired to open it. Text or details may be missing. Check the saved copy before you delete the original.', { type: 'warning', duration: 15000 })
    }
  } catch (err) {
    if (request !== fileRequestSerial) return  // superseded, not worth reporting
    showToast(`Failed to load PDF: ${err.message}`, { type: 'error' })
  }
}

// ── Unlock ────────────────────────────────────────────────────
async function attemptUnlock(password) {
  const serial = fileLoadSerial
  unlockBtn.disabled = true
  unlockBtn.textContent = 'Unlocking…'
  unlockError.hidden = true

  try {
    const session = await PDFSession.loadWithCredentials(state.pdfBytes, password)
    if (serial !== fileLoadSerial) return
    if (!session.hasOwnerAccess()) {
      // User password accepted but owner password also exists.
      prepareLockedState(state.pdfBytes, session, PROT.BOTH, true)
      resetScanUI('owner-locked')
      transition('owner-locked')
    } else {
      state.session = session
      state.pdfBytes = null
      state.wasEncrypted = true
      transition('ready')
    }
  } catch (err) {
    if (serial !== fileLoadSerial) return
    // Distinguish a genuine wrong-password from a corrupt/unreadable file so
    // the user is not sent into a futile password-retry loop on a real failure.
    const isAuthErr = /password|decrypt|crypt/i.test(err?.message ?? '')
    if (!isAuthErr) console.warn('Unlock failed (non-auth error):', err)
    unlockErrorText.textContent = isAuthErr
      ? 'Incorrect password — try again'
      : 'Could not read file — it may be corrupted'
    unlockError.hidden = false
    unlockPassword.focus()
  } finally {
    if (serial === fileLoadSerial) {
      unlockBtn.disabled = false
      unlockBtn.innerHTML = unlockButtonHTML
    }
  }
}

unlockForm.addEventListener('submit', e => {
  e.preventDefault()
  if (state.current !== 'locked' || !state.pdfBytes) return
  if (unlockBtn.disabled) return  // guard against double-submit while a prior unlock is in flight
  const pw = unlockPassword.value
  if (!pw) { unlockPassword.focus(); return }
  attemptUnlock(pw)
})

// ── Owner unlock ──────────────────────────────────────────
let ownerUnlockInFlight = false

async function attemptOwnerUnlock(password) {
  if (ownerUnlockInFlight) return
  const serial = fileLoadSerial
  ownerUnlockInFlight = true
  ownerUnlockBtn.disabled = true
  ownerUnlockBtn.textContent = 'Unlocking…'
  ownerUnlockError.hidden = true

  try {
    const session = await PDFSession.loadWithCredentials(state.pdfBytes, password)
    if (serial !== fileLoadSerial) return
    if (!session.hasOwnerAccess()) {
      ownerUnlockErrorText.textContent = 'Incorrect owner password — try again'
      ownerUnlockError.hidden = false
      ownerUnlockPassword.focus()
      return
    }
    state.session = session
    state.pdfBytes = null
    state.wasEncrypted = true
    transition('ready')
  } catch (err) {
    if (serial !== fileLoadSerial) return
    const isAuthErr = /password|decrypt|crypt/i.test(err?.message ?? '')
    ownerUnlockErrorText.textContent = isAuthErr
      ? 'Incorrect owner password — try again'
      : 'Could not read file — it may be corrupted'
    ownerUnlockError.hidden = false
    ownerUnlockPassword.focus()
  } finally {
    if (serial === fileLoadSerial) {
      ownerUnlockInFlight = false
      ownerUnlockBtn.disabled = false
      ownerUnlockBtn.innerHTML = ownerUnlockButtonHTML
    }
  }
}

ownerUnlockForm.addEventListener('submit', e => {
  e.preventDefault()
  if (state.current !== 'owner-locked' || !state.pdfBytes) return
  const pw = ownerUnlockPassword.value
  if (!pw) { ownerUnlockPassword.focus(); return }
  attemptOwnerUnlock(pw)
})

changeFileOwnerLocked.addEventListener('click', resetToIdle)

// ── Forgot password wiring ────────────────────────────────────
function triggerForgotPasswordScan(mode, listKey) {
  if (state.current !== mode) return
  const isOwner   = mode === 'owner-locked'
  const choices   = isOwner ? ownerScanChoices           : scanChoices
  // Hide only the choices: the "Forgot password?" button was hidden on click,
  // and the scan callbacks re-show it on cancel, error, or not found.
  choices.hidden   = true
  scanListKey[mode] = listKey
  updateScanListButtons(mode, listKey)
  startScan(mode)
}

forgotPasswordBtn.addEventListener('click', () => {
  if (state.current !== 'locked') return
  forgotPasswordBtn.hidden = true
  scanChoices.hidden = false
})

scanTrigger10k.addEventListener('click',  () => triggerForgotPasswordScan('locked', '10k'))
scanTrigger100k.addEventListener('click', () => triggerForgotPasswordScan('locked', '100k'))

ownerForgotPasswordBtn.addEventListener('click', () => {
  if (state.current !== 'owner-locked') return
  ownerForgotPasswordBtn.hidden = true
  ownerScanChoices.hidden = false
})

ownerScanTrigger10k.addEventListener('click',  () => triggerForgotPasswordScan('owner-locked', '10k'))
ownerScanTrigger100k.addEventListener('click', () => triggerForgotPasswordScan('owner-locked', '100k'))

let customListMode = 'locked'
for (const [id, mode] of [['custom-list-locked-btn', 'locked'], ['custom-list-owner-btn', 'owner-locked']]) {
  document.getElementById(id).addEventListener('click', () => {
    customListMode = mode
    customListInput.click()
  })
}

customListInput.addEventListener('change', async () => {
  const file = customListInput.files?.[0]
  customListInput.value = ''
  if (!file) return
  const mode = customListMode
  const serial = fileLoadSerial
  try {
    const count = await scanner.setCustomList(file)
    if (serial !== fileLoadSerial || state.current !== mode || !count) return
    customListStatus.forEach(status => {
      status.textContent = `${count.toLocaleString()} custom candidates loaded. Tried before the selected common list.`
      status.hidden = false
    })
    triggerForgotPasswordScan(mode, scanListKey[mode])
  } catch (err) {
    if (serial === fileLoadSerial) showToast(err.message, { type: 'error' })
  }
})

// ── Common password warning ───────────────────────────────────
let _commonPwLoading = false

/**
 * Trigger a lazy load of the common-password list (first call only),
 * then show/hide the warning element based on whether the password matches.
 * @param {string}      rawPassword
 * @param {HTMLElement} warningEl
 */
function updateCommonPwWarning(rawPassword, warningEl) {
  const password = rawPassword.trim()  // rate what protect() encrypts
  // Kick off background fetch on first use — subsequent calls hit the cache
  if (!_commonPwLoading) {
    _commonPwLoading = true
    loadCommonPasswords().then(() => {
      // Re-evaluate both fields once the list arrives in case the user
      // already has text in them when the fetch completes
      updateCommonPwWarning(userPassword.value,  userPwWarning)
      updateCommonPwWarning(ownerPassword.value, ownerPwWarning)
      applyStrength(userPassword.value, strengthBar, strengthSegments, strengthHint)
      applyStrength(ownerPassword.value, ownerStrengthBar, ownerStrengthSegs, ownerStrengthHint)
    }).catch(() => {
      _commonPwLoading = false  // load failed — retry on the next call
    })
  }

  if (!password || !isCommonPassword(password)) {
    warningEl.hidden = true
    return
  }
  warningEl.textContent = '⚠ Commonly known password — consider choosing something more unique'
  warningEl.hidden = false
}

// ── Password strength ─────────────────────────────────────────
const STRENGTH_COLOURS = ['', 'score-1', 'score-2', 'score-3', 'score-4']

function applyStrength(rawPassword, bar, segments, hint) {
  const password = rawPassword.trim()
  if (!password) {
    bar.hidden = true
    return
  }
  const { score, label, hint: hintText } =
    passwordStrength(password, { isCommonPassword })
  bar.hidden = false
  hint.textContent = `${label}${hintText ? ' — ' + hintText : ''}`
  segments.forEach((seg, i) => {
    seg.className = 'segment'
    if (i < score) seg.classList.add(STRENGTH_COLOURS[score])
  })
}

// Without a separate owner password, the open password also grants owner
// access, so anyone who can open the file can ignore its restrictions.
function updatePermissionsNote() {
  const userPw  = userPassword.value.trim()
  const ownerPw = ownerPassword.value.trim()
  permissionsOwnerNote.hidden = !userPw || (ownerPw !== '' && ownerPw !== userPw) ||
    permissionToggles.every(toggle => toggle.checked)
}

permissionToggles.forEach(toggle => toggle.addEventListener('change', updatePermissionsNote))

userPassword.addEventListener('input', () => {
  passwordRequired.hidden = true
  updatePermissionsNote()
  applyStrength(userPassword.value, strengthBar, strengthSegments, strengthHint)
  updateMatchIndicator(userPassword, userPasswordConfirm, matchIndicator)
  updateCommonPwWarning(userPassword.value, userPwWarning)
})

// ── Owner password confirm visibility ────────────────────────
ownerPassword.addEventListener('input', () => {
  passwordRequired.hidden = true
  updatePermissionsNote()
  applyStrength(ownerPassword.value, ownerStrengthBar, ownerStrengthSegs, ownerStrengthHint)
  const hasValue = ownerPassword.value.length > 0
  ownerConfirmField.hidden = !hasValue
  if (!hasValue) {
    ownerPasswordConfirm.value = ''
    ownerMatchIndicator.hidden = true
  }
  updateMatchIndicator(ownerPassword, ownerPasswordConfirm, ownerMatchIndicator)
  updateCommonPwWarning(ownerPassword.value, ownerPwWarning)
})

// ── Password match indicators ─────────────────────────────────
function updateMatchIndicator(pwField, confirmField, indicator) {
  // Compare what protect() encrypts: surrounding spaces are removed.
  const pw      = pwField.value.trim()
  const confirm = confirmField.value.trim()
  if (!confirm || !pw) {
    indicator.hidden = true
    return
  }
  indicator.hidden = false
  if (pw === confirm) {
    indicator.textContent = pw === pwField.value
      ? '✓ Passwords match'
      : '✓ Passwords match (spaces at the start and end are removed)'
    indicator.className = 'match-indicator match-ok'
  } else {
    indicator.textContent = '✗ Passwords do not match'
    indicator.className = 'match-indicator match-fail'
  }
}

userPasswordConfirm.addEventListener('input', () =>
  updateMatchIndicator(userPassword, userPasswordConfirm, matchIndicator))

ownerPasswordConfirm.addEventListener('input', () =>
  updateMatchIndicator(ownerPassword, ownerPasswordConfirm, ownerMatchIndicator))

// ── Protect ───────────────────────────────────────────────────
function getPermissions() {
  return {
    print:     permPrint.checked,
    // libpdf treats high-quality printing as a separate right that defaults on.
    printHighQuality: permPrint.checked,
    copy:      permCopy.checked,
    modify:    permModify.checked,
    annotate:  permAnnotate.checked,
    fillForms: permFill.checked,
    assemble:  permAssemble.checked,
  }
}

function outputFilename(original, suffix) {
  const base = original.replace(/\.pdf$/i, '')
  return `${base}-${suffix}.pdf`
}

async function applyProtection() {
  // Trim once at the boundary so the values compared below are exactly the
  // values handed to protect(), which trims before encrypting.
  const userPw  = userPassword.value.trim()
  const confirmPw = userPasswordConfirm.value.trim()
  const ownerPw = ownerPassword.value.trim()
  const ownerConfirmPw = ownerPasswordConfirm.value.trim()
  const algo    = ENCRYPTION_ALGO
  const hasUserPw = userPw.length > 0
  const hasOwnerPw = ownerPw.length > 0

  function flashError(field) {
    field.classList.add('input-error')
    setTimeout(() => field.classList.remove('input-error'), 1500)
  }

  if (!hasUserPw && !hasOwnerPw) {
    flashError(userPassword)
    passwordRequired.hidden = false
    userPassword.focus()
    return
  }

  if (!hasUserPw && confirmPw) {
    matchIndicator.hidden = false
    matchIndicator.textContent = '✗ Enter the user password above first'
    matchIndicator.className = 'match-indicator match-fail'
    userPassword.focus()
    return
  }

  if (hasUserPw && userPw !== confirmPw) {
    flashError(userPasswordConfirm)
    matchIndicator.hidden = false
    matchIndicator.textContent = '✗ Passwords do not match'
    matchIndicator.className = 'match-indicator match-fail'
    userPasswordConfirm.focus()
    return
  }

  if (!ownerPw && ownerConfirmPw) {
    flashError(ownerPassword)
    ownerMatchIndicator.hidden = false
    ownerMatchIndicator.textContent = '✗ Enter the owner password above first'
    ownerMatchIndicator.className = 'match-indicator match-fail'
    ownerPassword.focus()
    return
  }

  if (ownerPw && ownerPw !== ownerConfirmPw) {
    flashError(ownerPasswordConfirm)
    ownerMatchIndicator.hidden = false
    ownerMatchIndicator.textContent = '✗ Passwords do not match'
    ownerMatchIndicator.className = 'match-indicator match-fail'
    ownerPasswordConfirm.focus()
    return
  }

  const originalHTML = protectBtn.innerHTML
  const bannerWasHidden = successBanner.hidden
  setSaveBusy(true)
  protectBtn.textContent = 'Processing…'
  successBanner.hidden = true

  // Capture before the awaits: Start over during async work resets state
  const session = state.session
  const fileName = state.fileName
  const serial = fileLoadSerial
  operationStatus.textContent = 'Protecting PDF…'

  try {
    const bytes = await session.protect({
      userPassword: hasUserPw ? userPw : undefined,
      ownerPassword: hasOwnerPw ? ownerPw : undefined,
      algorithm: algo,
      permissions: getPermissions(),
      removeMetadata: removeMetadata.checked,
    })
    if (serial !== fileLoadSerial || state.session !== session) return
    const filename = outputFilename(fileName, 'protected')
    const result = await saveBytes(bytes, filename)
    if (serial !== fileLoadSerial || state.session !== session) {
      if (result?.blobUrl) URL.revokeObjectURL(result.blobUrl)
      return
    }
    if (!result) {
      // Save dialog cancelled: an earlier saved copy is still available.
      successBanner.hidden = bannerWasHidden
      return
    }
    userPassword.value = ''
    userPasswordConfirm.value = ''
    ownerPassword.value = ''
    ownerPasswordConfirm.value = ''
    strengthBar.hidden = true
    ownerStrengthBar.hidden = true
    ownerConfirmField.hidden = true
    matchIndicator.hidden = true
    ownerMatchIndicator.hidden = true
    userPwWarning.hidden = true
    ownerPwWarning.hidden = true
    updatePermissionsNote()
    showSaveResult(result)
  } catch (err) {
    if (serial !== fileLoadSerial) return
    showToast(`Failed to protect PDF: ${err.message}`, { type: 'error' })
  } finally {
    if (serial === fileLoadSerial) {
      setSaveBusy(false)
      protectBtn.innerHTML = originalHTML
      operationStatus.textContent = ''
    }
  }
}

protectionForm.addEventListener('submit', e => {
  e.preventDefault()
  if (protectBtn.disabled) return
  applyProtection()
})

// ── Remove protection ─────────────────────────────────────────
removeBtn.addEventListener('click', () => {
  ownerPwRow.hidden = !ownerPwRow.hidden
  if (!ownerPwRow.hidden) removeOwnerPw.focus()
})

async function doRemoveProtection(ownerPw) {
  const originalText = confirmRemoveBtn.textContent
  const bannerWasHidden = successBanner.hidden
  setSaveBusy(true)
  confirmRemoveBtn.textContent = 'Removing…'
  removeError.hidden = true
  successBanner.hidden = true

  // Capture before the awaits: Start over during async work resets state
  const session = state.session
  const fileName = state.fileName
  const serial = fileLoadSerial
  operationStatus.textContent = 'Removing protection…'

  try {
    const bytes = await session.removeProtection(ownerPw || null, removeMetadata.checked)
    if (serial !== fileLoadSerial || state.session !== session) return
    const filename = outputFilename(fileName, 'unlocked')
    const result = await saveBytes(bytes, filename)
    if (serial !== fileLoadSerial || state.session !== session) {
      if (result?.blobUrl) URL.revokeObjectURL(result.blobUrl)
      return
    }
    if (!result) {
      // Save dialog cancelled: an earlier saved copy is still available.
      successBanner.hidden = bannerWasHidden
      return
    }
    showSaveResult(result)
    ownerPwRow.hidden = true
    removeOwnerPw.value = ''
  } catch (err) {
    if (serial !== fileLoadSerial) return
    const isAuthError =
      err.message === 'Incorrect owner password' ||
      err.message === 'Owner password required to remove protection'
    if (isAuthError) {
      removeError.hidden = false
      removeOwnerPw.focus()
    } else {
      showToast(`Failed to remove protection: ${err.message}`, { type: 'error' })
    }
  } finally {
    if (serial === fileLoadSerial) {
      setSaveBusy(false)
      confirmRemoveBtn.textContent = originalText
      operationStatus.textContent = ''
    }
  }
}

removeForm.addEventListener('submit', e => {
  e.preventDefault()
  if (confirmRemoveBtn.disabled) return
  doRemoveProtection(removeOwnerPw.value || null)
})

// ── Theme ─────────────────────────────────────────────────────
const themeColorMeta = document.querySelector('meta[name="theme-color"]')

function applyTheme(theme) {
  if (themeColorMeta) themeColorMeta.content = theme === 'dark' ? '#16181c' : '#f3f4f6'
  if (theme === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark')
  } else {
    document.documentElement.removeAttribute('data-theme')
  }
}

// Storage access throws when site data is blocked; the theme then simply
// follows the system preference for this page load.
function readStoredTheme() {
  try { return localStorage.getItem('theme') } catch { return null }
}

function writeStoredTheme(theme) {
  try {
    if (theme === null) localStorage.removeItem('theme')
    else localStorage.setItem('theme', theme)
  } catch (err) {
    console.warn('Theme preference not saved:', err)
  }
}

function initTheme() {
  const stored = readStoredTheme()
  if (stored === 'dark' || stored === 'light') {
    applyTheme(stored)
    return
  }
  if (stored !== null) writeStoredTheme(null)
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  applyTheme(prefersDark ? 'dark' : 'light')
}

function toggleTheme() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark'
  const next   = isDark ? 'light' : 'dark'
  applyTheme(next)
  writeStoredTheme(next)
}

themeToggle.addEventListener('click', toggleTheme)

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
  if (!readStoredTheme()) {
    applyTheme(e.matches ? 'dark' : 'light')
  }
})

initTheme()

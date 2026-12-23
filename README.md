# PDF Protect

[![Tests](https://github.com/bradsec/pdfprotect/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/bradsec/pdfprotect/actions/workflows/tests.yml)
[![Version](https://img.shields.io/github/package-json/v/bradsec/pdfprotect)](package.json)
[![License: MIT](https://img.shields.io/github/license/bradsec/pdfprotect)](LICENCE.txt)
[![Live site](https://img.shields.io/website?url=https%3A%2F%2Fpdfprotect.me&label=pdfprotect.me)](https://pdfprotect.me)

PDF Protect is a free, privacy-first web app for adding, updating, and removing password protection from PDF documents. All processing runs entirely in your browser: nothing is uploaded to any server.

Live at [pdfprotect.me](https://pdfprotect.me)

![PDF Protect](images/ogimage.png)

## Features

### Protect

- Set a user password to open the file, an owner password to control permissions, or both. With no owner password, PDF Protect reuses the user password.
- Use only an owner password to restrict permissions without a prompt on opening.
- Control printing, copying, modification, annotation, form filling, and document assembly.
- Get password strength feedback and a warning if a password is on a bundled list of 10,000 common ones.
- New files use AES-256.

### Unlock and remove protection

- Open a protected PDF with its password, then change its protection or save an unprotected copy. Removing protection needs owner access.
- Passwords are tried exactly as typed, then without spaces at the start or end. New passwords have those spaces removed.

### Recover a forgotten password

- Scan a locked PDF against a bundled list of 10,000 or 100,000 common passwords. You can cancel at any time.
- Add your own list, tried first: `.txt` (one per line), `.csv` (one per cell), or `.md` (one per line, skipping headings and code blocks), up to 5 MB and 100,000 entries. It stays in memory and is dropped when you load another PDF.

### Metadata

**Remove metadata** is on by default. It clears document properties, XMP, and private editor data (`PieceInfo`) from the saved copy. Turn it off to keep them.

## Privacy and security

- **Privacy**: Files and passwords are processed in your browser and never uploaded. Scripts, fonts, and word lists are self-hosted.
- **Security**: The Content Security Policy allows one external service, Cloudflare Web Analytics: a script from `static.cloudflareinsights.com` and page-view reports to `cloudflareinsights.com`.

## Known limitations

- Permissions are best-effort: some PDF viewers ignore them.
- Files are capped at 50 MB, and large ones can be slow to process.
- Certificate-based encryption is not supported.
- A damaged PDF is refused if it appears to contain encrypted data. If its encryption details are lost, as in some incomplete downloads, it opens as unprotected with a warning, and a saved copy may be unreadable.
- A current browser with ES module, File API, and Web Crypto support is required.

## Development

A static app in vanilla JavaScript ES modules, with no build step or framework. Serve the folder over HTTP to run it.

```sh
npm ci
npm test
npm run lint
```

The version lives in `package.json`. After changing it, run `npm run version:sync` to update the footer and the `?v=` asset URLs; never edit those by hand. CI bumps the patch version on each push to `main` that changes app files. For a minor or major bump, run the Tests workflow on `main` and choose the type.

## Support

If pdfprotect is useful to you, please consider starring the repository to help others discover it.

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/C8G129FZKM)

## Credits and Third-Party Licensing

- **[libpdf-core](https://github.com/libpdf-js/core)** powers PDF encryption, authentication, and protection changes; bundled third-party licence notices are included directly in `js/vendor/libpdf-core.js`
- **[SecLists](https://github.com/danielmiessler/SecLists)** by Daniel Miessler: the `passwords/10k-most-common.txt` and `passwords/100k-most-used.txt` word lists are sourced from `Passwords/Common-Credentials/10k-most-common.txt` and `100k-most-used-passwords-NCSC.txt` | [MIT License](passwords/SecLists-LICENSE)
- **Roboto Font** by Christian Robertson | [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0)
- **JetBrains Mono** by JetBrains | [SIL Open Font License 1.1](https://openfontlicense.org/)
- **[Lucide](https://lucide.dev)** 1.61.0 icons, self-hosted SVGs | [ISC licence](js/vendor/lucide-LICENSE)

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

/*
|--------------------------------------------------------------------------
| Sanitization & Email Processing Tests
|--------------------------------------------------------------------------
|
| Tests for the email processing helpers from InboundEmailService
| (src/services/inbound_email_service.ts). The HTML sanitizer has its own
| spec, tests/unit/html_sanitizer.spec.ts.
|
| These are pure string-processing functions extracted and re-implemented
| here for testing without AdonisJS dependencies.
|
*/

// ──────────────────────────────────────────────────────────────────
// Source-of-truth copy (must match src/types.ts)
// ──────────────────────────────────────────────────────────────────

const BLOCKED_EXTENSIONS = [
  'exe',
  'bat',
  'cmd',
  'com',
  'msi',
  'scr',
  'pif',
  'vbs',
  'vbe',
  'js',
  'jse',
  'wsf',
  'wsh',
  'ps1',
  'psm1',
  'psd1',
  'reg',
  'cpl',
  'hta',
  'inf',
  'lnk',
  'sct',
  'shb',
  'sys',
  'drv',
  'php',
  'phtml',
  'php3',
  'php4',
  'php5',
  'phar',
  'sh',
  'bash',
  'csh',
  'ksh',
  'pl',
  'py',
  'rb',
  'dll',
  'so',
  'dylib',
]

// ──────────────────────────────────────────────────────────────────
// Re-implement pure functions from InboundEmailService
// ──────────────────────────────────────────────────────────────────

/**
 * Sanitize email subject (from inbound_email_service.ts sanitizeSubject)
 */
function sanitizeSubject(subject) {
  let cleaned = subject.trim()
  while (/^(RE|FW|FWD)\s*:\s*/i.test(cleaned)) {
    cleaned = cleaned.replace(/^(RE|FW|FWD)\s*:\s*/i, '')
  }

  // Remove ticket reference brackets
  cleaned = cleaned.replace(/\[ESC-\d+\]\s*/g, '')

  return cleaned.trim() || '(No Subject)'
}

/**
 * Derive a display name from an email address
 * (from inbound_email_service.ts nameFromEmail)
 */
function nameFromEmail(email) {
  const local = email.split('@')[0]
  return local.replace(/[._\-+]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

/**
 * Check if a file extension is blocked
 */
function isBlockedExtension(filename) {
  const ext = filename.split('.').pop()?.toLowerCase() || ''
  return BLOCKED_EXTENSIONS.includes(ext)
}

// ──────────────────────────────────────────────────────────────────
// sanitizeSubject() Tests
// ──────────────────────────────────────────────────────────────────

describe('sanitizeSubject()', () => {
  it('returns the subject unchanged when no prefixes', () => {
    assert.equal(sanitizeSubject('Help with my order'), 'Help with my order')
  })

  it('strips single RE: prefix', () => {
    assert.equal(sanitizeSubject('RE: Help with my order'), 'Help with my order')
  })

  it('strips single Re: prefix (mixed case)', () => {
    assert.equal(sanitizeSubject('Re: Help with my order'), 'Help with my order')
  })

  it('strips single re: prefix (lowercase)', () => {
    assert.equal(sanitizeSubject('re: Help with my order'), 'Help with my order')
  })

  it('strips single FW: prefix', () => {
    assert.equal(sanitizeSubject('FW: Help with my order'), 'Help with my order')
  })

  it('strips single Fw: prefix', () => {
    assert.equal(sanitizeSubject('Fw: Help with my order'), 'Help with my order')
  })

  it('strips single FWD: prefix', () => {
    assert.equal(sanitizeSubject('FWD: Help with my order'), 'Help with my order')
  })

  it('strips single Fwd: prefix', () => {
    assert.equal(sanitizeSubject('Fwd: Help with my order'), 'Help with my order')
  })

  it('strips multiple RE: prefixes', () => {
    assert.equal(sanitizeSubject('RE: RE: RE: Help with my order'), 'Help with my order')
  })

  it('strips mixed RE:/FW: prefixes', () => {
    assert.equal(sanitizeSubject('RE: FW: Help with my order'), 'Help with my order')
  })

  it('strips RE: and FWD: prefixes', () => {
    assert.equal(sanitizeSubject('RE: FWD: RE: Help'), 'Help')
  })

  it('removes ticket reference [ESC-123]', () => {
    assert.equal(sanitizeSubject('[ESC-123] Help with my order'), 'Help with my order')
  })

  it('removes ticket reference with RE: prefix', () => {
    assert.equal(sanitizeSubject('RE: [ESC-456] Help with my order'), 'Help with my order')
  })

  it('removes multiple ticket references', () => {
    assert.equal(sanitizeSubject('[ESC-1] [ESC-2] Subject'), 'Subject')
  })

  it('handles large reference numbers', () => {
    assert.equal(sanitizeSubject('[ESC-999999] Subject'), 'Subject')
  })

  it('trims whitespace', () => {
    assert.equal(sanitizeSubject('  RE: Help  '), 'Help')
  })

  it('returns "(No Subject)" for empty string', () => {
    assert.equal(sanitizeSubject(''), '(No Subject)')
  })

  it('returns "(No Subject)" for whitespace-only', () => {
    assert.equal(sanitizeSubject('   '), '(No Subject)')
  })

  it('returns "(No Subject)" when only RE: prefix remains', () => {
    assert.equal(sanitizeSubject('RE:'), '(No Subject)')
  })

  it('returns "(No Subject)" when only reference remains', () => {
    assert.equal(sanitizeSubject('[ESC-123]'), '(No Subject)')
  })

  it('preserves non-prefix content that looks like RE', () => {
    // "REGARDING" should not be stripped
    assert.equal(sanitizeSubject('REGARDING your order'), 'REGARDING your order')
  })

  it('handles RE: with extra spaces', () => {
    assert.equal(sanitizeSubject('RE:   Help'), 'Help')
  })

  it('handles RE with varying whitespace before colon', () => {
    assert.equal(sanitizeSubject('RE : Help'), 'Help')
  })
})

// ──────────────────────────────────────────────────────────────────
// nameFromEmail() Tests
// ──────────────────────────────────────────────────────────────────

describe('nameFromEmail()', () => {
  it('converts simple email to name', () => {
    assert.equal(nameFromEmail('john@example.com'), 'John')
  })

  it('converts dot-separated email to name', () => {
    assert.equal(nameFromEmail('john.doe@example.com'), 'John Doe')
  })

  it('converts underscore-separated email to name', () => {
    assert.equal(nameFromEmail('john_doe@example.com'), 'John Doe')
  })

  it('converts hyphen-separated email to name', () => {
    assert.equal(nameFromEmail('john-doe@example.com'), 'John Doe')
  })

  it('converts plus-separated email to name', () => {
    assert.equal(nameFromEmail('john+support@example.com'), 'John Support')
  })

  it('handles multiple separators', () => {
    assert.equal(nameFromEmail('john.michael.doe@example.com'), 'John Michael Doe')
  })

  it('handles mixed separators', () => {
    assert.equal(nameFromEmail('john_doe.smith@example.com'), 'John Doe Smith')
  })

  it('capitalizes each word', () => {
    const result = nameFromEmail('first.second.third@example.com')
    assert.equal(result, 'First Second Third')
  })

  it('handles single character local part', () => {
    assert.equal(nameFromEmail('j@example.com'), 'J')
  })

  it('handles numeric local part', () => {
    const result = nameFromEmail('123@example.com')
    // Numbers won't be affected by toUpperCase
    assert.equal(result, '123')
  })

  it('handles all-caps local part', () => {
    const result = nameFromEmail('JOHN@example.com')
    assert.equal(result, 'JOHN')
  })
})

// ──────────────────────────────────────────────────────────────────
// Blocked Extensions Tests
// ──────────────────────────────────────────────────────────────────

describe('isBlockedExtension()', () => {
  it('blocks .exe files', () => {
    assert.ok(isBlockedExtension('malware.exe'))
  })

  it('blocks .bat files', () => {
    assert.ok(isBlockedExtension('script.bat'))
  })

  it('blocks .cmd files', () => {
    assert.ok(isBlockedExtension('command.cmd'))
  })

  it('blocks .php files', () => {
    assert.ok(isBlockedExtension('shell.php'))
  })

  it('blocks .phar files', () => {
    assert.ok(isBlockedExtension('package.phar'))
  })

  it('blocks .sh files', () => {
    assert.ok(isBlockedExtension('deploy.sh'))
  })

  it('blocks .py files', () => {
    assert.ok(isBlockedExtension('script.py'))
  })

  it('blocks .js files', () => {
    assert.ok(isBlockedExtension('code.js'))
  })

  it('blocks .ps1 (PowerShell) files', () => {
    assert.ok(isBlockedExtension('script.ps1'))
  })

  it('blocks .dll files', () => {
    assert.ok(isBlockedExtension('library.dll'))
  })

  it('blocks .so files', () => {
    assert.ok(isBlockedExtension('library.so'))
  })

  it('blocks .dylib files', () => {
    assert.ok(isBlockedExtension('library.dylib'))
  })

  it('blocks .vbs (Visual Basic Script) files', () => {
    assert.ok(isBlockedExtension('macro.vbs'))
  })

  it('blocks .hta files', () => {
    assert.ok(isBlockedExtension('app.hta'))
  })

  it('blocks .lnk files', () => {
    assert.ok(isBlockedExtension('shortcut.lnk'))
  })

  it('blocks .reg files', () => {
    assert.ok(isBlockedExtension('registry.reg'))
  })

  it('blocks .msi files', () => {
    assert.ok(isBlockedExtension('installer.msi'))
  })

  it('allows .pdf files', () => {
    assert.ok(!isBlockedExtension('document.pdf'))
  })

  it('allows .jpg files', () => {
    assert.ok(!isBlockedExtension('photo.jpg'))
  })

  it('allows .jpeg files', () => {
    assert.ok(!isBlockedExtension('photo.jpeg'))
  })

  it('allows .png files', () => {
    assert.ok(!isBlockedExtension('image.png'))
  })

  it('allows .gif files', () => {
    assert.ok(!isBlockedExtension('animation.gif'))
  })

  it('allows .docx files', () => {
    assert.ok(!isBlockedExtension('document.docx'))
  })

  it('allows .xlsx files', () => {
    assert.ok(!isBlockedExtension('spreadsheet.xlsx'))
  })

  it('allows .txt files', () => {
    assert.ok(!isBlockedExtension('readme.txt'))
  })

  it('allows .csv files', () => {
    assert.ok(!isBlockedExtension('data.csv'))
  })

  it('allows .zip files', () => {
    assert.ok(!isBlockedExtension('archive.zip'))
  })

  it('allows .mp4 files', () => {
    assert.ok(!isBlockedExtension('video.mp4'))
  })

  it('allows .svg files', () => {
    assert.ok(!isBlockedExtension('icon.svg'))
  })

  it('handles files with multiple dots', () => {
    assert.ok(isBlockedExtension('file.backup.exe'))
    assert.ok(!isBlockedExtension('file.backup.pdf'))
  })

  it('handles uppercase extensions via toLowerCase', () => {
    assert.ok(isBlockedExtension('malware.EXE'))
    assert.ok(isBlockedExtension('script.PHP'))
  })

  it('handles mixed case extensions', () => {
    assert.ok(isBlockedExtension('virus.Exe'))
    assert.ok(isBlockedExtension('hack.Php'))
  })
})

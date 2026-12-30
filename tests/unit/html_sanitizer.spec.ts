import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeInboundHtml as sanitize } from '../../build/src/services/email/html_sanitizer.js'

/*
|--------------------------------------------------------------------------
| Inbound HTML sanitizer
|--------------------------------------------------------------------------
|
| Runs the compiled module (`npm test` builds first).
|
*/

describe('sanitizeInboundHtml', () => {
  it('keeps ordinary formatting as it is', () => {
    for (const html of [
      '<p>Hello <b>bold</b> and <em>emphasis</em></p>',
      'Line 1<br>Line 2<hr>',
      '<ul><li>one</li><li>two</li></ul>',
      '<table border="1"><thead><tr><th>Col</th></tr></thead><tbody><tr><td colspan="2">Val</td></tr></tbody></table>',
      '<a href="https://example.com/?a=1&amp;b=2">link</a>',
      '<a href="mailto:me@example.com">mail</a>',
      '<img src="cid:logo@mail" alt="Logo">',
      '<img src="data:image/png;base64,iVBOR">',
      '<span style="color: #333; font-size: 12px">text</span>',
      '<p>one<p>two',
      'caf&eacute; &lt;b&gt; &amp; 😀',
    ]) {
      assert.equal(sanitize(html), html)
    }
  })

  it('removes other tags and keeps their text', () => {
    assert.equal(sanitize('<form action="x"><font>Hi</font> <input></form>'), 'Hi ')
    assert.equal(sanitize('<html><body class="x"><p>Hi</p></body></html>'), '<p>Hi</p>')
  })

  it('removes elements whose content is not text', () => {
    for (const html of [
      '<script>alert(1)</script>',
      '<SCRIPT >if (a < b) "</p>"</script\n>',
      '<style>p { color: red }</style>',
      '<svg><a href="https://x.test"><text>x</text></a></svg>',
      '<svg/onload=alert(1)></svg>',
      '<head><title>T</title></head>',
      '<!-- <b>x</b> -->',
      '<!--><!---><!DOCTYPE html><?xml ?>',
      '<iframe src="https://x.test"></iframe>',
    ]) {
      assert.equal(sanitize(`${html}after`), 'after', html)
    }
    assert.equal(sanitize('before<script>alert(1)'), 'before')
    assert.equal(sanitize('<svg onload="x">after'), 'after')
  })

  it('removes handlers and unknown attributes however they are written', () => {
    for (const html of [
      '<img/src=x/onerror=alert(1)>',
      '<img src="x"onerror="alert(1)">',
      "<img src='x' onerror='alert(1)'>",
      '<img src=x onerror = alert(1)>',
      '<img alt="" ONERROR=alert(1) id=a class=b>',
      '<p title="a" onclick="b">',
      '<b onmouseover=alert(1)//',
    ]) {
      const clean = sanitize(html)
      assert.doesNotMatch(clean, /\son|alert|id=|class=/i, html)
    }
    assert.equal(sanitize("<p title='a\"b<i>'>x</p>"), '<p title="a&quot;b&lt;i&gt;">x</p>')
  })

  it('keeps only safe link and image addresses', () => {
    for (const href of [
      'javascript:alert(1)',
      ' JaVaScRiPt:alert(1)',
      'java\nscript:alert(1)',
      '&#106;avascript:alert(1)',
      '&#x6A;avascript&#58;alert(1)',
      'javascript&colon;alert(1)',
      'data:text/html,x',
      'vbscript:x',
      '//example.com',
    ]) {
      assert.equal(sanitize(`<a href="${href}">x</a>`), '<a>x</a>', href)
    }
    assert.equal(sanitize('<img src="data:image/svg+xml;base64,PHN2">'), '<img>')
  })

  it('keeps only plain style properties', () => {
    assert.equal(
      sanitize(
        '<p style="position:fixed;color:red;background:url(https://x.test);width:expression(1);margin:-9px">x</p>'
      ),
      '<p style="color: red">x</p>'
    )
  })

  it('closes what is left open and ignores closing tags that close nothing', () => {
    assert.equal(sanitize('</div></div><div><b>x'), '<div><b>x</b></div>')
    assert.equal(sanitize('<b><i>x</b></i>'), '<b><i>x</i></b>')
    assert.equal(
      sanitize('<div><table><tr><td></div>x</td></tr></table></div>'),
      '<div><table><tr><td>x</td></tr></table></div>'
    )
    // However many: siblings are not nested.
    for (const html of [
      `<table>${'<tr><td>one<td>two'.repeat(300)}</table>`,
      `<ul>${'<li><p>one<p>two'.repeat(300)}</ul>`,
      `<ul>${'<li>a<ul><li>b<li>c</ul>'.repeat(300)}</ul>`,
    ]) {
      assert.equal(sanitize(html), html)
    }
    // Cells and rows may leave out their end tags.
    assert.equal(
      sanitize('<table><tr><td>First</table><p>Next</p>'),
      '<table><tr><td>First</table><p>Next</p>'
    )
  })

  it('treats a lone "<" as text', () => {
    assert.equal(sanitize('a < b <3 >'), 'a &lt; b &lt;3 &gt;')
    assert.equal(sanitize('<<b>x</b>'), '&lt;<b>x</b>')
  })

  it('handles a large hostile body quickly', () => {
    const started = Date.now()
    for (const part of [
      '<svg>',
      '<b>',
      '</b><i>',
      '<!--',
      '<a href="',
      "<p a='",
      '<',
      '<script>',
    ]) {
      sanitize(part.repeat(100_000))
    }
    sanitize('<b>'.repeat(100_000) + '</i>'.repeat(100_000))
    sanitize(`<p ${'a=1 '.repeat(200_000)}>`)
    assert.ok(Date.now() - started < 10_000)
  })
})

import { describe, expect, it } from 'vitest';
import { InvalidSvg, sanitizeSvg } from './index.ts';

const wrap = (inner: string, attributes = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"${attributes}>${inner}</svg>`;

describe('sanitizeSvg', () => {
  it('keeps a plain drawing, with the namespace', () => {
    const out = sanitizeSvg(
      '<svg viewBox="0 0 10 10"><rect width="5" height="5" fill="red"/></svg>',
    );
    expect(out).toMatch(/^<svg\b/);
    expect(out).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(out).toContain('<rect');
  });

  it('keeps a gradient that refers to itself and nothing else', () => {
    const out = sanitizeSvg(
      wrap(
        '<defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><rect width="5" height="5" fill="url(#g)"/>',
      ),
    );
    expect(out).toContain('url(#g)');
  });

  it.each([
    ['a script element', wrap('<script>alert(1)</script><rect width="1" height="1"/>'), '<script'],
    ['an event handler', wrap('<rect width="1" height="1" onclick="alert(1)"/>'), 'onclick'],
    ['an onload on the root', wrap('<rect width="1" height="1"/>', ' onload="alert(1)"'), 'onload'],
    [
      'a foreignObject with HTML',
      wrap(
        '<foreignObject><iframe src="https://evil.example"></iframe><div>x</div></foreignObject>',
      ),
      'foreignObject',
    ],
    ['an iframe', wrap('<iframe src="https://evil.example"></iframe>'), 'iframe'],
    [
      'a javascript: link',
      wrap('<a href="javascript:alert(1)"><rect width="1" height="1"/></a>'),
      'javascript',
    ],
    [
      'a style element',
      wrap('<style>rect{fill:url(https://evil.example/x)}</style>'),
      'evil.example',
    ],
    ['an external image', wrap('<image href="https://evil.example/x.png"/>'), 'evil.example'],
    ['a data: image', wrap('<image href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="/>'), 'data:'],
    [
      'an external fill',
      wrap('<rect width="1" height="1" fill="url(https://evil.example/f)"/>'),
      'evil.example',
    ],
    [
      'an animation that sets a handler',
      wrap('<rect id="r"/><set attributeName="onmouseover" to="alert(1)"/>'),
      '<set',
    ],
    [
      'a use of another document',
      wrap('<use href="https://evil.example/a.svg#x"/>'),
      'evil.example',
    ],
    [
      'a style attribute',
      wrap('<rect width="1" height="1" style="fill:url(https://evil.example)"/>'),
      'evil.example',
    ],
  ])('removes %s', (_name, input, forbidden) => {
    const out = sanitizeSvg(input);
    expect(out.toLowerCase()).not.toContain(forbidden.toLowerCase());
    expect(out).toMatch(/^<svg\b/);
  });

  it('drops the prolog, the doctype and its entities', () => {
    const out = sanitizeSvg(
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg"><text>&x;</text></svg>',
    );
    expect(out).not.toContain('DOCTYPE');
    expect(out).not.toContain('passwd');
  });

  it('drops declarations in any case, a doctype with two subsets and comments between elements', () => {
    const out = sanitizeSvg(
      '﻿<?XML version="1.0"?>\n<!-- a > b --><!doctype svg [<!ENTITY a "x">] [<!ENTITY b "y">]>' +
        wrap('<!-- note --><rect width="1" height="1"/>'),
    );
    expect(out).toMatch(/^<svg\b/);
    expect(out).not.toMatch(/ENTITY|note|XML/);
    expect(out).toContain('<rect');
  });

  it('refuses a file whose prolog is never closed', () => {
    expect(() => sanitizeSvg(`<?xml version="1.0"${wrap('')}`)).toThrow(InvalidSvg);
    expect(() => sanitizeSvg(`<!-- ${wrap('')}`)).toThrow(InvalidSvg);
  });

  // An unclosed `<?xml`, `<!DOCTYPE` or `<!--` repeated made the regular expressions that stripped
  // them backtrack: 64 KiB of `<!DOCTYPE[` took over two minutes. The scan is linear.
  it.each([
    ['<?xml', '<?xml'],
    ['<!DOCTYPE[', '<!DOCTYPE['],
    ['<!DOCTYPE', '<!DOCTYPE '],
    ['<!--', '<!--'],
  ])('handles 1 MiB of unclosed %s in linear time', (_name, unit) => {
    const input = wrap('').concat(unit.repeat(Math.ceil((1024 * 1024) / unit.length)));
    const started = performance.now();
    sanitizeSvg(input);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  describe('a prefixed SVG namespace (ElementTree)', () => {
    const prefixed = (inner: string, extra = '') =>
      `<ns0:svg xmlns:ns0="http://www.w3.org/2000/svg"${extra} viewBox="0 0 10 10">${inner}</ns0:svg>`;

    it('reads `ns0:` elements as SVG elements and writes a default namespace', () => {
      const out = sanitizeSvg(
        `<?xml version="1.0"?>\n${prefixed('<ns0:g><ns0:rect width="5" height="5" fill="red"/></ns0:g>')}`,
      );
      expect(out).toMatch(/^<svg\b/);
      expect(out).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(out).toContain('<rect');
      expect(out).not.toContain('ns0');
    });

    it('turns a prefix bound to xlink into `xlink:`, and keeps only references inside the file', () => {
      const out = sanitizeSvg(
        prefixed(
          '<ns0:defs><ns0:linearGradient id="a"><ns0:stop offset="0" stop-color="red"/></ns0:linearGradient>' +
            '<ns0:linearGradient id="b" ns3:href="#a"/><ns0:linearGradient id="c" ns3:href="https://evil.example/x.svg#a"/></ns0:defs>' +
            '<ns0:rect width="5" height="5" fill="url(#b)"/>',
          ' xmlns:ns3="http://www.w3.org/1999/xlink"',
        ),
      );
      expect(out).toContain('xlink:href="#a"');
      expect(out).not.toContain('evil.example');
      expect(out).not.toContain('ns3');
    });

    it('removes a prefixed script, handler and foreignObject like unprefixed ones', () => {
      const out = sanitizeSvg(
        prefixed(
          '<ns0:script>alert(1)</ns0:script><ns0:rect width="1" height="1" onclick="alert(2)"/>' +
            '<ns0:foreignObject><iframe src="https://evil.example"></iframe></ns0:foreignObject>',
          ' onload="alert(3)"',
        ),
      );
      expect(out).toMatch(/^<svg\b/);
      expect(out).not.toMatch(/script|alert|foreignObject|iframe|evil/i);
    });

    it.each([
      [
        'a prefix bound to another namespace',
        '<x:svg xmlns:x="http://example.org/not-svg"><x:rect/></x:svg>',
      ],
      ['a prefix bound nowhere', '<ns0:svg viewBox="0 0 1 1"><ns0:rect/></ns0:svg>'],
      [
        'a binding only on a child',
        '<ns0:svg><ns0:g xmlns:ns0="http://www.w3.org/2000/svg"/></ns0:svg>',
      ],
    ])('refuses %s', (_name, input) => {
      expect(() => sanitizeSvg(input)).toThrow(InvalidSvg);
    });

    it('reads 1 MiB of unclosed namespace declarations on the root in linear time', () => {
      const input = `<ns0:svg${' xmlns:a="'.repeat(Math.ceil((1024 * 1024) / 10))}>`;
      const started = performance.now();
      expect(() => sanitizeSvg(input)).toThrow(InvalidSvg);
      expect(performance.now() - started).toBeLessThan(2000);
    });
  });

  describe('styling as presentation attributes', () => {
    it('turns a style attribute into presentation attributes, overriding the attribute it repeats', () => {
      const out = sanitizeSvg(
        wrap(
          '<rect width="1" height="1" fill="blue" style="fill:#1f77b4;stroke:red !important;stroke-width:2;fill-opacity:0.5"/>',
        ),
      );
      expect(out).toContain('fill="#1f77b4"');
      expect(out).not.toContain('fill="blue"');
      expect(out).toContain('stroke="red"');
      expect(out).toContain('stroke-width="2"');
      expect(out).toContain('fill-opacity="0.5"');
      expect(out).not.toContain('style=');
    });

    it('applies plain class rules of a style element in sheet order, before the own style attribute', () => {
      const out = sanitizeSvg(
        wrap(
          '<style type="text/css"><![CDATA[ /* a comment */ .st1 {fill:none;stroke:#000} .st2, .st3 {fill:#5e686c} ]]></style>' +
            '<rect class="st1 st2" width="1" height="1"/><circle class="st3" r="1" style="fill:green"/><path class="other" d="M0 0"/>',
        ),
      );
      expect(out).toMatch(/<rect[^>]*fill="#5e686c"/);
      expect(out).toMatch(/<rect[^>]*stroke="#000"/);
      expect(out).toMatch(/<circle[^>]*fill="green"/);
      expect(out).not.toMatch(/<path[^>]*fill=/);
      expect(out).not.toContain('<style');
    });

    it('keeps a gradient reference inside the file', () => {
      const out = sanitizeSvg(wrap('<rect width="1" height="1" style="fill:url(#grad)"/>'));
      expect(out).toContain('fill="url(#grad)"');
    });

    it.each([
      ['an external url()', 'fill:url(https://evil.example/f)', 'evil.example'],
      ['a protocol-relative url()', 'fill:url(//evil.example/f)', 'evil.example'],
      ['an escaped url()', 'fill:u\\72l(https://evil.example/f)', 'evil.example'],
      ['a data: URL', 'fill:url(data:image/svg+xml;base64,PHN2Zz4=)', 'data:'],
      ['expression()', 'fill:expression(alert(1))', 'alert'],
      ['javascript:', 'fill:javascript:alert(1)', 'alert'],
      [
        'a property that loads',
        'filter:url(https://evil.example/f);mask:url(https://evil.example/m)',
        'evil.example',
      ],
      ['a background image', 'background-image:url(https://evil.example/b)', 'evil.example'],
      ['markup in a value', 'fill:red"><script>alert(1)</script>', 'alert'],
      ['an event handler as a property', 'onload:alert(1)', 'alert'],
    ])('drops %s from a style attribute', (_name, style, forbidden) => {
      const out = sanitizeSvg(wrap(`<rect width="1" height="1" style='${style}'/>`));
      expect(out.toLowerCase()).not.toContain(forbidden.toLowerCase());
      expect(out).toMatch(/^<svg\b/);
    });

    it.each([
      ['@import', '@import url(https://evil.example/c.css); .a{fill:red}', 'evil.example'],
      [
        'an at-rule around a class rule',
        '@media screen { .a { fill:url(https://evil.example/m) } }',
        'evil.example',
      ],
      [
        'an element or attribute selector',
        'rect { fill:url(https://evil.example/r) } [class] { stroke:red }',
        'evil.example',
      ],
      [
        'an external url() in a class rule',
        '.a { fill:url(https://evil.example/a) }',
        'evil.example',
      ],
      ['an escaped property value', '.a { fill:\\75rl(https://evil.example/e) }', 'evil.example'],
    ])('applies nothing of %s in a style element', (_name, css, forbidden) => {
      const out = sanitizeSvg(wrap(`<style>${css}</style><rect class="a" width="1" height="1"/>`));
      expect(out.toLowerCase()).not.toContain(forbidden.toLowerCase());
      expect(out).not.toContain('<style');
    });

    // Each grows the text one scan reads, inside one element: nesting elements is slow in the purifier itself (backlog).
    it.each([
      ['unclosed CSS comments', (n: number) => wrap(`<style>${'/*'.repeat(n)}</style>`)],
      ['unclosed rules', (n: number) => wrap(`<style>${'.a{fill:red'.repeat(n)}</style>`)],
      ['empty rules', (n: number) => wrap(`<style>${'.a{}'.repeat(n)}</style>`)],
      ['style declarations', (n: number) => wrap(`<rect style="${'fill:red;'.repeat(n)}"/>`)],
      ['unclosed style tags in a comment', (n: number) => wrap(`<!--${'<style'.repeat(n)}-->`)],
    ])('reads 1 MiB of %s in linear time', (_name, input) => {
      const text = input(Math.ceil((1024 * 1024) / 8));
      const started = performance.now();
      sanitizeSvg(text);
      expect(performance.now() - started).toBeLessThan(2000);
    });
  });

  it.each([
    ['HTML', '<html><body><script>alert(1)</script></body></html>'],
    ['text', 'hello'],
    ['an SVG hidden behind HTML', '<div><svg onload="alert(1)"></svg></div>'],
    ['empty input', ''],
  ])('refuses %s', (_name, input) => {
    expect(() => sanitizeSvg(input)).toThrow(InvalidSvg);
  });
});

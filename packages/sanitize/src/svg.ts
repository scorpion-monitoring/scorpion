// Sanitising of uploaded SVG. An SVG is a document that can run script, load other resources and
// embed HTML, so what is stored is not what was sent: DOMPurify keeps drawing elements, and
// everything that executes or fetches is removed (script, foreignObject, style, animation, event
// handlers, every reference that does not point inside the file). Styling is kept as presentation
// attributes: a `style` attribute and the plain class rules of a `<style>` element become `fill`,
// `stroke`, … from an allowlist, and only plain values. A root with the SVG namespace as a prefix
// (`<ns0:svg>`, as Python's ElementTree writes it) is read as if the namespace were the default.
import { createPurifier } from './dom.ts';

let purifier: ReturnType<typeof createPurifier> | undefined;

/** Elements that can run code, load something or embed another document, whatever the profile says. */
const FORBIDDEN_TAGS = [
  'script',
  'foreignObject',
  'style',
  'iframe',
  'object',
  'embed',
  'audio',
  'video',
  'image', // can load a remote or data: URL
  'a', // links out
  'animate',
  'animateMotion',
  'animateTransform',
  'set', // can set href or event attributes over time
  'handler',
  'listener',
  'discard',
  'use', // a reference to another document is refused below; inside the file it is not needed for a logo
];

/**
 * The CSS properties that become presentation attributes of the same name: paint, line, text and visibility. Nothing that
 * loads (`background`, `mask`, `filter`, `cursor`, `src`), nothing that positions or animates.
 */
const PRESENTATION_PROPERTIES = new Set([
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'opacity',
  'stop-color',
  'stop-opacity',
  'color',
  'clip-rule',
  'paint-order',
  'vector-effect',
  'shape-rendering',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'letter-spacing',
  'word-spacing',
  'text-decoration',
  'visibility',
  'display',
]);
const MAX_DECLARATION_VALUE = 200;
const MAX_CLASS_RULES = 1000;

/**
 * The declarations of a `style` attribute or a rule body that may become presentation attributes, in order. A value is
 * dropped when it holds anything but a plain value: a `url()` that points outside the file, an escape (`\`), an at-sign,
 * `expression(`, a scheme or markup. The attribute hook below checks the same again once they are attributes.
 */
function declarationsOf(text: string): [string, string][] {
  const kept: [string, string][] = [];
  for (const declaration of text.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon === -1) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration
      .slice(colon + 1)
      .replace(/!\s*important\s*$/i, '')
      .trim();
    if (!PRESENTATION_PROPERTIES.has(property) || value === '') continue;
    if (
      value.length > MAX_DECLARATION_VALUE ||
      /[\\@<>{}]|expression|javascript:|data:/i.test(value)
    )
      continue;
    if (/url\(/i.test(value) && !/^url\(\s*#[\w.:-]+\s*\)$/i.test(value)) continue;
    kept.push([property, value]);
  }
  return kept;
}

/** The text without `/* … *\/` comments, in one pass; an unclosed comment ends the text. */
function withoutCssComments(css: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const start = css.indexOf('/*', from);
    if (start === -1) return out + css.slice(from);
    out += css.slice(from, start);
    const end = css.indexOf('*/', start + 2);
    if (end === -1) return out;
    from = end + 2;
  }
}

/**
 * The class rules of the file's `<style>` elements, in order: only rules whose selectors are all plain classes (`.st1`,
 * `.a, .b`). At-rules, element, id and compound selectors are skipped, and so is everything else in the sheet; the
 * `<style>` elements themselves are still removed by the purifier.
 */
function classRulesOf(body: string): { classes: string[]; declarations: [string, string][] }[] {
  const rules: { classes: string[]; declarations: [string, string][] }[] = [];
  const lower = body.toLowerCase();
  let at = lower.indexOf('<style');
  while (at !== -1 && rules.length < MAX_CLASS_RULES) {
    const open = lower.indexOf('>', at);
    const close = open === -1 ? -1 : lower.indexOf('</style', open);
    if (close === -1) break;
    const css = withoutCssComments(
      body
        .slice(open + 1, close)
        .split('<![CDATA[')
        .join('')
        .split(']]>')
        .join(''),
    );
    for (const chunk of css.split('}')) {
      const brace = chunk.indexOf('{');
      if (brace === -1) continue;
      const selectors = chunk
        .slice(0, brace)
        .split(',')
        .map((selector) => selector.trim());
      if (!selectors.every((selector) => /^\.[\w-]+$/.test(selector))) continue;
      const declarations = declarationsOf(chunk.slice(brace + 1));
      if (declarations.length > 0)
        rules.push({ classes: selectors.map((selector) => selector.slice(1)), declarations });
      if (rules.length >= MAX_CLASS_RULES) break;
    }
    at = lower.indexOf('<style', close + 7);
  }
  return rules;
}

/** The class rules of the file being sanitised; set around the one synchronous `sanitize` call. */
let currentRules: ReturnType<typeof classRulesOf> = [];

function svg() {
  if (purifier) return purifier;
  const instance = createPurifier();
  // Styling becomes presentation attributes before the attributes are checked: the class rules in sheet order, then the
  // element's own `style`, each overriding what came before (as in CSS). The `style` attribute itself is still forbidden,
  // and every attribute made here goes through the attribute hook below like one that was in the file.
  instance.addHook('beforeSanitizeAttributes', (node) => {
    if (typeof node.getAttribute !== 'function') return;
    const classes = new Set((node.getAttribute('class') ?? '').split(/\s+/).filter(Boolean));
    const style = node.getAttribute('style');
    if (classes.size === 0 && style === null) return;
    const styling = new Map<string, string>();
    for (const rule of currentRules) {
      if (!rule.classes.some((name) => classes.has(name))) continue;
      for (const [property, value] of rule.declarations) styling.set(property, value);
    }
    if (style !== null)
      for (const [property, value] of declarationsOf(style)) styling.set(property, value);
    for (const [property, value] of styling) node.setAttribute(property, value);
  });
  instance.addHook('uponSanitizeAttribute', (_node, data) => {
    const name = data.attrName.toLowerCase();
    // Only a reference to something inside the file can stay (`url(#gradient)`, `#id`).
    if (name === 'href' || name === 'xlink:href') {
      if (!/^#[\w.:-]+$/.test(data.attrValue.trim())) data.keepAttr = false;
      return;
    }
    if (/url\(/i.test(data.attrValue) && !/^\s*url\(\s*#[\w.:-]+\s*\)\s*$/.test(data.attrValue)) {
      data.keepAttr = false;
    }
    if (/^on/.test(name) || name === 'style' || /expression\(|javascript:/i.test(data.attrValue)) {
      data.keepAttr = false;
    }
  });
  purifier = instance;
  return instance;
}

export class InvalidSvg extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSvg';
  }
}

const startsAt = (text: string, at: number, prefix: string) =>
  text.slice(at, at + prefix.length).toLowerCase() === prefix;

const endOf = (text: string, closer: string, from: number) => {
  const at = text.indexOf(closer, from);
  return at === -1 ? -1 : at + closer.length;
};

/**
 * Where the XML declaration, doctype or comment that starts at `at` ends: `at` when none starts
 * there, -1 when it is never closed. A doctype ends at the first `>` outside its `[...]` subset.
 */
function declarationEnd(text: string, at: number): number {
  if (startsAt(text, at, '<?xml')) return endOf(text, '?>', at + 5);
  if (startsAt(text, at, '<!--')) return endOf(text, '-->', at + 4);
  if (!startsAt(text, at, '<!doctype')) return at;
  for (let i = at + 9; i < text.length; i++) {
    if (text[i] === '>') return i + 1;
    if (text[i] === '[') {
      i = text.indexOf(']', i + 1);
      if (i === -1) return -1;
    }
  }
  return -1;
}

/**
 * The text without XML declarations, doctypes and comments, in one pass that never reads a
 * character twice. Regular expressions for the same job backtrack on an unclosed `<?xml`,
 * `<!DOCTYPE` or `<!--` and took minutes for a small upload (CodeQL js/polynomial-redos). An unclosed
 * one ends the scan: the rest stays as it is, and DOMPurify reads it as text or a comment.
 */
function stripDeclarations(text: string): string {
  let out = '';
  let kept = 0;
  let at = text.indexOf('<');
  while (at !== -1) {
    const end = declarationEnd(text, at);
    if (end === -1) break;
    if (end === at) {
      at = text.indexOf('<', at + 1);
    } else {
      out += text.slice(kept, at);
      kept = end;
      at = text.indexOf('<', end);
    }
  }
  return out + text.slice(kept);
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/** An XML name prefix (NCName without the rarer characters). */
const PREFIX = '[A-Za-z_][\\w.-]*';

/**
 * The text with the SVG namespace as the default instead of a prefix. Python's ElementTree, for one, writes
 * `<ns0:svg xmlns:ns0="http://www.w3.org/2000/svg">` with every element as `ns0:…`, and xlink as `ns1:href`; DOMPurify reads
 * the file as HTML and knows none of these names, so nothing would be left. Only when the root's own prefix is bound to
 * the SVG namespace on the root are its element names unprefixed, and a prefix bound to xlink there becomes `xlink:`. The
 * replacements are literal and linear; what they produce still goes through DOMPurify's allowlist, so a `<ns0:script>`
 * becomes a `<script>` that is removed like any other.
 */
function unprefixSvg(body: string): string {
  const root = new RegExp(`^<(${PREFIX}):svg[\\s>/]`).exec(body);
  if (!root) return body;
  const prefix = root[1]!;
  const close = body.indexOf('>');
  const rootTag = close === -1 ? body : body.slice(0, close);
  // Each `xmlns:p=` declaration of the root is read on its own piece of the tag, so the scan stays linear (no lazy match
  // that runs to the end of the tag from every declaration, as an unclosed quote would make it).
  const declarations = rootTag
    .split(/\sxmlns:/)
    .slice(1)
    .flatMap((piece) => {
      const head = new RegExp(`^(${PREFIX})\\s*=\\s*(["'])`).exec(piece);
      if (!head) return [];
      const end = piece.indexOf(head[2]!, head[0].length);
      return end === -1 ? [] : [{ prefix: head[1]!, uri: piece.slice(head[0].length, end) }];
    });
  const bound = (namespace: string) =>
    declarations.filter((row) => row.uri === namespace).map((row) => row.prefix);
  if (!bound(SVG_NS).includes(prefix)) return body;
  let out = body.split(`<${prefix}:`).join('<').split(`</${prefix}:`).join('</');
  for (const xlink of bound(XLINK_NS)) {
    if (xlink === 'xlink') continue;
    out = out.split(` ${xlink}:`).join(' xlink:').split(`\t${xlink}:`).join('\txlink:');
    out = out.split(`\n${xlink}:`).join('\nxlink:');
  }
  return out;
}

/**
 * The sanitised SVG as text, always with an `<svg>` root and the SVG namespace. Throws `InvalidSvg`
 * when the input is not an SVG document or when nothing is left of it.
 */
export function sanitizeSvg(source: string): string {
  // The prolog, doctype and comments are dropped: a doctype can declare entities, and the output is
  // a fresh document.
  const body = unprefixSvg(stripDeclarations(source.replace(/^\uFEFF/, '')).trim());
  if (!/^<svg[\s>/]/i.test(body)) throw new InvalidSvg('The file is not an SVG document.');
  const purify = svg();
  currentRules = classRulesOf(body);
  let clean: string;
  try {
    clean = purify
      .sanitize(body, {
        USE_PROFILES: { svg: true },
        FORBID_TAGS: FORBIDDEN_TAGS,
        FORBID_ATTR: ['style'],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
        RETURN_TRUSTED_TYPE: false,
      })
      .trim();
  } finally {
    currentRules = [];
  }
  if (!/^<svg[\s>/]/i.test(clean)) throw new InvalidSvg('The file is not an SVG document.');
  // The HTML serialisation has no namespace declarations; a standalone SVG needs them.
  return clean.replace(/^<svg\b([^>]*)>/i, (_match, attributes: string) => {
    let declared = attributes;
    if (!/\sxmlns\s*=/.test(declared)) declared += ` xmlns="${SVG_NS}"`;
    if (/\sxlink:/.test(clean) && !/\sxmlns:xlink\s*=/.test(declared)) {
      declared += ` xmlns:xlink="${XLINK_NS}"`;
    }
    return `<svg${declared}>`;
  });
}

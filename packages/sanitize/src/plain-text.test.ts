import { describe, expect, it } from 'vitest';
import { markdownToText } from './index.ts';

describe('markdownToText', () => {
  it.each([
    ['empty', '', ''],
    ['a paragraph of two lines', 'one\ntwo', 'one two'],
    ['bold, italic and code', '**a** and *b* and `c < d`', 'a and b and c < d'],
    ['a heading and a paragraph', '# Title\n\nBody text.', 'Title\n\nBody text.'],
    ['a bullet list', '- a\n- b', '- a\n- b'],
    ['a numbered list', '1. a\n2. b', '- a\n- b'],
    ['a link keeps its label only', 'see the [manual](https://example.org/docs)', 'see the manual'],
    ['a rule disappears', 'a\n\n---\n\nb', 'a\n\nb'],
    ['a quote', '> quoted', 'quoted'],
    ['fenced code keeps its lines', '```\nline 1\nline 2\n```', 'line 1\nline 2'],
    ['entities are text', 'Tom &amp; Jerry < 3', 'Tom &amp; Jerry < 3'],
  ])('turns %s into plain text', (_label, input, expected) => {
    expect(markdownToText(input)).toBe(expected);
  });

  it.each([
    ['raw script', '<script>alert(1)</script>'],
    ['raw image with a handler', 'x <img src=x onerror=alert(1)> y'],
    ['a javascript link', '[x](javascript:alert(1))'],
  ])('leaves %s as inert text, never as markup', (_label, input) => {
    // The renderer escaped the HTML and dropped the unsafe link: what comes out is the text a person typed.
    expect(markdownToText(input)).toBe(input.trim());
  });
});

// Markdown as plain text, for a field that is plain text everywhere (a service's `description`: its page, public v1 and
// Schema.org) when the source holds Markdown (the SRP's descriptions, docs/srp-sync-spec.md §5). It renders with the one
// Markdown pipeline of this package (`renderMarkdown`, already sanitised) and takes the text content, so there is no second
// parser and no new dependency (plan decision D5). Blocks become paragraphs, list items lines starting with "- ", a link
// keeps its label; no markup and no URL of a link survives.
import { JSDOM } from 'jsdom';
import { renderMarkdown } from './markdown.ts';

/** One block's text: whitespace collapsed (except in code), trimmed. */
const inlineText = (node: Node, keepLines = false): string => {
  const text = node.textContent ?? '';
  return keepLines ? text.replace(/[ \t]+$/gm, '').trim() : text.replace(/\s+/g, ' ').trim();
};

export function markdownToText(markdown: string): string {
  const fragment = JSDOM.fragment(renderMarkdown(markdown));
  const blocks: string[] = [];
  for (const node of Array.from(fragment.childNodes)) {
    if (node.nodeType !== 1) {
      const text = inlineText(node);
      if (text) blocks.push(text);
      continue;
    }
    const element = node as Element;
    if (element.tagName === 'HR') continue;
    if (element.tagName === 'UL' || element.tagName === 'OL') {
      const items = Array.from(element.children)
        .map((item) => inlineText(item))
        .filter((text) => text !== '')
        .map((text) => `- ${text}`);
      if (items.length > 0) blocks.push(items.join('\n'));
      continue;
    }
    const text = inlineText(element, element.tagName === 'PRE');
    if (text) blocks.push(text);
  }
  return blocks.join('\n\n');
}

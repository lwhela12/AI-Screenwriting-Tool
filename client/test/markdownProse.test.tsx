import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownProse } from '../src/components/MarkdownProse';

describe('MarkdownProse', () => {
  it('renders headings, bold, italic, lists, quotes, and inline code', () => {
    const html = renderToStaticMarkup(
      <MarkdownProse
        text={[
          '## Act Two Turn',
          '',
          'Make **Maya** *hesitate* before taking `the key`.',
          '',
          '- First beat',
          '- Second beat',
          '',
          '> Keep the tension tight.',
        ].join('\n')}
      />,
    );
    expect(html).toContain('<h3 class="room-md-h2">Act Two Turn</h3>');
    expect(html).toContain('<strong>Maya</strong>');
    expect(html).toContain('<em>hesitate</em>');
    expect(html).toContain('<code class="room-md-code">the key</code>');
    expect(html).toContain('<ul class="room-md-list"><li>First beat</li><li>Second beat</li></ul>');
    expect(html).toContain('<blockquote class="room-md-quote">Keep the tension tight.</blockquote>');
  });

  it('escapes raw HTML and ignores unsafe javascript links', () => {
    const html = renderToStaticMarkup(
      <MarkdownProse text={'<script>alert(1)</script> [click](javascript:alert(1)) [ok](https://example.com)'} />,
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">ok</a>');
  });
});

import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';

describe('Copilot markdown', () => {
  it('renders headings, bold, inline code and line breaks', () => {
    const html = renderMarkdown('## Kèo tốt nhất 4h\n**BTCUSDT SHORT** — `risk 0.15%`\nDòng hai');
    expect(html).toContain('<h2>Kèo tốt nhất 4h</h2>');
    expect(html).toContain('<strong>BTCUSDT SHORT</strong>');
    expect(html).toContain('<code>risk 0.15%</code>');
    expect(html).toContain('Dòng hai');
    expect(html).toContain('<br>');
  });

  it('renders bullet and ordered lists', () => {
    const html = renderMarkdown('- entry 100\n- SL 99\n\n1. tạo plan\n2. xác nhận');
    expect(html).toContain('<ul><li>entry 100</li><li>SL 99</li></ul>');
    expect(html).toContain('<ol><li>tạo plan</li><li>xác nhận</li></ol>');
  });

  it('renders a ticket table', () => {
    const html = renderMarkdown('| Entry | SL | TP1 |\n| --- | --- | --- |\n| 100 | 99 | 101 |');
    expect(html).toContain('<table>');
    expect(html).toContain('<th>Entry</th>');
    expect(html).toContain('<td>99</td>');
  });

  it('escapes HTML from the model instead of executing it', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n**ok**');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<strong>ok</strong>');
  });

  it('keeps an unclosed code fence readable while streaming', () => {
    const html = renderMarkdown('```json\n{"a":1}');
    expect(html).toContain('<pre><code class="language-json">');
    expect(html).toContain('{&quot;a&quot;:1}');
  });
});

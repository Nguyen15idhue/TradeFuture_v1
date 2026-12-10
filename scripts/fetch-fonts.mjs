// Tải font self-host (Public Sans + JetBrains Mono) vào web/public/fonts và sinh fonts.css.
// Chạy: node scripts/fetch-fonts.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const url = 'https://fonts.googleapis.com/css2?family=Public+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap';
const outDir = path.resolve('web/src/assets/fonts');

const css = await (await fetch(url, { headers: { 'user-agent': UA } })).text();
const blocks = css.match(/\/\* latin \*\/\s*@font-face\s*\{[^}]+\}/g) ?? [];
if (blocks.length === 0) throw new Error('Không tìm thấy block latin trong CSS Google Fonts');

await mkdir(outDir, { recursive: true });
const faces = [];
for (const block of blocks) {
  const family = /font-family: '([^']+)'/.exec(block)?.[1];
  const weight = /font-weight: (\d+)/.exec(block)?.[1];
  const src = /url\((https:[^)]+\.woff2)\)/.exec(block)?.[1];
  const range = /unicode-range: ([^;]+);/.exec(block)?.[1];
  if (!family || !weight || !src) continue;
  const slug = `${family.toLowerCase().replace(/\s+/g, '-')}-${weight}.woff2`;
  const bytes = new Uint8Array(await (await fetch(src)).arrayBuffer());
  await writeFile(path.join(outDir, slug), bytes);
  faces.push(`@font-face {
  font-family: '${family}';
  font-style: normal;
  font-weight: ${weight};
  font-display: swap;
  src: url('../assets/fonts/${slug}') format('woff2');
  unicode-range: ${range};
}`);
}

await writeFile(path.resolve('web/src/styles/fonts.css'), `${faces.join('\n\n')}\n`, 'utf8');
console.log(JSON.stringify({ faces: faces.length, outDir: path.relative(process.cwd(), outDir) }));

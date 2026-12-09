import fs from 'node:fs';
import path from 'node:path';

const assets = ['src/rules/rules.v2.json'];
for (const asset of assets) {
  const destination = path.join('dist', asset);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(asset, destination);
}
console.log('assets copied');

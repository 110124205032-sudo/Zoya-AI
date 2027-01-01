const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const htmlPath = path.join(root, 'frontend', 'index.html');
const configPath = path.join(root, 'frontend', 'config.js');

const configCode = fs.readFileSync(configPath, 'utf8');
new vm.Script(configCode, { filename: 'frontend/config.js' });
console.log('frontend/config.js syntax OK');

const html = fs.readFileSync(htmlPath, 'utf8');
const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
let checked = 0;

for (let i = 0; i < scripts.length; i++) {
  const code = scripts[i][1].trim();
  if (!code) continue;
  new vm.Script(code, { filename: `frontend/index.html#script${i}` });
  console.log(`frontend/index.html script[${i}] syntax OK (${code.split(/\r?\n/).length} lines)`);
  checked++;
}

if (checked === 0) {
  throw new Error('No inline scripts found in frontend/index.html');
}
console.log(`Syntax check passed (config.js + ${checked} inline script blocks).`);

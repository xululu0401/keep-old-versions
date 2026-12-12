'use strict';
const fs = require('node:fs');
const path = require('node:path');

const dir = __dirname;
const tpl = fs.readFileSync(path.join(dir, 'template.html'), 'utf8');
const core = fs.readFileSync(path.join(dir, 'core.js'), 'utf8');
const ui = fs.readFileSync(path.join(dir, 'ui.js'), 'utf8');

const out = tpl
  .replace('/*__CORE_JS__*/', () => core)
  .replace('/*__UI_JS__*/', () => ui);

fs.writeFileSync(path.join(dir, 'index.html'), out, 'utf8');
console.log('Built index.html:', Buffer.byteLength(out, 'utf8'), 'bytes');

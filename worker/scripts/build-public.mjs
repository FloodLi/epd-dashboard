#!/usr/bin/env node
// 生成浏览器可直接 import 的同构 ESM：src/ 下的渲染 / 天气 / BLE 模块 → public/js/。
// 零依赖：用 Node 内置 module.stripTypeScriptTypes 去类型，并把相对 import 的 .ts 后缀改写为 .js。
// 用法：node scripts/build-public.mjs   （改动 src/render、src/ble、src/weather/{types,json}.ts 后重新执行）

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SRC_DIR = resolve(HERE, '..', 'src');
export const PUBLIC_JS_DIR = resolve(HERE, '..', 'public', 'js');

/** 浏览器需要的同构模块（相对 src/，带 .ts）。 */
export const BROWSER_MODULE_FILES = [
  'render/canvas.ts',
  'render/glyphs.ts',
  'render/ascii5x7.ts',
  'render/icons.ts',
  'render/planes.ts',
  'render/templates/weather.ts',
  'render/templates/layout.ts',
  'render/templates/lunar.ts',
  'render/templates/calendar.ts',
  'render/templates/dashboard.ts',
  'render/templates/todo.ts',
  'render/templates/agenda.ts',
  'render/templates/timetable.ts',
  'render/templates/datecard.ts',
  'render/templates/poetry.ts',
  'render/templates/samples.ts',
  'render/templates/index.ts',
  'weather/types.ts',
  'weather/json.ts',
  'ble/rle.ts',
  'ble/commands.ts',
  'ble/session.ts',
  'ble/compat.ts',
];

function stripOne(srcFile) {
  let code = stripTypeScriptTypes(readSource(srcFile), { mode: 'strip' });
  code = code
    .replace(/(from\s+['"])(\.[^'"]*?)\.ts(['"])/g, '$1$2.js$3')
    .replace(/(import\s+['"])(\.[^'"]*?)\.ts(['"])/g, '$1$2.js$3');
  return code.endsWith('\n') ? code : `${code}\n`;
}

function readSource(relPath) {
  return readFileSync(join(SRC_DIR, relPath), 'utf8');
}

/** 返回 Map<public 下的相对路径, ESM 源码>。 */
export function collectBrowserModules() {
  const out = new Map();
  for (const rel of BROWSER_MODULE_FILES) {
    const jsRel = rel.replace(/\.ts$/, '.js');
    out.set(jsRel, stripOne(rel));
  }
  return out;
}

export function buildPublicJs() {
  const modules = collectBrowserModules();
  for (const [rel, code] of modules) {
    const target = join(PUBLIC_JS_DIR, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, code);
  }
  return [...modules.keys()];
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const written = buildPublicJs();
  console.log(`已生成 ${written.length} 个浏览器模块 → public/js/`);
  for (const rel of written) console.log(`  public/js/${rel}`);
}

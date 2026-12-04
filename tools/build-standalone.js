#!/usr/bin/env node
/* ================================================================
 * build-standalone.js — 打包离线单文件 HTML
 *
 * 仅用 Node 内置模块。从 index.html 读取页面骨架，
 *   · styles.css → <style>...</style>
 *   · audit.js / statistics.js / app.js → 去掉 defer 属性后按原顺序内联 <script>
 * 生成 dist/replicate-audit.html。
 *
 * 用法：
 *   node tools/build-standalone.js
 * ================================================================ */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const distDir = path.join(ROOT, 'dist');
const indexPath = path.join(ROOT, 'index.html');

// 相对 index.html 的资源
const CSS = 'styles.css';
const JS_ORDER = ['audit.js', 'statistics.js', 'app.js'];

function readAsset(file) {
  const p = path.join(ROOT, file);
  if (!fs.existsSync(p)) {
    throw new Error(`找不到资源文件：${p}`);
  }
  return fs.readFileSync(p, 'utf8');
}

function main() {
  if (!fs.existsSync(indexPath)) {
    throw new Error(`找不到 index.html：${indexPath}`);
  }

  let html = fs.readFileSync(indexPath, 'utf8');

  // 1. 内联 CSS：把 <link rel="stylesheet" href="styles.css" /> 换成 <style>...</style>
  const cssContent = readAsset(CSS);
  html = html.replace(
    /<link\s+rel="stylesheet"\s+href="[^"]+"\s*\/?\s*>/,
    `<style>\n/* inlined from ${CSS} */\n${cssContent}\n</style>`
  );

  // 2. 内联 JS：按顺序逐个替换 <script defer src="xxx.js"></script>
  for (const js of JS_ORDER) {
    const jsContent = readAsset(js);
    const pattern = new RegExp(
      `<script\\s+defer\\s+src="${js.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*><\\/script>`
    );
    const replacement = `<script>\n/* inlined from ${js} */\n${jsContent}\n</script>`;
    if (!pattern.test(html)) {
      console.error(`⚠ 警告：未在 index.html 中找到 <script defer src="${js}"> 占位符，跳过。`);
      continue;
    }
    html = html.replace(pattern, replacement);
  }

  // 3. 确保 dist 目录存在
  if (!fs.existsSync(distDir)) fs.mkdirSync(distDir, { recursive: true });
  const outPath = path.join(distDir, 'replicate-audit.html');
  fs.writeFileSync(outPath, html, 'utf8');

  const stat = fs.statSync(outPath);
  console.log('✅ 打包完成');
  console.log('   输出:', outPath);
  console.log('   大小:', (stat.size / 1024).toFixed(1), 'KB');

  // 4. 基本校验：确保没有遗留外链资源（除了 data: 或 http(s): 元数据 / 链接，不是加载资源）
  //    外链风险：<script src="..."> / <link href="..."> / background-image: url(http...)
  const leftScript = html.match(/<script\s[^>]*src=/g) || [];
  const leftLink = html.match(/<link\s[^>]*href=/g) || [];
  if (leftScript.length || leftLink.length) {
    console.warn('⚠ 警告：打包后仍有外链标签存在：');
    for (const m of [...leftScript, ...leftLink]) console.warn('   ', m.trim());
  } else {
    console.log('   校验: 无遗留外链 <script src> 或 <link href> ✓');
  }
}

main();

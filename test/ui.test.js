'use strict';

/**
 * 前端界面集成测试：真实 Chrome 加载控制界面，通过页面本身的操作验证模块化脚本。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function waitReady(base) {
  for (let i = 0; i < 40; i += 1) {
    try {
      const response = await fetch(`${base}/api/state`);
      if (response.ok) return true;
    } catch (_) {
      // 继续等待
    }
    await sleep(250);
  }
  return false;
}

test('控制界面在真实 Chrome 中加载、上传整本文件并渲染章节表', async (t) => {
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fq-ui-test-'));
  const samplePath = path.join(dataDir, '整本测试.txt');
  fs.writeFileSync(
    samplePath,
    '第一章 初见\n' + '这是第一章的正文内容。'.repeat(20) + '\n\n第二章 重逢\n' + '这是第二章的正文内容。'.repeat(20),
    'utf8',
  );

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, FQ_DATA_DIR: dataDir, PORT: String(port), NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let serverOutput = '';
  child.stdout.on('data', (chunk) => { serverOutput += chunk.toString(); });
  child.stderr.on('data', (chunk) => { serverOutput += chunk.toString(); });

  let browser;
  t.after(async () => {
    if (browser) await browser.close().catch(() => {});
    try { child.kill(); } catch (_) { /* ignore */ }
    await sleep(500);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  });

  const ready = await waitReady(base);
  assert.equal(ready, true, `服务未能启动：\n${serverOutput}`);

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#pillBrowser').textContent !== '');
  assert.equal((await page.textContent('#pillBrowser')).trim(), '浏览器未启动');
  assert.equal(await page.isHidden('#chapterArea'), true);

  // 通过界面选择整本 TXT，触发解析、状态轮询与表格渲染
  await page.setInputFiles('#singleInput', samplePath);
  await page.waitForSelector('#chapterTbody tr');
  await page.waitForFunction(() => document.querySelectorAll('#chapterTbody tr').length === 2);
  const titles = await page.locator('#chapterTbody .c-title').allInnerTexts();
  assert.ok(titles[0].includes('初见'));
  assert.ok(titles[1].includes('重逢'));
  assert.equal(await page.isVisible('#chapterArea'), true);
  assert.match(await page.textContent('#loadInfo'), /已载入 2 章/);

  // 预览弹窗
  await page.locator('#chapterTbody .cell-title').first().click();
  await page.waitForSelector('#previewModal:not([hidden])');
  assert.match(await page.textContent('#previewContent'), /第一章的正文内容/);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#previewModal').hidden === true);

  // 全选复选框 ↔ 章节勾选接口
  await page.locator('#checkAll').uncheck();
  await page.waitForFunction(() => document.querySelectorAll('.chk-row:checked').length === 0);
  await page.locator('#checkAll').check();
  await page.waitForFunction(() => document.querySelectorAll('.chk-row:checked').length === 2);

  // 模式切换联动显示排期/ AI 区域
  await page.locator('input[name="mode"][value="schedule"]').check();
  assert.equal(await page.isVisible('#scheduleBox'), true);
  assert.equal(await page.isVisible('#aiBox'), true);
  await page.locator('input[name="mode"][value="draft"]').check();
  assert.equal(await page.isHidden('#scheduleBox'), true);
  assert.equal(await page.isHidden('#aiBox'), true);

  assert.deepEqual(errors, []);
});

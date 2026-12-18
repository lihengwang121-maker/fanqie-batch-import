'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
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

function startServer(port, dataDir) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, FQ_DATA_DIR: dataDir, PORT: String(port), NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const output = { text: '' };
  child.stdout.on('data', (chunk) => { output.text += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output.text += chunk.toString(); });
  return { child, output };
}

test('server API 流程（无浏览器）+ 跨站防护 + 静态目录安全', async (t) => {
  const PORT = await getFreePort();
  const BASE = `http://127.0.0.1:${PORT}`;
  const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fq-server-test-'));
  const { child, output } = startServer(PORT, DATA_DIR);

  async function jfetch(url, body) {
    const options = body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
    const response = await fetch(BASE + url, options);
    const data = await response.json();
    return { status: response.status, data };
  }

  t.after(async () => {
    try { child.kill(); } catch (_) { /* ignore */ }
    await sleep(600);
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  });

  const ready = await waitReady(BASE);
  assert.equal(ready, true, `服务未能启动：\n${output.text}`);

  // 静态页面与模块化前端脚本
  const html = await (await fetch(`${BASE}/`)).text();
  assert.match(html, /番茄批量导入助手/);
  assert.match(html, /type="module" src="\/js\/app\.js"/);
  const appModule = await (await fetch(`${BASE}/js/app.js`)).text();
  assert.match(appModule, /\/api\/batch\/preflight/);
  const css = await fetch(`${BASE}/style.css`);
  assert.equal(css.status, 200);
  assert.equal(css.headers.get('x-content-type-options'), 'nosniff');

  // 静态文件目录穿越防护
  for (const probe of ['/..%5cpackage.json', '/..%5cserver.js', '/..%5cpublic2%5csecret.txt']) {
    const response = await fetch(`${BASE}${probe}`);
    assert.equal(response.status, 403, `traversal should be blocked: ${probe}`);
  }

  // 初始状态
  let result = await jfetch('/api/state');
  assert.equal(result.status, 200);
  assert.equal(result.data.state.browser.running, false);
  assert.equal(result.data.state.chapters.length, 0);

  // 载入文件夹章节（含 GBK 编码 + 中文数字标题 + 短章节警告）
  const gbk = Buffer.from([
    0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x20, 0xb3, 0xf5, 0xbc, 0xfb,
    0x0a, 0xd5, 0xfd, 0xce, 0xc4, 0xd5, 0xfd, 0xce, 0xc4,
  ]);
  const secondChapter = '# 第二章 重逢\n' + '第二章正文。'.repeat(30);
  result = await jfetch('/api/load', {
    mode: 'folder',
    files: [
      { name: '第一章 初见.txt', path: '书/第一章 初见.txt', b64: gbk.toString('base64') },
      { name: '第二章 重逢.md', path: '书/第二章 重逢.md', b64: Buffer.from(secondChapter, 'utf8').toString('base64') },
      { name: 'cover.jpg', path: '书/cover.jpg', b64: Buffer.from('x').toString('base64') },
    ],
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.ok, true);
  assert.equal(result.data.count, 2);
  const state = result.data.state;
  assert.equal(state.chapters.length, 2);
  assert.equal(state.chapters[0].num, 1);
  assert.equal(state.chapters[0].title, '初见');
  assert.equal(state.chapters[1].num, 2);
  assert.equal(state.chapters[1].title, '重逢');
  const detail = await jfetch('/api/chapter?index=0');
  assert.equal(detail.data.chapter.content, '正文正文');
  assert.ok(state.chapters[0].issues.some((issue) => issue.code === 'short' && issue.level === 'warn'));
  assert.ok(state.chapters[0].source.includes('第一章'));

  // 单个 txt 整本切分
  const whole = '书名\n\n第一章 开端\n' + '正文一。'.repeat(10) + '\n\n第二章 继续\n' + '正文二。'.repeat(10);
  result = await jfetch('/api/load', {
    mode: 'single',
    files: [{ name: '整本.txt', path: '整本.txt', b64: Buffer.from(whole, 'utf8').toString('base64') }],
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.count, 2);
  assert.equal(result.data.state.chapters[0].title, '开端');
  assert.equal(result.data.state.chapters[1].title, '继续');
  assert.equal(result.data.state.sourceName, '整本.txt');

  // 选择作品（可粘贴章节管理页链接）
  result = await jfetch('/api/book/select', {
    bookId: 'https://fanqienovel.com/main/writer/chapter-manage/7123456789012345678?type=1',
    name: '',
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.state.book.id, '7123456789012345678');
  assert.match(result.data.state.book.name, /7123456789012345678/);

  // 勾选切换 / 全选
  result = await jfetch('/api/chapters/toggle', { index: 0, selected: false });
  assert.equal(result.data.state.chapters[0].selected, false);
  result = await jfetch('/api/chapters/select-all', { selected: true });
  assert.equal(result.data.state.chapters.every((chapter) => chapter.selected), true);

  // 没有浏览器时 preflight / start 给出友好错误
  result = await jfetch('/api/batch/preflight', { mode: 'draft', options: {} });
  assert.equal(result.status, 400);
  assert.match(result.data.error, /浏览器未启动/);
  result = await jfetch('/api/batch/start', { mode: 'draft', options: {} });
  assert.equal(result.status, 400);
  assert.match(result.data.error, /浏览器未启动/);

  // 本地接口跨站防护
  const rawPost = (body, headers) => fetch(`${BASE}/api/chapters/toggle`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body || { index: 0, selected: true }),
  });
  assert.equal((await rawPost(null, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await rawPost(null, { 'Content-Type': 'application/x-www-form-urlencoded' })).status, 415);
  assert.equal((await rawPost(null, { 'Content-Type': 'application/json', Origin: 'https://evil.example' })).status, 403);
  assert.equal((await rawPost(null, { 'Content-Type': 'application/json', Origin: `https://127.0.0.1:${PORT}` })).status, 403);
  assert.equal((await rawPost(null, { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${PORT}` })).status, 200);
  assert.equal((await rawPost(null, { 'Content-Type': 'application/json', Origin: `http://localhost:${PORT}` })).status, 200);
  assert.equal((await rawPost(null, { 'Content-Type': 'text/plain', Origin: `http://127.0.0.1:${PORT}` })).status, 415);

  // 清除进度记录接口
  result = await jfetch('/api/ledger/clear', {});
  assert.equal(result.status, 200);

  // 持久化文件已写出
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'chapters.json')));
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'batch-state.json')));
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'settings.json')));

  // 未知接口 404 JSON
  result = await jfetch('/api/nope', {});
  assert.equal(result.status, 404);
  assert.equal(result.data.ok, false);
});

test('持久化恢复：换作品时清空上一作品的批次状态与进度', async (t) => {
  const PORT = await getFreePort();
  const BASE = `http://127.0.0.1:${PORT}`;
  const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fq-server-restore-'));

  fs.writeFileSync(path.join(DATA_DIR, 'settings.json'), JSON.stringify({ book: { id: '11111111111', name: '旧书' } }));
  fs.writeFileSync(path.join(DATA_DIR, 'chapters.json'), JSON.stringify({
    batchId: 'b1',
    bookId: '11111111111',
    bookName: '旧书',
    sourceName: 't',
    loadedAt: 1,
    chapters: [
      { index: 0, num: 1, title: '旧章标题', volume: null, content: '内容', chars: 2, source: 's', issues: [] },
      { index: 1, num: 2, title: '旧章标题二', volume: null, content: '内容二', chars: 3, source: 's', issues: [] },
    ],
  }));
  fs.writeFileSync(path.join(DATA_DIR, 'batch-state.json'), JSON.stringify({
    batchId: 'b1',
    bookId: '11111111111',
    statuses: { 0: { status: 'ok', error: '' }, 1: { status: 'failed', error: 'x' } },
    selection: {},
    lastOptions: {
      mode: 'publish',
      useAi: false,
      skipDone: true,
      delayMin: 3,
      delayMax: 6,
      maxRetries: 1,
      schedule: { startDate: '', startTime: '', intervalHours: 8 },
    },
    updatedAt: 1,
  }));
  fs.writeFileSync(path.join(DATA_DIR, 'ledger.json'), JSON.stringify({
    '11111111111': { '1|旧章标题': { title: '旧章标题', num: 1, time: 1, mode: 'publish' } },
  }));

  const { child, output } = startServer(PORT, DATA_DIR);
  t.after(async () => {
    try { child.kill(); } catch (_) { /* ignore */ }
    await sleep(600);
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  });
  const ready = await waitReady(BASE);
  assert.equal(ready, true, `服务未能启动：\n${output.text}`);

  let response = await fetch(`${BASE}/api/state`);
  let state = (await response.json()).state;
  assert.equal(state.book.id, '11111111111');
  assert.equal(state.chapters[0].status, 'ok');
  assert.equal(state.chapters[1].status, 'failed');
  assert.equal(state.chapters[0].ledgerDone, true);
  assert.equal(state.batch.mode, 'publish');
  assert.equal(state.canResume, true);

  response = await fetch(`${BASE}/api/book/select`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bookId: '22222222222', name: '新书' }),
  });
  state = (await response.json()).state;
  assert.equal(response.status, 200);
  assert.equal(state.book.id, '22222222222');
  assert.equal(state.batch.mode, null);
  assert.equal(state.canResume, false);
  assert.equal(state.chapters[0].status, 'pending');
  assert.equal(state.chapters[1].status, 'pending');
  assert.equal(state.chapters[0].ledgerDone, false);

  const batchFile = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'batch-state.json'), 'utf8'));
  assert.equal(batchFile.statuses[0].status, 'pending');
  assert.equal(batchFile.lastOptions, null);
});

test('持久化恢复：batch-state.json 与当前作品 bookId 不一致时不恢复旧进度', async (t) => {
  const PORT = await getFreePort();
  const BASE = `http://127.0.0.1:${PORT}`;
  const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fq-server-mismatch-'));

  fs.writeFileSync(path.join(DATA_DIR, 'settings.json'), JSON.stringify({ book: { id: '22222222222', name: '新书' } }));
  fs.writeFileSync(path.join(DATA_DIR, 'chapters.json'), JSON.stringify({
    batchId: 'b1',
    bookId: '22222222222',
    bookName: '新书',
    sourceName: 't',
    loadedAt: 1,
    chapters: [
      { index: 0, num: 1, title: '第一章', volume: null, content: '内容', chars: 2, source: 's', issues: [] },
    ],
  }));
  fs.writeFileSync(path.join(DATA_DIR, 'batch-state.json'), JSON.stringify({
    batchId: 'b1',
    bookId: '11111111111',
    statuses: { 0: { status: 'ok', error: '' } },
    selection: { 0: false },
    lastOptions: {
      mode: 'publish',
      useAi: false,
      skipDone: true,
      delayMin: 3,
      delayMax: 6,
      maxRetries: 1,
      schedule: { startDate: '', startTime: '', intervalHours: 8 },
    },
    updatedAt: 1,
  }));

  const { child, output } = startServer(PORT, DATA_DIR);
  t.after(async () => {
    try { child.kill(); } catch (_) { /* ignore */ }
    await sleep(600);
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  });
  const ready = await waitReady(BASE);
  assert.equal(ready, true, `服务未能启动：\n${output.text}`);

  const state = (await (await fetch(`${BASE}/api/state`)).json()).state;
  assert.equal(state.book.id, '22222222222');
  assert.equal(state.chapters[0].status, 'pending');
  assert.equal(state.chapters[0].selected, true);
  assert.equal(state.batch.mode, null);
  assert.equal(state.canResume, false);
});

test('FQ_EXIT_ON_STDIN_EOF=1 时关闭 stdin 优雅退出', async () => {
  const PORT = await getFreePort();
  const BASE = `http://127.0.0.1:${PORT}`;
  const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fq-server-eof-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, FQ_DATA_DIR: DATA_DIR, PORT: String(PORT), NO_OPEN: '1', FQ_EXIT_ON_STDIN_EOF: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  try {
    const ready = await waitReady(BASE);
    assert.equal(ready, true, '服务未能启动');
    const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
    child.stdin.end();
    const code = await Promise.race([
      exited,
      sleep(3000).then(() => 'timeout'),
    ]);
    assert.equal(code, 0);
  } finally {
    try { child.kill(); } catch (_) { /* ignore */ }
    await sleep(200);
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
});

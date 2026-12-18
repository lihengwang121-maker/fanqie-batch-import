'use strict';

/**
 * 页面内探测函数在真实 Chrome 里的行为验证（使用本地构造的 HTML 夹具）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const probes = require('../src/automation/page-probes');

const FIXTURE = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  .hidden { display: none; }
</style></head><body>
  <div class="hdr">正文字数：<span>1,234</span></div>
  <input placeholder="请输入标题" value="">
  <input class="serial-input" value="">
  <div class="ProseMirror" contenteditable="true"><p>正文里写着 正文字数 9999 和 隐藏内容</p></div>
  <div class="serial-editor-tip">章节序号只能填写数字</div>
  <button>存草稿</button>
  <button class="auto-editor-next">下一步</button>
  <div class="arco-message-content">操作过于频繁，请稍后再试</div>
  <div class="arco-message-content hidden">隐藏的提示</div>
  <div class="arco-notification-content">系统公告：周末活动</div>
  <div id="aiBox">是否使用AI
    <label><input type="radio" name="ai" value="0" checked>否</label>
    <label><input type="radio" name="ai" value="1">是</label>
  </div>
  <div class="arco-modal" style="display:block">
    <span>定时发布</span>
    <button role="switch" aria-checked="false" onclick="this.setAttribute('aria-checked','true')">switch</button>
  </div>
  <div class="arco-radio" id="basicDetect" onclick="window.__picked=true">仅基础检测</div>
  <div class="book-card">
    <div class="book-title">我的测试小说</div>
    <a href="/main/writer/chapter-manage/7123456789012345678?type=1">章节管理</a>
    <span>连载中 · 已签约</span><span>12 章 · 3.5 万字</span><span>更新时间 2026-12-18 10:00</span>
  </div>
</body></html>`;

test('页面内探测函数在真实 Chrome 中的行为', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(async () => { await browser.close(); });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.setContent(FIXTURE, { waitUntil: 'domcontentloaded' });

  // 字数读取：只认编辑器外的“正文字数”，不误读正文里的“正文字数 9999”
  assert.equal(await page.evaluate(probes.probeBodyCount), 1234);

  // toast：只取可见的
  const toasts = await page.evaluate(probes.probeToasts);
  assert.deepEqual(toasts.messages, ['操作过于频繁，请稍后再试']);
  assert.deepEqual(toasts.notifications, ['系统公告：周末活动']);

  // 页面文字：不含编辑器正文与隐藏节点
  const pageText = await page.evaluate(probes.probePageText);
  assert.ok(pageText.includes('操作过于频繁'));
  assert.ok(pageText.includes('系统公告'));
  assert.ok(!pageText.includes('隐藏内容'));
  assert.ok(!pageText.includes('隐藏的提示'));

  // 编辑器提示
  const hints = await page.evaluate(probes.probeEditorHints);
  assert.deepEqual(hints, ['章节序号只能填写数字']);

  // 填写标题 / 章节序号 / 模拟粘贴正文
  await page.evaluate(() => {
    window.__pasted = null;
    document.querySelector('.ProseMirror').addEventListener('paste', (event) => {
      window.__pasted = event.clipboardData.getData('text/plain');
      event.preventDefault();
    });
  });
  const fillResult = await page.evaluate(probes.pasteChapterIntoEditor, {
    numStr: '7',
    title: '新的标题',
    text: '第一段\n第二段',
  });
  assert.equal(fillResult.ok, true);
  assert.equal(fillResult.titleValue, '新的标题');
  assert.equal(fillResult.serialValue, '7');
  assert.equal(await page.evaluate(() => window.__pasted), '第一段\n第二段');
  assert.deepEqual(await page.evaluate(probes.probeMetaInputs), { title: '新的标题', serial: '7' });

  // 只改标题 / 序号（不重复粘贴）
  const metaResult = await page.evaluate(probes.writeMetaFields, {
    numStr: '8',
    title: '改后的标题',
  });
  assert.equal(metaResult.ok, true);
  assert.deepEqual(await page.evaluate(probes.probeMetaInputs), { title: '改后的标题', serial: '8' });

  // AI 选项
  const aiClicked = await page.evaluate(probes.pickAiDeclaration, '是');
  assert.equal(aiClicked, true);
  assert.equal(await page.evaluate(() => document.querySelector('input[name="ai"][value="1"]').checked), true);

  // 定时发布开关
  const switched = await page.evaluate(probes.toggleTimedPublish);
  assert.equal(switched, 'ok');
  assert.equal(
    await page.evaluate(() => document.querySelector('button[role="switch"]').getAttribute('aria-checked')),
    'true',
  );

  // 按文本点击
  assert.equal(await page.evaluate(probes.clickTextExact, '仅基础检测'), true);
  assert.equal(await page.evaluate(() => window.__picked), true);

  // 作品卡片提取
  const books = await page.evaluate(probes.scanBookList);
  assert.equal(books.length, 1);
  assert.equal(books[0].bookId, '7123456789012345678');
  assert.equal(books[0].name, '我的测试小说');
  assert.equal(books[0].chapters, '12');
  assert.equal(books[0].words, '3.5万');

  // 段落 HTML 注入兜底
  await page.evaluate(probes.replaceEditorHtml, '甲<乙\n第二段');
  const html = await page.evaluate(() => document.querySelector('.ProseMirror').innerHTML);
  assert.ok(html.includes('<p>甲&lt;乙</p>'));
  assert.ok(html.includes('<p>第二段</p>'));

  // 作品管理首页登录态探测
  const homeState = await page.evaluate(probes.probeWriterHomeState);
  assert.equal(typeof homeState.login, 'boolean');
  assert.equal(homeState.links, 1);
});

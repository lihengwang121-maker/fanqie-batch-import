'use strict';

/**
 * 新建章节编辑器操作：打开、清空残留、写入标题/序号/正文、保存草稿。
 */

const { URLS, NOTICE_PATTERNS } = require('./selectors');
const { SessionExpiredError } = require('./errors');
const { sleep, firstLine } = require('./chrome-session');
const { normalizeBody, countBodyChars } = require('../shared/text');
const { draftIdFromUrl } = require('../domain/platform');
const probes = require('./page-probes');
const {
  clickButtonExact,
  readToasts,
  readPageCopy,
  assertNoBlockingNotices,
} = require('./ui-actions');

class ChapterEditor {
  constructor({ session, log } = {}) {
    this.session = session;
    this.log = typeof log === 'function' ? log : () => {};
  }

  async dismissOverlays(page, preferredDraftAction = '放弃') {
    await sleep(300);
    const copy = await readPageCopy(page);
    if (copy.includes('是否继续编辑')) {
      if (await clickButtonExact(page, preferredDraftAction)) await sleep(700);
    }
    try {
      await page.evaluate(() => {
        const tour = document.getElementById('___reactour');
        if (tour) tour.remove();
        for (const mask of document.querySelectorAll('[class*="reactour"]')) {
          if (mask && mask.style && (mask.style.position === 'fixed' || mask.style.position === 'absolute')) {
            mask.remove();
          }
        }
      });
    } catch (_) {
      // 导览节点可能不存在
    }
    if (await clickButtonExact(page, '我知道了')) await sleep(400);
  }

  async waitForEditorReady(page, preferredDraftAction = '放弃') {
    try {
      await page.waitForSelector('.ProseMirror', { timeout: 20000 });
      await page.waitForSelector('input[placeholder="请输入标题"]', { timeout: 12000 });
    } catch (error) {
      if (/\/login\b/i.test(page.url())) {
        throw new SessionExpiredError('登录已过期，请在浏览器中重新登录');
      }
      const bodyText = await page.evaluate(() => (document.body && document.body.innerText) || '').catch(() => '');
      if (/扫码登录|验证码登录|请先登录/.test(bodyText)) {
        throw new SessionExpiredError('登录已过期或未登录，请先登录');
      }
      throw new Error('编辑器页面加载超时（未出现标题输入框或正文编辑器，页面可能改版）');
    }
    await sleep(500);
    await this.dismissOverlays(page, preferredDraftAction);
  }

  async openComposer(bookId) {
    const page = await this.session.ensurePage();
    await page.bringToFront().catch(() => {});
    try {
      await page.goto(URLS.newChapter(bookId), { waitUntil: 'domcontentloaded', timeout: 45000 });
    } catch (error) {
      if (!page.url().includes('/publish/')) {
        throw new Error('打开新建章节页失败：' + firstLine(error));
      }
    }
    await sleep(300);
    if (/\/login\b/i.test(page.url())) {
      throw new SessionExpiredError('登录已过期，请在浏览器中重新登录');
    }
    await this.waitForEditorReady(page, '放弃');
    return page;
  }

  async readBodyCount(page) {
    try {
      return await page.evaluate(probes.probeBodyCount);
    } catch (_) {
      return 0;
    }
  }

  async waitForStableCount(page, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let count = 0;
    while (Date.now() < deadline) {
      count = await this.readBodyCount(page);
      if (count > 0) {
        await sleep(350);
        const settled = await this.readBodyCount(page);
        return settled > 0 ? settled : count;
      }
      await sleep(250);
    }
    return count;
  }

  async clearBody(page) {
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await page.evaluate(() => {
        const editor = document.querySelector('.ProseMirror');
        if (editor) editor.focus();
      }).catch(() => {});
      await page.keyboard.press(`${modifier}+A`);
      await sleep(150);
      await page.keyboard.press('Delete');
      await sleep(500);
      if (await this.readBodyCount(page) === 0) return;
      await clickButtonExact(page, '我知道了');
      await sleep(300);
    }
    throw new Error('无法清空编辑器里的残留内容');
  }

  /**
   * 写入标题、章节序号与正文，并回读校验。
   * 正文写入顺序：合成粘贴事件 → 键盘 insertText → 段落 HTML 注入。
   */
  async fill(page, chapter) {
    const title = String(chapter.title || '').trim();
    const numStr = chapter.num !== null && chapter.num !== undefined ? String(chapter.num) : '';
    const plain = normalizeBody(chapter.content || '');
    const expected = countBodyChars(plain);
    if (!plain) throw new Error('章节正文为空，无法填写');
    await sleep(250);

    let count = await this.readBodyCount(page);
    if (count > 0) {
      await this.clearBody(page);
      count = await this.readBodyCount(page);
      if (count > 0) throw new Error(`编辑器残留旧内容未清空（正文字数 ${count}）`);
    }

    const firstAttempt = await page.evaluate(probes.pasteChapterIntoEditor, {
      numStr,
      title,
      text: plain,
    });
    if (firstAttempt && firstAttempt.error) {
      throw new Error('填写失败：' + firstAttempt.error);
    }
    count = await this.waitForStableCount(page, 6000);

    if (count === 0) {
      this.log('warn', '  粘贴事件未生效，尝试备用输入方式（insertText）…');
      await page.locator('.ProseMirror').click({ timeout: 2500 }).catch(() => {});
      await page.keyboard.insertText(plain).catch(() => {});
      count = await this.waitForStableCount(page, 5000);
    }

    if (count === 0) {
      this.log('warn', '  insertText 仍未生效，尝试第三种填入方式（段落 HTML）…');
      await page.evaluate(probes.replaceEditorHtml, plain).catch(() => {});
      count = await this.waitForStableCount(page, 5000);
    }

    if (count === 0) {
      throw new Error('正文未能填入编辑器（正文字数仍为 0，页面可能改版）');
    }

    const upperBound = Math.floor(expected * 1.5) + 100;
    if (count > upperBound) {
      throw new Error(`正文字数异常（读到 ${count}，预期约 ${expected}），疑似旧内容未清空被拼接`);
    }
    if (expected >= 300 && count < expected * 0.35) {
      await sleep(1200);
      const reread = await this.readBodyCount(page);
      if (reread > count) count = reread;
    }
    if (expected >= 300 && count < expected * 0.35) {
      throw new Error(`正文字数明显偏少（读到 ${count}，预期约 ${expected}），正文可能未完整填入`);
    }

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const values = await page.evaluate(probes.probeMetaInputs);
      const titleOk = values.title !== null && String(values.title).trim() === title;
      const serialOk = !numStr || (values.serial !== null && String(values.serial).trim() === numStr);
      if (titleOk && serialOk) break;

      await page.evaluate(probes.writeMetaFields, { numStr, title });
      await sleep(350);
      if (attempt === 3) {
        const last = await page.evaluate(probes.probeMetaInputs);
        if (numStr && (last.serial === null || String(last.serial).trim() !== numStr)) {
          throw new Error(`章节序号写入失败（读到 ${JSON.stringify(last.serial)}，应为 ${numStr}）`);
        }
        if (last.title === null || String(last.title).trim() !== title) {
          throw new Error(`章节标题写入失败（读到 ${JSON.stringify(last.title)}，应为 ${JSON.stringify(title)}）`);
        }
      }
    }
    await sleep(400);
    return { wordCount: count, expected };
  }

  /**
   * 点击一次「存草稿」并等待确认。未确认时抛出带 draftUnconfirmed 标记的错误（不自动重试）。
   */
  async saveDraft(page) {
    await sleep(300);
    const buttons = page.locator('button:visible').filter({ hasText: '存草稿' });
    if (!(await buttons.count())) throw new Error('未找到「存草稿」按钮');

    const startedAt = Date.now();
    await buttons.first().click({ timeout: 8000 });

    let sawSavedText = false;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      await sleep(300);
      const toasts = await readToasts(page);
      assertNoBlockingNotices(toasts);
      for (const text of toasts.messages || []) {
        if (NOTICE_PATTERNS.editorValidation.test(text) || NOTICE_PATTERNS.error.test(text)) {
          throw new Error('存草稿失败，页面提示：' + text);
        }
      }

      const draftId = draftIdFromUrl(page.url());
      if (draftId) {
        const settleDeadline = Date.now() + 3000;
        while (Date.now() < settleDeadline) {
          await sleep(300);
          const lateToasts = await readToasts(page);
          assertNoBlockingNotices(lateToasts);
          for (const text of lateToasts.messages || []) {
            if (NOTICE_PATTERNS.editorValidation.test(text) || NOTICE_PATTERNS.error.test(text)) {
              throw new Error('存草稿失败，页面提示：' + text);
            }
          }
          const copy = await readPageCopy(page);
          if (/已保存/.test(copy)) break;
        }
        await sleep(300);
        return { draftId, sawSavedText: true };
      }

      if (!sawSavedText) {
        const copy = await readPageCopy(page);
        if (/已保存/.test(copy)) sawSavedText = true;
      }
      if (sawSavedText && Date.now() - startedAt > 4000) {
        return { draftId: null, sawSavedText: true };
      }
    }

    if (sawSavedText) return { draftId: null, sawSavedText: true };

    const error = new Error(
      '存草稿未获得确认（未检测到草稿ID或“已保存”提示）；为避免产生重复草稿已跳过自动重试，请到草稿箱核对',
    );
    error.draftUnconfirmed = true;
    throw error;
  }

  /**
   * 草稿模式单章流程。每章只保存一次，避免同一章生成两份草稿。
   */
  async draftChapter(bookId, chapter, { log } = {}) {
    const say = typeof log === 'function' ? log : () => {};
    const page = await this.openComposer(bookId);
    await this.fill(page, chapter);
    const result = await this.saveDraft(page);
    say(
      'info',
      `    已存草稿${result.draftId ? ` · 草稿ID ${result.draftId}` : '（未读到草稿ID）'}`,
    );
    return { draftId: result.draftId || null };
  }
}

module.exports = { ChapterEditor };

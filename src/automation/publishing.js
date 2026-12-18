'use strict';

/**
 * 发布设置流程：逐步处理平台弹窗 → 发布设置 / AI 声明 / 定时时间 → 提交并判定结果。
 */

const { NOTICE_PATTERNS } = require('./selectors');
const { DailyQuotaError } = require('./errors');
const { sleep } = require('./chrome-session');
const probes = require('./page-probes');
const {
  clickButtonExact,
  clickButtonContaining,
  readToasts,
  readPageCopy,
  assertNoBlockingNotices,
} = require('./ui-actions');

class PublishingFlow {
  constructor({ session, editor, log } = {}) {
    this.session = session;
    this.editor = editor;
    this.log = typeof log === 'function' ? log : () => {};
  }

  async clickNextStep(page) {
    const primary = page.locator('button.auto-editor-next:visible');
    try {
      if (await primary.count()) {
        await primary.first().click({ timeout: 6000 });
        return true;
      }
    } catch (_) {
      // 继续尝试按文案查找
    }
    const byLabel = page.locator('button:visible').filter({ hasText: /^\s*下一步\s*$/ });
    try {
      if (await byLabel.count()) {
        await byLabel.first().click({ timeout: 6000 });
        return true;
      }
    } catch (_) {
      // 没有可点击的下一步
    }
    return false;
  }

  async applyAiDecision(page, target, copy) {
    let clicked = false;
    for (let attempt = 0; attempt < 3 && !clicked; attempt += 1) {
      clicked = await page.evaluate(probes.pickAiDeclaration, target).catch(() => false);
      if (!clicked) await sleep(300);
    }
    if (!clicked) {
      if (copy.includes('是否使用AI')) {
        throw new Error('未找到发布设置中的「是否使用AI」选项');
      }
      this.log('warn', '  未检测到「是否使用AI」选项（可能平台已改版或本页无此问题）');
    } else {
      await sleep(400);
    }
  }

  async advanceToPublishSettings(page, { useAi = false } = {}) {
    const target = useAi ? '是' : '否';

    for (let round = 0; round < 20; round += 1) {
      const toasts = await readToasts(page);
      assertNoBlockingNotices(toasts);
      let copy = await readPageCopy(page);

      if (copy.includes('发布设置')) {
        for (let waitRound = 0; waitRound < 8; waitRound += 1) {
          const confirmVisible = await page.locator('button:visible')
            .filter({ hasText: /^\s*(确认发布|确认提交)\s*$/ })
            .count()
            .catch(() => 0);
          if (copy.includes('是否使用AI') || confirmVisible) break;
          await sleep(250);
          copy = await readPageCopy(page);
        }
        await this.applyAiDecision(page, target, copy);
        await sleep(400);
        return;
      }

      const hints = await page.evaluate(probes.probeEditorHints).catch(() => []);
      for (const hint of hints || []) {
        if (NOTICE_PATTERNS.editorValidation.test(hint)) {
          throw new Error('章节字段校验未通过，编辑器提示：' + hint);
        }
      }

      if (copy.includes('是否继续编辑')) {
        if (await clickButtonExact(page, '继续编辑')) {
          await sleep(500);
          continue;
        }
      }
      if (copy.includes('错别字未修改') || copy.includes('是否确定提交')) {
        if (await clickButtonExact(page, '提交')) {
          await sleep(800);
          continue;
        }
      }
      if (copy.includes('是否进行内容风险检测')) {
        if (await clickButtonExact(page, '取消')) {
          await sleep(800);
          continue;
        }
      }
      if (copy.includes('内容检测方式')) {
        const picked = await page.evaluate(probes.clickTextExact, '仅基础检测').catch(() => false);
        if (picked) {
          await sleep(500);
          for (const label of ['确定', '确认']) {
            if (await clickButtonExact(page, label)) break;
          }
          await sleep(800);
          continue;
        }
      }
      if (copy.includes('我知道了')) {
        if (await clickButtonExact(page, '我知道了')) {
          await sleep(500);
          continue;
        }
      }
      if (await clickButtonContaining(page, '忽略全部')) {
        await sleep(700);
        continue;
      }
      if (await this.clickNextStep(page)) {
        await sleep(1200);
        continue;
      }
      await sleep(600);
    }

    throw new Error('未能进入「发布设置」（可能被未知弹窗拦住或页面已改版）');
  }

  async configureSchedule(page, slot) {
    const switched = await page.evaluate(probes.toggleTimedPublish).catch(() => 'not_found');
    if (switched === 'not_found') {
      throw new Error('未找到「定时发布」开关（页面可能改版）');
    }
    await sleep(400);

    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    const fields = [
      ['请选择日期', slot.date, '日期'],
      ['请选择时间', slot.time, '时间'],
    ];

    for (const [placeholder, expected, label] of fields) {
      const input = page.locator(`input[placeholder="${placeholder}"]`).first();
      try {
        await input.waitFor({ state: 'visible', timeout: 8000 });
      } catch (_) {
        throw new Error(`未找到定时发布${label}输入框（占位符：${placeholder}）`);
      }

      let actual = '';
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await input.click({ timeout: 5000 });
        await sleep(300);
        await page.keyboard.press(`${modifier}+A`);
        await page.keyboard.type(expected, { delay: 40 });
        await page.keyboard.press('Enter');
        await sleep(500);
        actual = (await input.inputValue().catch(() => '')).trim();
        if (actual.startsWith(expected)) break;
      }
      if (!actual.startsWith(expected)) {
        throw new Error(`定时发布${label}未能填入（期望 ${expected}，输入框为 ${JSON.stringify(actual)}）`);
      }
    }
    await sleep(300);
  }

  async submit(page) {
    assertNoBlockingNotices(await readToasts(page));

    const confirmButtons = page.locator('button:visible')
      .filter({ hasText: /^\s*(确认发布|确认提交)\s*$/ });
    if (!(await confirmButtons.count())) {
      const error = new Error('未找到「确认发布 / 确认提交」按钮');
      error.beforeSubmit = true;
      throw error;
    }
    const confirmButton = confirmButtons.first();

    let verdict = null;
    const pendingBodies = [];
    const seenMessages = [];

    const onResponse = (response) => {
      const url = response.url();
      if (!/publish_article|modify_timer/.test(url)) return;
      if (response.request().method() !== 'POST') return;
      const bodyTask = response.text().then((body) => {
        let json = null;
        try {
          json = JSON.parse(body);
        } catch (_) {
          return;
        }
        if (!json || json.code === undefined) return;
        const code = json.code;
        const message = String(json.message || json.msg || '').trim();
        if (!verdict) {
          if (code === 0 || code === '0') verdict = { kind: 'success', message };
          else if (NOTICE_PATTERNS.quota.test(message)) verdict = { kind: 'quota', message };
          else verdict = { kind: 'fail', message: message || `接口 code=${code}` };
        }
      }).catch(() => {});
      pendingBodies.push(bodyTask);
    };

    const verdictOrThrow = () => {
      if (!verdict) return false;
      if (verdict.kind === 'success') return true;
      if (verdict.kind === 'quota') throw new DailyQuotaError('已达发布字数上限：' + verdict.message);
      throw new Error('发布失败，接口返回：' + (verdict.message || '未知错误'));
    };

    page.on('response', onResponse);
    try {
      await confirmButton.click({ timeout: 8000 });
      const deadline = Date.now() + 60000;
      let lastActivity = Date.now();
      let reclicks = 0;
      let goneSince = 0;

      while (Date.now() < deadline) {
        await sleep(250);
        const toasts = await readToasts(page);
        for (const text of [...(toasts.messages || []), ...(toasts.notifications || [])]) {
          if (!seenMessages.includes(text)) seenMessages.push(text);
        }
        assertNoBlockingNotices(toasts);
        if (verdictOrThrow()) return { ok: true, via: 'api' };

        if (page.url().includes('/chapter-manage')) {
          await sleep(600);
          await Promise.allSettled(pendingBodies);
          assertNoBlockingNotices(await readToasts(page));
          verdictOrThrow();
          return { ok: true, via: 'url' };
        }

        const count = await confirmButtons.count().catch(() => 0);
        if (!count) {
          if (!goneSince) goneSince = Date.now();
          if (Date.now() - goneSince > 8000) {
            verdictOrThrow();
            throw new Error('提交按钮已消失，但未收到接口成功确认，也未返回章节管理页（提交结果未知）');
          }
        } else {
          goneSince = 0;
          if ((toasts.messages || []).length) {
            lastActivity = Date.now();
          } else if (Date.now() - lastActivity > 6000 && reclicks < 2 && deadline - Date.now() > 8000) {
            reclicks += 1;
            lastActivity = Date.now();
            this.log('warn', '  确认按钮仍在且无页面提示，重新点击一次…');
            await confirmButton.click({ timeout: 6000 }).catch(() => {});
          }
        }
      }

      const extra = seenMessages.length
        ? `；页面提示：${seenMessages.join('；')}`
        : '；期间无页面提示';
      throw new Error('等待发布结果超时（确认按钮未消失）' + extra);
    } finally {
      page.removeListener('response', onResponse);
    }
  }

  async publishChapter(bookId, chapter, { mode = 'publish', slot = null, useAi = false, log } = {}) {
    const say = typeof log === 'function' ? log : () => {};
    let stage = 'prepare';
    try {
      const page = await this.editor.openComposer(bookId);
      await this.editor.fill(page, chapter);

      stage = 'settings';
      await this.advanceToPublishSettings(page, { useAi });
      if (mode === 'schedule') {
        if (!slot) throw new Error('缺少定时发布时间');
        await this.configureSchedule(page, slot);
        say('info', `    发布设置：定时发布 ${slot.date} ${slot.time} · AI=${useAi ? '是' : '否'}`);
      } else {
        say('info', `    发布设置：立即发布 · AI=${useAi ? '是' : '否'}`);
      }

      stage = 'submitting';
      try {
        await this.submit(page);
      } catch (error) {
        if (error && error.beforeSubmit) error.stage = 'settings';
        throw error;
      }
      return { ok: true };
    } catch (error) {
      if (error && !error.stage) error.stage = stage;
      throw error;
    }
  }

  /** 试填：只写编辑器供人工检查，不保存不发布。 */
  async testFill(bookId, chapter) {
    const page = await this.editor.openComposer(bookId);
    const result = await this.editor.fill(page, chapter);
    return { wordCount: result.wordCount, expected: result.expected, url: page.url() };
  }
}

module.exports = { PublishingFlow };

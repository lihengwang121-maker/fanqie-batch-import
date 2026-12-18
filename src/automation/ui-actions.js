'use strict';

/**
 * 页面级通用动作：按按钮文案点击、读取消息、把平台提示归类为业务异常。
 */

const { NOTICE_PATTERNS } = require('./selectors');
const { DailyQuotaError, SecurityCheckError } = require('./errors');
const { probeToasts, probePageText } = require('./page-probes');

function escapeForRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function clickButtonExact(page, label) {
  const matcher = new RegExp(`^\\s*${escapeForRegExp(label)}\\s*$`);
  const buttons = page.locator('button:visible').filter({ hasText: matcher });
  try {
    if (await buttons.count()) {
      await buttons.first().click({ timeout: 4000 });
      return true;
    }
  } catch (_) {
    // 点击失败时由调用方决定后续动作
  }
  return false;
}

async function clickButtonContaining(page, label) {
  const buttons = page.locator('button:visible').filter({ hasText: label });
  try {
    if (await buttons.count()) {
      await buttons.first().click({ timeout: 4000 });
      return true;
    }
  } catch (_) {
    // 同上
  }
  return false;
}

async function readToasts(page) {
  try {
    const result = await page.evaluate(probeToasts);
    return result || { messages: [], notifications: [] };
  } catch (_) {
    return { messages: [], notifications: [] };
  }
}

async function readPageCopy(page) {
  try {
    return await page.evaluate(probePageText);
  } catch (_) {
    return '';
  }
}

/**
 * 检查平台消息：
 *  - 任何消息/通知里出现安全验证、操作频繁等 → SecurityCheckError
 *  - 任何消息/通知里出现每日/每月上限 → DailyQuotaError
 *  - 轻提示里出现一般错误 → Error
 */
function assertNoBlockingNotices(toasts, { genericErrors = true } = {}) {
  const messages = (toasts && toasts.messages) || [];
  const notifications = (toasts && toasts.notifications) || [];

  for (const text of [...messages, ...notifications]) {
    if (NOTICE_PATTERNS.security.test(text)) {
      throw new SecurityCheckError('检测到平台安全验证或风控提示：' + text);
    }
    if (NOTICE_PATTERNS.quota.test(text)) {
      throw new DailyQuotaError('已达发布字数上限：' + text);
    }
  }
  if (!genericErrors) return;
  for (const text of messages) {
    if (NOTICE_PATTERNS.error.test(text)) {
      throw new Error('页面提示：' + text);
    }
  }
}

module.exports = {
  escapeForRegExp,
  clickButtonExact,
  clickButtonContaining,
  readToasts,
  readPageCopy,
  assertNoBlockingNotices,
};

'use strict';

/**
 * 自动化错误类型与重试判定。
 */

class DailyQuotaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DailyQuotaError';
    this.dailyLimit = true;
  }
}

class SecurityCheckError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SecurityCheckError';
    this.risk = true;
  }
}

class SessionExpiredError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SessionExpiredError';
    this.login = true;
  }
}

const HARD_STOP_PATTERN = /重复|频繁|审核不通过|违规|敏感/;

/**
 * 只有「提交前」的可恢复错误才值得自动重试。
 * 触发过上限 / 安全验证 / 登录失效 / 草稿保存未确认 / 平台明确拒绝的错误一律不重试。
 */
function canRetryError(error) {
  if (!error) return false;
  if (error.dailyLimit || error.risk || error.login || error.draftUnconfirmed) return false;
  return !HARD_STOP_PATTERN.test(String(error.message || error));
}

module.exports = {
  DailyQuotaError,
  SecurityCheckError,
  SessionExpiredError,
  canRetryError,
};

'use strict';

/**
 * Chrome 会话管理：独立持久化配置目录启动本机 Chrome，维护当前工作页面，支持关闭回调。
 */

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { URLS } = require('./selectors');
const { SessionExpiredError } = require('./errors');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function firstLine(error) {
  return String((error && error.message) || error || '').split('\n')[0];
}

class ChromeSession {
  constructor({ dataDir, log, onClosed } = {}) {
    const baseDir = dataDir || path.join(__dirname, '..', '..', 'data');
    this.profileDir = path.join(baseDir, 'chrome-profile');
    this.log = typeof log === 'function' ? log : () => {};
    this.onClosed = typeof onClosed === 'function' ? onClosed : () => {};
    this.context = null;
    this.currentPage = null;
    this.launching = null;
    this.watchedPages = new WeakSet();
  }

  isRunning() {
    return Boolean(this.context);
  }

  async launch() {
    if (this.isRunning()) {
      await this.ensurePage();
      return;
    }
    if (this.launching) return this.launching;

    this.launching = (async () => {
      fs.mkdirSync(this.profileDir, { recursive: true });
      this.log('info', '正在启动 Chrome 浏览器（独立配置目录，首次使用需要登录）…');

      let context;
      try {
        context = await chromium.launchPersistentContext(this.profileDir, {
          channel: 'chrome',
          headless: false,
          viewport: null,
          locale: 'zh-CN',
          args: ['--start-maximized', '--no-first-run', '--no-default-browser-check'],
        });
      } catch (error) {
        const message = String((error && error.message) || error);
        if (/ProcessSingleton|profile|user data directory|正在使用|in use/i.test(message)) {
          throw new Error('无法启动浏览器：浏览器配置目录可能被占用（请关闭之前由本工具打开的 Chrome 窗口后重试）');
        }
        throw new Error('无法启动 Chrome 浏览器：' + firstLine(message));
      }

      this.context = context;
      context.setDefaultTimeout(15000);
      context.setDefaultNavigationTimeout(45000);
      context.on('close', () => {
        const wasRunning = Boolean(this.context);
        this.context = null;
        this.currentPage = null;
        if (wasRunning) {
          this.log('info', '浏览器已被关闭');
          try {
            this.onClosed();
          } catch (_) {
            // 忽略回调异常
          }
        }
      });

      const firstOpen = context.pages()[0] || (await context.newPage());
      this.watch(firstOpen);
      this.currentPage = firstOpen;
      try {
        await firstOpen.goto(URLS.writerHome, { waitUntil: 'domcontentloaded', timeout: 45000 });
      } catch (error) {
        this.log('warn', '打开作家后台页面失败：' + firstLine(error));
      }
      this.log('info', '浏览器已打开，请在浏览器窗口中登录番茄作家后台（扫码或手机号验证码）');
    })().finally(() => {
      this.launching = null;
    });

    return this.launching;
  }

  async close() {
    try {
      if (this.launching) await this.launching.catch(() => {});
    } catch (_) {
      // 忽略
    }
    const context = this.context;
    this.context = null;
    this.currentPage = null;
    if (context) {
      try {
        await context.close();
      } catch (_) {
        // 忽略
      }
      this.log('info', '浏览器已关闭');
    }
  }

  watch(page) {
    if (!page || this.watchedPages.has(page)) return;
    this.watchedPages.add(page);
    page.on('close', () => {
      if (this.currentPage === page) this.currentPage = null;
    });
  }

  async ensurePage() {
    if (!this.context) {
      throw new SessionExpiredError('浏览器未启动，请先点击「打开浏览器并登录」');
    }
    if (!this.currentPage || this.currentPage.isClosed()) {
      const openPages = this.context.pages().filter((page) => !page.isClosed());
      this.currentPage = openPages[0] || (await this.context.newPage());
      this.watch(this.currentPage);
    }
    return this.currentPage;
  }

  /** 打开地址并等待 DOM 就绪；导航较慢时记录警告但不立刻抛错，由调用方检查页面状态。 */
  async navigate(url, { quiet = false } = {}) {
    const page = await this.ensurePage();
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    } catch (error) {
      if (!quiet) this.log('warn', '页面导航较慢或被打断：' + firstLine(error));
    }
    await sleep(800);
    return page;
  }
}

module.exports = {
  ChromeSession,
  sleep,
  firstLine,
};

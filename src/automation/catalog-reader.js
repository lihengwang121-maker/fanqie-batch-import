'use strict';

/**
 * 作家后台数据读取：作品列表、平台章节列表（含分卷）、草稿箱列表。
 */

const { SessionExpiredError } = require('./errors');
const { URLS, DISPLAY_STATUS_LABELS } = require('./selectors');
const { parsePlatformTitle } = require('../domain/platform');
const { sleep, firstLine } = require('./chrome-session');
const {
  probeWriterHomeState,
  scanBookList,
  fetchJsonInPage,
  crawlChapterPages,
  crawlDraftPages,
  readChapterTable,
} = require('./page-probes');

function normalizeCatalogItem(raw) {
  const title = raw.title || '';
  const displayStatus = raw.display_status === undefined ? null : Number(raw.display_status);
  return {
    itemId: raw.item_id !== undefined ? raw.item_id : null,
    title,
    num: parsePlatformTitle(title),
    status: DISPLAY_STATUS_LABELS[Number(raw.display_status)] ||
      (raw.display_status === undefined ? (raw.status || '') : String(raw.display_status)),
    displayStatus,
    timerTime: Number(raw.timer_time) || 0,
    createTime: Number(raw.create_time) || 0,
    index: Number(raw.index) || 0,
    cantModifyReason: raw.cant_modify_reason || '',
    volumeId: raw.volumeId !== undefined ? raw.volumeId : null,
    volumeName: raw.volumeName || '',
    timerText: raw.timerText || '',
  };
}

class CatalogReader {
  constructor({ session, log } = {}) {
    this.session = session;
    this.log = typeof log === 'function' ? log : () => {};
  }

  async listBooks() {
    const page = await this.session.ensurePage();
    await this.session.navigate(URLS.writerHome);

    let state = null;
    const deadline = Date.now() + 15000;
    let loggedInStableTicks = 0;

    while (Date.now() < deadline) {
      state = await page.evaluate(probeWriterHomeState).catch(() => null);
      if (!state) {
        await sleep(400);
        continue;
      }
      if (state.login) return { loggedIn: false, books: [] };
      if (state.links > 0) break;
      if (state.writerNav && state.bodyLen > 40) {
        loggedInStableTicks += 1;
        if (loggedInStableTicks >= 5) break;
      }
      await sleep(400);
    }

    if (!state) throw new Error('无法读取作家后台页面');
    if (state.login) return { loggedIn: false, books: [] };
    if (state.links === 0 && !state.writerNav) return { loggedIn: false, books: [] };

    const books = await page.evaluate(scanBookList).catch(() => []);
    return { loggedIn: true, books: Array.isArray(books) ? books : [] };
  }

  async fetchChapters(bookId, { timeoutMs = 25000 } = {}) {
    const page = await this.session.ensurePage();
    const chapterUrls = [];
    const volumeUrls = [];
    const collect = (request) => {
      const url = request.url();
      if (url.includes('/api/author/chapter/chapter_list')) chapterUrls.push(url);
      else if (url.includes('/api/author/volume/volume_list')) volumeUrls.push(url);
    };
    page.on('request', collect);

    try {
      try {
        await page.goto(URLS.chapterManage(bookId), { waitUntil: 'domcontentloaded', timeout: 45000 });
      } catch (error) {
        throw new Error('打开章节管理页失败：' + firstLine(error));
      }
      await sleep(300);
      if (/\/login\b/i.test(page.url())) {
        throw new SessionExpiredError('登录已过期，请在浏览器中重新登录');
      }

      const waitStart = Date.now();
      while (Date.now() - waitStart < timeoutMs && !chapterUrls.length) await sleep(250);

      if (!chapterUrls.length) {
        const bodyText = await page.evaluate(() => (document.body && document.body.innerText) || '').catch(() => '');
        if (/扫码登录|验证码登录|请先登录/.test(bodyText)) {
          throw new SessionExpiredError('登录已过期或未登录，请先在浏览器中登录');
        }
        if (/暂无章节|暂无数据|还没有章节|快去创建|暂无作品/.test(bodyText)) {
          return { items: [], source: 'dom', volumes: [], fetchedAt: Date.now() };
        }
        const table = await page.evaluate(readChapterTable).catch(() => null);
        if (table && table.items && table.items.length) {
          this.log('warn', '未捕获到章节列表接口，已改用页面表格读取');
          return {
            items: table.items.map(normalizeCatalogItem),
            source: 'dom',
            volumes: [],
            fetchedAt: Date.now(),
          };
        }
        throw new Error('未能读取平台章节列表（页面加载超时或已改版）');
      }

      for (let i = 0; i < 6 && !volumeUrls.length; i += 1) await sleep(250);

      let volumes = [];
      const volumeUrl = volumeUrls.length ? volumeUrls[volumeUrls.length - 1] : null;
      if (volumeUrl) {
        const result = await page.evaluate(fetchJsonInPage, volumeUrl);
        if (!result.error && result.data && Array.isArray(result.data.volume_list)) {
          volumes = result.data.volume_list.slice().sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0));
        } else {
          this.log(
            'warn',
            `读取分卷列表失败（${result.error || '响应中没有 volume_list'}），将按单卷处理，可能只读到当前卷的章节`,
          );
        }
      }

      const chapterListUrl = chapterUrls[chapterUrls.length - 1];
      if (volumes.length > 1 && !/volume_id=\d*/.test(chapterListUrl)) {
        this.log('warn', '检测到多卷作品，但章节列表接口没有 volume_id 参数，只能读取当前卷');
      }

      const targets = volumes.length ? volumes : [null];
      const all = [];
      const seen = new Set();
      let apiUsable = true;

      for (const volume of targets) {
        let url = chapterListUrl;
        if (volume) url = url.replace(/volume_id=\d*/, `volume_id=${volume.volume_id}`);
        const result = await page.evaluate(crawlChapterPages, [url, 100]);
        if (result.error) {
          apiUsable = false;
          this.log('warn', `章节列表接口读取失败（${result.error}），改用页面表格读取`);
          break;
        }
        for (const item of result.items || []) {
          const key = item.item_id !== undefined
            ? String(item.item_id)
            : `${item.index}|${item.title}`;
          if (seen.has(key)) continue;
          seen.add(key);
          all.push(normalizeCatalogItem({
            ...item,
            volumeName: volume ? (volume.volume_name || '') : '',
            volumeId: volume ? volume.volume_id : null,
          }));
        }
      }

      if (!apiUsable || all.length === 0) {
        const table = await page.evaluate(readChapterTable).catch(() => null);
        if (table && table.items && table.items.length) {
          this.log('warn', '已改用页面表格读取章节列表');
          return {
            items: table.items.map(normalizeCatalogItem),
            source: 'dom',
            volumes,
            fetchedAt: Date.now(),
          };
        }
        if (!apiUsable) throw new Error('章节列表接口读取失败，页面表格也未能读取');
      }

      if (!volumes.length && all.some((item) => item.index >= 10000)) {
        this.log('warn', '章节 index 带卷偏移但未取得分卷列表：可能只读取到部分卷的章节，查重/对账请留意');
      }
      this.log('info', `已读取平台章节列表：${all.length} 章${volumes.length > 1 ? `（${volumes.length} 卷）` : ''}`);
      return { items: all, source: 'api', volumes, fetchedAt: Date.now() };
    } finally {
      page.removeListener('request', collect);
    }
  }

  async fetchDrafts(bookId) {
    const page = await this.session.ensurePage();
    const draftUrls = [];
    const collect = (request) => {
      if (request.url().includes('/api/author/chapter/draft_list')) draftUrls.push(request.url());
    };
    page.on('request', collect);

    try {
      await page.goto(URLS.chapterManage(bookId), { waitUntil: 'domcontentloaded', timeout: 45000 });
      await sleep(600);
      if (/\/login\b/i.test(page.url())) {
        throw new SessionExpiredError('登录已过期，请在浏览器中重新登录');
      }

      let clicked = false;
      for (let attempt = 0; attempt < 24 && !clicked; attempt += 1) {
        clicked = await page.evaluate(() => {
          for (const el of document.querySelectorAll('*')) {
            if (el.children.length !== 0) continue;
            if ((el.textContent || '').trim() !== '草稿箱') continue;
            if (el.getClientRects().length === 0) continue;
            el.click();
            return true;
          }
          return false;
        }).catch(() => false);
        if (!clicked) await sleep(250);
      }
      if (!clicked) throw new Error('页面中未找到「草稿箱」标签');

      const waitStart = Date.now();
      while (Date.now() - waitStart < 15000 && !draftUrls.length) await sleep(300);
      if (!draftUrls.length) throw new Error('未捕获到草稿箱列表请求（页面可能改版）');

      const result = await page.evaluate(crawlDraftPages, [draftUrls[draftUrls.length - 1], 30]);
      if (result.error) throw new Error(result.error);
      return {
        drafts: (result.drafts || []).map((draft) => ({
          title: draft.title || '',
          itemId: draft.item_id,
          wordNumber: draft.word_number,
          num: parsePlatformTitle(draft.title || ''),
        })),
        total: result.total,
      };
    } finally {
      page.removeListener('request', collect);
    }
  }
}

module.exports = {
  CatalogReader,
  normalizeCatalogItem,
};

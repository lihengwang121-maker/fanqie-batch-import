'use strict';

/**
 * API 路由：参数校验、服务调用与响应组装。
 */

const { LIMITS } = require('../config');
const {
  httpError,
  sendJson,
  readJsonBody,
  assertLocalJsonRequest,
} = require('./http');

const VALID_MODES = ['draft', 'publish', 'schedule'];

function ensureIdle(service) {
  if (service.state.batch.running) {
    throw httpError(409, '批量导入进行中，请先等待完成或点击「停止」');
  }
}

function ensureNotRunning(service) {
  if (service.state.batch.running) {
    throw httpError(409, '批量导入进行中，请先停止');
  }
}

function ensureBook(service) {
  if (!service.state.book) throw httpError(400, '请先选择目标作品');
}

function ensureBot(service) {
  if (!service.automation.isRunning()) {
    throw httpError(400, '浏览器未启动，请先点击「打开浏览器并登录」');
  }
}

function ensureMode(mode) {
  if (!VALID_MODES.includes(mode)) throw httpError(400, '未知的导入模式');
}

async function handleApi(req, res, pathname, service, port) {
  if (req.method === 'GET' && pathname === '/api/state') {
    sendJson(res, 200, { ok: true, state: service.snapshot() });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/chapter') {
    const parsed = new URL(req.url, 'http://localhost');
    const index = Number(parsed.searchParams.get('index'));
    const chapter = service.chapterDetail(index);
    sendJson(res, 200, { ok: true, chapter });
    return;
  }

  if (req.method !== 'POST') throw httpError(405, '不支持的请求方法');

  assertLocalJsonRequest(req, port);
  const body = await readJsonBody(
    req,
    pathname === '/api/load' ? LIMITS.maxLoadRequestBytes : LIMITS.maxRequestBytes,
  );

  switch (pathname) {
    case '/api/browser/open': {
      ensureNotRunning(service);
      await service.openBrowser();
      sendJson(res, 200, { ok: true, state: service.snapshot() });
      return;
    }
    case '/api/browser/close': {
      ensureNotRunning(service);
      await service.closeBrowser();
      sendJson(res, 200, { ok: true, state: service.snapshot() });
      return;
    }
    case '/api/books/refresh': {
      ensureBot(service);
      ensureNotRunning(service);
      const result = await service.refreshBooks();
      sendJson(res, 200, {
        ok: true,
        loggedIn: result.loggedIn,
        books: result.books,
        state: service.snapshot(),
      });
      return;
    }
    case '/api/book/select': {
      ensureIdle(service);
      service.selectBook(body.bookId, body.name);
      sendJson(res, 200, { ok: true, state: service.snapshot() });
      return;
    }
    case '/api/book/drafts': {
      ensureIdle(service);
      ensureBook(service);
      ensureBot(service);
      const report = await service.inspectDrafts();
      sendJson(res, 200, { ok: true, ...report, state: service.snapshot() });
      return;
    }
    case '/api/book/existing': {
      ensureIdle(service);
      ensureBook(service);
      ensureBot(service);
      const report = await service.syncExisting();
      sendJson(res, 200, { ok: true, ...report, state: service.snapshot() });
      return;
    }
    case '/api/load': {
      ensureIdle(service);
      const result = service.loadChapters(body);
      sendJson(res, 200, { ok: true, ...result, state: service.snapshot() });
      return;
    }
    case '/api/chapters/select-all': {
      ensureIdle(service);
      service.setAllSelected(body.selected !== false);
      sendJson(res, 200, { ok: true, state: service.snapshot() });
      return;
    }
    case '/api/chapters/toggle': {
      ensureIdle(service);
      service.setChapterSelected(Number(body.index), body.selected !== false);
      sendJson(res, 200, { ok: true, state: service.snapshot() });
      return;
    }
    case '/api/batch/preflight': {
      ensureIdle(service);
      ensureBook(service);
      ensureBot(service);
      const mode = String(body.mode || 'draft');
      ensureMode(mode);
      if (!service.state.chapters.length) throw httpError(400, '请先载入本地章节');
      const plan = await service.preflight(mode, body.options);
      sendJson(res, 200, { ok: true, plan });
      return;
    }
    case '/api/batch/start': {
      ensureIdle(service);
      ensureBook(service);
      ensureBot(service);
      if (!service.state.chapters.length) throw httpError(400, '请先载入本地章节');
      const mode = String(body.mode || 'draft');
      ensureMode(mode);
      const result = await service.startBatch(mode, body.options);
      sendJson(res, 200, {
        ok: true,
        started: true,
        queueLength: result.queueLength,
        summary: result.summary,
        state: service.snapshot(),
      });
      return;
    }
    case '/api/batch/stop': {
      const result = service.stopBatch();
      if (!result.active) {
        sendJson(res, 200, { ok: true, message: '当前没有正在运行的批量任务' });
      } else {
        sendJson(res, 200, { ok: true, state: service.snapshot() });
      }
      return;
    }
    case '/api/batch/reset': {
      ensureIdle(service);
      service.resetProgress();
      sendJson(res, 200, { ok: true, state: service.snapshot() });
      return;
    }
    case '/api/ledger/clear': {
      ensureIdle(service);
      ensureBook(service);
      service.clearLedger();
      sendJson(res, 200, { ok: true, state: service.snapshot() });
      return;
    }
    case '/api/test-fill': {
      ensureIdle(service);
      ensureBook(service);
      ensureBot(service);
      const result = await service.testFill(Number(body.index));
      sendJson(res, 200, { ok: true, ...result });
      return;
    }
    default:
      throw httpError(404, '接口不存在');
  }
}

module.exports = { handleApi };

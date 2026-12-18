'use strict';

/**
 * HTTP 服务组装：/api/* 交给路由，其余 GET/HEAD 静态文件。
 */

const http = require('node:http');
const { URL } = require('node:url');
const { sendJson, serveStatic } = require('./http');
const { handleApi } = require('./routes');

function createHttpServer({ service, port, publicDir }) {
  return http.createServer(async (req, res) => {
    let parsed;
    try {
      parsed = new URL(req.url, `http://127.0.0.1:${port}`);
    } catch (_) {
      sendJson(res, 400, { ok: false, error: '请求地址不合法' });
      return;
    }

    const pathname = parsed.pathname;
    if (pathname.startsWith('/api/')) {
      try {
        await handleApi(req, res, pathname, service, port);
      } catch (error) {
        const status = error.status || 500;
        if (!error.status) console.error('[api error]', error);
        if (!res.headersSent) {
          sendJson(res, status, {
            ok: false,
            error: error.message || String(error),
            ...(error.extra || {}),
          });
        }
      }
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }
    serveStatic(req, res, pathname, publicDir);
  });
}

module.exports = { createHttpServer };

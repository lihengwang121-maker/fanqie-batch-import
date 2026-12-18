'use strict';

/**
 * HTTP 基础工具：JSON 响应、请求体读取、本地请求校验、静态文件服务。
 */

const fs = require('node:fs');
const path = require('node:path');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

function httpError(status, message, extra) {
  const error = new Error(message);
  error.status = status;
  error.extra = extra;
  return error;
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(httpError(413, '请求数据过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        reject(httpError(400, '请求数据不是合法 JSON'));
      }
    });
    req.on('error', (error) => reject(error));
  });
}

/**
 * POST 接口防跨站触发：
 *  1) Content-Type 必须是 application/json；
 *  2) 带 Origin 时必须是 http 协议且为本机同端口（127.0.0.1 / localhost）。
 */
function assertLocalJsonRequest(req, port) {
  const origin = req.headers.origin;
  if (origin) {
    let sameLocalOrigin = false;
    try {
      const parsed = new URL(origin);
      sameLocalOrigin = parsed.protocol === 'http:' &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
        Number(parsed.port || 80) === Number(port);
    } catch (_) {
      // 无法解析的 Origin 按跨站处理
    }
    if (!sameLocalOrigin) throw httpError(403, '拒绝跨站请求');
  }

  const contentType = String(req.headers['content-type'] || '');
  if (!/^application\/json\b/i.test(contentType)) {
    throw httpError(415, '请求必须使用 application/json');
  }
}

function serveStatic(req, res, pathname, publicDir) {
  let rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  try {
    rel = decodeURIComponent(rel);
  } catch (_) {
    // 保留原始串，交给路径校验
  }

  const target = path.normalize(path.join(publicDir, rel));
  const relative = path.relative(publicDir, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(target, (error, data) => {
    if (error) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  });
}

module.exports = {
  MIME_TYPES,
  httpError,
  sendJson,
  readJsonBody,
  assertLocalJsonRequest,
  serveStatic,
};

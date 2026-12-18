'use strict';

/**
 * 运行期配置：所有路径与环境变量只在这里解析一次。
 */

const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = process.env.FQ_DATA_DIR
  ? path.resolve(process.env.FQ_DATA_DIR)
  : path.join(ROOT_DIR, 'data');

const PORT = Number(process.env.PORT || 5178);
const NO_OPEN = process.env.NO_OPEN === '1' || process.argv.includes('--no-open');

const LIMITS = Object.freeze({
  maxRequestBytes: 2 * 1024 * 1024,
  maxLoadRequestBytes: 300 * 1024 * 1024,
  maxFolderUploadBytes: 240 * 1024 * 1024,
  maxUploadFiles: 5000,
  maxStoredLogs: 500,
  maxPublicLogs: 300,
  maxTitleLength: 30,
  minTitleLength: 5,
  minPublishChars: 1000,
  catalogCacheMs: 60000,
});

module.exports = {
  ROOT_DIR,
  PUBLIC_DIR,
  DATA_DIR,
  PORT,
  NO_OPEN,
  LIMITS,
};

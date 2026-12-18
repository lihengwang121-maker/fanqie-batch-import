'use strict';

/**
 * 本地服务入口：
 *   node server.js
 * 环境变量：PORT（默认 5178）、FQ_DATA_DIR、NO_OPEN=1、FQ_EXIT_ON_STDIN_EOF=1。
 */

const { start } = require('./src/app');

if (require.main === module) {
  start().catch((error) => {
    console.error('启动失败：', error);
    process.exit(1);
  });
}

module.exports = { start };

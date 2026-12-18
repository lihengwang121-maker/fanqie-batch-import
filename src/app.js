'use strict';

/**
 * 本地服务生命周期：创建服务、监听端口、打开控制界面、信号与 stdin 优雅退出。
 */

const { spawn } = require('node:child_process');
const config = require('./config');
const { ImportService } = require('./runtime/service');
const { createHttpServer } = require('./web/server');

function openSystemBrowser(url, noOpen) {
  if (noOpen) return;
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (_) {
    // 无法自动打开浏览器时用户可手动访问地址
  }
}

async function start() {
  const service = new ImportService({ dataDir: config.DATA_DIR });
  const server = createHttpServer({
    service,
    port: config.PORT,
    publicDir: config.PUBLIC_DIR,
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n收到 ${signal}，正在关闭…`);
    try {
      if (service.state.batch.running) service.state.batch.stopRequested = true;
    } catch (_) {
      // 忽略
    }
    try {
      await service.shutdown();
    } catch (_) {
      // 忽略
    }
    try {
      server.close();
    } catch (_) {
      // 忽略
    }
    setTimeout(() => process.exit(0), 400);
  }

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      const url = `http://127.0.0.1:${config.PORT}`;
      console.error(`端口 ${config.PORT} 已被占用：可能本工具已经在运行。请直接打开 ${url}`);
      openSystemBrowser(url, config.NO_OPEN);
      setTimeout(() => process.exit(0), 500);
      return;
    }
    console.error('服务启动失败：', error);
    process.exit(1);
  });

  server.listen(config.PORT, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${config.PORT}`;
    console.log('====================================================');
    console.log('  番茄批量导入助手 已启动');
    console.log(`  控制界面: ${url}`);
    console.log(`  数据目录: ${config.DATA_DIR}`);
    console.log('  关闭本窗口或按 Ctrl+C 可退出程序');
    console.log('====================================================');
    service.log('info', '控制服务已启动，等待操作');
    if (service.state.chapters.length) {
      service.log(
        'info',
        `已恢复上次载入的 ${service.state.chapters.length} 章（${service.state.sourceName || '未知来源'}）`,
      );
    }
    openSystemBrowser(url, config.NO_OPEN);
  });

  process.on('SIGINT', () => { shutdown('SIGINT'); });
  process.on('SIGTERM', () => { shutdown('SIGTERM'); });
  if (process.env.FQ_EXIT_ON_STDIN_EOF === '1') {
    process.stdin.resume();
    process.stdin.on('end', () => { shutdown('stdin-eof'); });
    process.stdin.on('close', () => { shutdown('stdin-close'); });
  }

  return { service, server, shutdown };
}

if (require.main === module) {
  start().catch((error) => {
    console.error('启动失败：', error);
    process.exit(1);
  });
}

module.exports = { start, openSystemBrowser };

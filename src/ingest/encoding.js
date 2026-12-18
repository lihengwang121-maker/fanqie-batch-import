'use strict';

/**
 * 字节 → 文本：BOM 优先，其次严格 UTF-8，失败回退 GB18030（兼容 GBK/GB2312）。
 */

function decodeText(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length === 0) return { text: '', encoding: 'utf-8' };

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8-bom' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' };
  }

  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch (_) {
    // 继续尝试中文编码
  }
  try {
    return { text: new TextDecoder('gb18030').decode(bytes), encoding: 'gb18030' };
  } catch (_) {
    return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8-lossy' };
  }
}

module.exports = { decodeText };

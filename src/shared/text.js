'use strict';

/**
 * 文本基础函数：全角数字归一、中文数字解析、标题清洗、字数统计、正文整理。
 * 不依赖浏览器或文件系统。
 */

const CHINESE_DIGIT_VALUE = {
  零: 0, 〇: 0,
  一: 1, 壹: 1,
  二: 2, 贰: 2, 两: 2,
  三: 3, 叁: 3,
  四: 4, 肆: 4,
  五: 5, 伍: 5,
  六: 6, 陆: 6,
  七: 7, 柒: 7,
  八: 8, 捌: 8,
  九: 9, 玖: 9,
};

const CHINESE_SMALL_UNIT = {
  十: 10, 拾: 10,
  百: 100, 佰: 100,
  千: 1000, 仟: 1000,
};

const CHINESE_LARGE_UNIT = {
  万: 10000,
  亿: 100000000,
};

const CN_NUMERIC_CHARS = [
  ...Object.keys(CHINESE_DIGIT_VALUE),
  ...Object.keys(CHINESE_SMALL_UNIT),
  ...Object.keys(CHINESE_LARGE_UNIT),
].join('');

function normalizeWidthDigits(input) {
  return String(input === null || input === undefined ? '' : input)
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/** 阿拉伯数字或中文数字 → 整数；空串或无法解析时返回 0。 */
function chineseToInt(input) {
  const raw = normalizeWidthDigits(input).trim();
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) return Number(raw);

  let total = 0;
  let section = 0;
  let digit = 0;
  let seen = false;

  for (const ch of raw) {
    if (Object.prototype.hasOwnProperty.call(CHINESE_DIGIT_VALUE, ch)) {
      digit = CHINESE_DIGIT_VALUE[ch];
      seen = true;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(CHINESE_SMALL_UNIT, ch)) {
      const unit = CHINESE_SMALL_UNIT[ch];
      section += (digit || (unit === 10 ? 1 : 0)) * unit;
      digit = 0;
      seen = true;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(CHINESE_LARGE_UNIT, ch)) {
      section += digit;
      total += (section || 1) * CHINESE_LARGE_UNIT[ch];
      section = 0;
      digit = 0;
      seen = true;
      continue;
    }
    return 0;
  }
  return seen ? total + section + digit : 0;
}

/** 章号 token → 正整数，失败返回 null。 */
function parsePositiveNumber(token) {
  const raw = normalizeWidthDigits(token).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const value = Number(raw);
    return value > 0 ? value : null;
  }
  const value = chineseToInt(raw);
  return value > 0 ? value : null;
}

/** 标题清洗：去掉首部装饰符号与尾部空白，压缩连续空白。 */
function tidyTitle(input) {
  return String(input === null || input === undefined ? '' : input)
    .replace(/^[\s\u3000:：、.．\-—_]+/, '')
    .replace(/[\s\u3000]+$/, '')
    .replace(/[\s\u3000]{2,}/g, ' ')
    .trim();
}

/** 去掉所有空白（含全角空格）后的紧凑形式，用于标题比对。 */
function compactText(input) {
  return String(input === null || input === undefined ? '' : input)
    .replace(/[\s\u3000]+/g, '')
    .trim();
}

/** 平台口径的近似字数：去掉所有空白后的字符数（含标点）。 */
function countBodyChars(input) {
  return Array.from(String(input === null || input === undefined ? '' : input).replace(/\s+/g, '')).length;
}

/**
 * 粘贴进编辑器前的正文整理：统一换行、去掉 BOM/零宽字符、清理行尾空白，
 * 并移除纯空白行（避免编辑器生成多余空段落）。
 */
function normalizeBody(input) {
  return String(input === null || input === undefined ? '' : input)
    .replace(/\r\n?/g, '\n')
    .replace(/\uFEFF/g, '')
    .replace(/[\u200b-\u200d]/g, '')
    .split('\n')
    .map((line) => line.replace(/[ \t\u3000]+$/g, ''))
    .filter((line) => line.trim() !== '')
    .join('\n');
}

/** 去掉首尾空行；仅裁剪第一行行首与最后一行行尾的 ASCII 空白，保留全角缩进。 */
function trimOuterLines(input) {
  const lines = String(input === null || input === undefined ? '' : input)
    .replace(/\r\n?/g, '\n')
    .split('\n');
  let head = 0;
  let tail = lines.length;
  while (head < tail && lines[head].trim() === '') head += 1;
  while (tail > head && lines[tail - 1].trim() === '') tail -= 1;
  const kept = lines.slice(head, tail);
  if (kept.length) {
    kept[0] = kept[0].replace(/^[ \t]+/, '');
    kept[kept.length - 1] = kept[kept.length - 1].replace(/[ \t]+$/, '');
  }
  return kept.join('\n');
}

function padTwo(n) {
  return String(n).padStart(2, '0');
}

module.exports = {
  CN_NUMERIC_CHARS,
  normalizeWidthDigits,
  chineseToInt,
  parsePositiveNumber,
  tidyTitle,
  compactText,
  countBodyChars,
  normalizeBody,
  trimOuterLines,
  padTwo,
};

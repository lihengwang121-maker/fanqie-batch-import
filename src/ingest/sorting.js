'use strict';

/**
 * 文件夹内章节文件的自然排序与文件过滤。
 */

const { parsePositiveNumber, CN_NUMERIC_CHARS } = require('../shared/text');
const { parseFileStem } = require('./tokens');

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.markdown']);
const NUMERIC_TOKEN_GROUP = new RegExp(`(\\d+|[${CN_NUMERIC_CHARS}]+)`);
const NUMERIC_TOKEN_FULL = new RegExp(`^(?:\\d+|[${CN_NUMERIC_CHARS}]+)$`);

function normalizeRelPath(relPath) {
  return String(relPath === null || relPath === undefined ? '' : relPath).replace(/\\/g, '/');
}

function parentDir(relPath) {
  const normalized = normalizeRelPath(relPath);
  const slash = normalized.lastIndexOf('/');
  return slash >= 0 ? normalized.slice(0, slash) : '';
}

function baseName(relPath) {
  const normalized = normalizeRelPath(relPath);
  const slash = normalized.lastIndexOf('/');
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

function fileStem(relPath) {
  return baseName(relPath).replace(/\.[^.]+$/, '');
}

/** 自然序比较：连续数字 / 中文数字段按数值比较，其余按小写字典序，最后用原串兜底。 */
function compareNatural(left, right) {
  const a = String(left === null || left === undefined ? '' : left);
  const b = String(right === null || right === undefined ? '' : right);
  if (a === b) return 0;

  const splitTokens = (value) => value.split(NUMERIC_TOKEN_GROUP).filter((part) => part !== '');
  const partsA = splitTokens(a);
  const partsB = splitTokens(b);
  const maxLen = Math.max(partsA.length, partsB.length);

  for (let i = 0; i < maxLen; i += 1) {
    const x = partsA[i];
    const y = partsB[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;

    const xNumeric = NUMERIC_TOKEN_FULL.test(x);
    const yNumeric = NUMERIC_TOKEN_FULL.test(y);
    if (xNumeric && yNumeric) {
      const nx = parsePositiveNumber(x);
      const ny = parsePositiveNumber(y);
      if (nx !== null && ny !== null && nx !== ny) return nx - ny;
      if (nx === null || ny === null) {
        const lexical = x < y ? -1 : 1;
        if (lexical !== 0) return lexical;
      }
      continue;
    }
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;

    const lx = x.toLowerCase();
    const ly = y.toLowerCase();
    if (lx !== ly) return lx < ly ? -1 : 1;
  }
  return a < b ? -1 : 1;
}

/** 是否是需要忽略的文件（隐藏文件、系统文件、非 .txt/.md）。 */
function isIgnoredChapterFile(relPath) {
  const normalized = normalizeRelPath(relPath);
  const name = baseName(normalized);
  if (!name || name.startsWith('.')) return true;
  if (/(^|\/)__MACOSX(\/|$)/.test(normalized)) return true;
  if (/(^|\/)Thumbs\.db$/i.test(normalized)) return true;
  const dot = name.lastIndexOf('.');
  if (dot < 0) return true;
  return !TEXT_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

/**
 * 排列文件夹里的章节文件：
 *  - 根目录文件在前，子目录按自然序；
 *  - 同目录内有卷号前缀时先按卷号，再按章节号；
 *  - 无章节号的排在后面，最后按文件名自然序。
 */
function orderChapterFiles(files) {
  const groups = new Map();
  for (const file of files) {
    const rel = file.path || file.name || '';
    const dir = parentDir(rel);
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(file);
  }

  const dirs = Array.from(groups.keys()).sort((a, b) => {
    if (a === '' && b !== '') return -1;
    if (b === '' && a !== '') return 1;
    return compareNatural(a, b);
  });

  const ordered = [];
  for (const dir of dirs) {
    const decorated = groups.get(dir).map((file) => {
      const parsed = parseFileStem(fileStem(file.name || file.path || ''));
      return {
        file,
        num: parsed.num,
        hasVolume: parsed.volume !== undefined,
        volNum: parsed.volumeNum === undefined ? null : parsed.volumeNum,
        name: baseName(file.path || file.name || ''),
      };
    });

    const anyVolume = decorated.some((item) => item.hasVolume);
    const anyNumber = decorated.some((item) => item.num !== null);

    decorated.sort((a, b) => {
      if (anyVolume) {
        const av = a.hasVolume ? (a.volNum !== null ? a.volNum : 0) : Number.POSITIVE_INFINITY;
        const bv = b.hasVolume ? (b.volNum !== null ? b.volNum : 0) : Number.POSITIVE_INFINITY;
        if (av !== bv) return av - bv;
      }
      if (anyNumber) {
        if (a.num !== null && b.num !== null && a.num !== b.num) return a.num - b.num;
        if (a.num !== null && b.num === null) return -1;
        if (a.num === null && b.num !== null) return 1;
      }
      return compareNatural(a.name, b.name);
    });

    for (const item of decorated) ordered.push(item.file);
  }
  return ordered;
}

module.exports = {
  normalizeRelPath,
  parentDir,
  baseName,
  fileStem,
  compareNatural,
  isIgnoredChapterFile,
  orderChapterFiles,
};

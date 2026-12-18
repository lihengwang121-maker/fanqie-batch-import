'use strict';

/**
 * 卷号与章节标题识别规则（本地文件 / 整本 TXT / 平台标题共用一部分规则）。
 */

const {
  CN_NUMERIC_CHARS,
  parsePositiveNumber,
  tidyTitle,
} = require('../shared/text');

const CHAPTER_UNITS = '章回节话';
const NUMBER_PATTERN = `(?:[0-9０-９]+|[${CN_NUMERIC_CHARS}]+)`;
const NUMBER_CAPTURE = `([0-9０-９]+|[${CN_NUMERIC_CHARS}]+)`;

const VOLUME_PREFIX_RE = new RegExp(
  `^(第\\s*${NUMBER_PATTERN}\\s*[卷部]|卷\\s*${NUMBER_PATTERN})\\s*[_\\s\\u3000:：、.．\\-—]*`,
);
const CHAPTER_MARKER_RE = new RegExp(`^第\\s*${NUMBER_PATTERN}\\s*[${CHAPTER_UNITS}]`);

/**
 * 解析文本开头的卷号前缀（如「第一卷」「第2卷」「卷一」）。
 * @returns {{label:string, num:number|null, rest:string}|null}
 */
function readVolumePrefix(input) {
  const text = String(input === null || input === undefined ? '' : input).trim();
  const match = text.match(VOLUME_PREFIX_RE);
  if (!match) return null;

  const rawLabel = match[1].trim();
  const label = rawLabel.replace(/[\s\u3000]+/g, '');
  let numMatch = label.match(new RegExp(`^第\\s*${NUMBER_CAPTURE}\\s*[卷部]`));
  if (!numMatch) numMatch = label.match(new RegExp(`^卷\\s*${NUMBER_CAPTURE}`));
  const num = numMatch ? parsePositiveNumber(numMatch[1]) : null;
  const rest = text.slice(match[0].length).trim();
  return { label, num, rest };
}

/** 卷标识对应的数字（用于排序和比较）；无法识别返回 null。 */
function volumeNumber(label) {
  if (label === null || label === undefined) return null;
  if (typeof label === 'number') return Number.isFinite(label) ? label : null;
  const prefixed = readVolumePrefix(String(label));
  return prefixed ? prefixed.num : null;
}

/**
 * 解析卷标题行（如「第一卷 风起云涌」「卷一」）。
 * @returns {{label:string, num:number|null, title:string, raw:string}|null}
 */
function readVolumeHeading(line) {
  const raw = String(line === null || line === undefined ? '' : line);
  const cleaned = raw.replace(/^\uFEFF/, '').trim().replace(/^#{1,6}\s*/, '').trim();
  if (!cleaned || cleaned.length > 40) return null;
  if (/[。！？!?；;]/.test(cleaned)) return null;

  const prefixed = readVolumePrefix(cleaned);
  if (!prefixed) return null;
  if (prefixed.rest && CHAPTER_MARKER_RE.test(prefixed.rest)) return null;
  if (/^(?:楔子|序章|序言|引子|前言|尾声|后记|番外)/.test(prefixed.rest)) return null;

  return {
    label: prefixed.label,
    num: prefixed.num,
    title: tidyTitle(prefixed.rest),
    raw: cleaned,
  };
}

/**
 * 解析章节标题行（不含 # 前缀）。整行必须像标题才返回对象，
 * 以免把正文里以「第一章…」开头的句子当成标题。
 * @returns {{num:number, title:string, raw:string, volume?:string}|null}
 */
function readChapterHeading(line) {
  const raw = String(line === null || line === undefined ? '' : line).replace(/^\uFEFF/, '').trim();
  if (!raw || raw.length > 60) return null;

  let text = raw.replace(/^#{1,6}\s*/, '').trim();
  if (!text) return null;

  let volume = null;
  const prefixed = readVolumePrefix(text);
  if (prefixed && prefixed.rest && CHAPTER_MARKER_RE.test(prefixed.rest)) {
    volume = prefixed.label;
    text = prefixed.rest;
  }

  let num = null;
  let title = '';
  const cnMatch = text.match(new RegExp(`^第\\s*${NUMBER_CAPTURE}\\s*[${CHAPTER_UNITS}](.*)$`));
  if (cnMatch) {
    num = parsePositiveNumber(cnMatch[1]);
    title = tidyTitle(cnMatch[2]);
  } else {
    const enMatch = text.match(/^chapter\s*([0-9０-９]+)\s*(?:[:：.\-—]\s*|\s+)?(.*)$/i);
    if (enMatch) {
      num = parsePositiveNumber(enMatch[1]);
      title = tidyTitle(enMatch[2]);
    }
  }
  if (num === null) return null;
  if (/[。！？!?；;]/.test(title)) return null;
  if (title.length > 30) return null;

  const result = { num, title, raw };
  if (volume) result.volume = volume;
  return result;
}

/** 特殊章节标题（楔子 / 序章 / 番外等，无章节号）。 */
function readSpecialHeading(line) {
  const cleaned = String(line === null || line === undefined ? '' : line)
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .trim();
  if (!cleaned || cleaned.length > 24) return null;
  if (/[。！？!?；;，,]/.test(cleaned)) return null;

  if (/^(?:楔子|序章|序言|引子|前言|尾声|后记)(?:[\s\u3000:：、.．\-—].*)?$/.test(cleaned)) {
    return { num: null, title: cleaned, raw: cleaned };
  }
  if (cleaned === '番外' || /^番外[\s\u3000\d一二三四五六七八九十零〇:：、.．\-—]/.test(cleaned)) {
    return { num: null, title: cleaned, raw: cleaned };
  }
  return null;
}

/**
 * 从文件名（不含扩展名）提取章节号、标题与可选卷标识。
 * @returns {{num:number|null, title:string, volume?:string, volumeNum?:number|null}}
 */
function parseFileStem(stem) {
  const original = String(stem === null || stem === undefined ? '' : stem).trim();
  if (!original) return { num: null, title: '' };

  const prefixed = readVolumePrefix(original);
  const volumeFields = prefixed ? { volume: prefixed.label, volumeNum: prefixed.num } : null;
  const name = (prefixed ? prefixed.rest : original).trim();
  if (!name) return { num: null, title: '', ...(volumeFields || {}) };

  const withVolume = (fields) => (volumeFields ? { ...fields, ...volumeFields } : fields);

  const zh = name.match(new RegExp(`^第\\s*${NUMBER_CAPTURE}\\s*[${CHAPTER_UNITS}]\\s*(.*)$`));
  if (zh) {
    const num = parsePositiveNumber(zh[1]);
    if (num !== null) return withVolume({ num, title: tidyTitle(zh[2]) });
  }

  const en = name.match(/^chapter[\s_\-]*([0-9０-９]+)\s*(?:[\s_\-:：.]+(.*))?$/i);
  if (en) {
    const num = parsePositiveNumber(en[1]);
    if (num !== null) return withVolume({ num, title: tidyTitle(en[2] || '') });
  }

  const numeric = name.match(
    /^([0-9０-９]+)(?=$|[\s\u3000:：_\-—.、章回节话])\s*[\s\u3000:：_\-—.、]*([\s\S]*)$/,
  );
  if (numeric) {
    const num = parsePositiveNumber(numeric[1]);
    if (num !== null) return withVolume({ num, title: tidyTitle(numeric[2] || '') });
  }

  return withVolume({ num: null, title: tidyTitle(name) });
}

/** 去掉文本开头的章节号前缀（可选卷前缀一并去掉）。 */
function removeChapterPrefix(input) {
  let text = String(input === null || input === undefined ? '' : input).trim();
  const prefixed = readVolumePrefix(text);
  if (prefixed && prefixed.rest && CHAPTER_MARKER_RE.test(prefixed.rest)) text = prefixed.rest;

  const rules = [
    new RegExp(`^第\\s*${NUMBER_PATTERN}\\s*[${CHAPTER_UNITS}]\\s*[:：、.．\\-—_]?\\s*`),
    /^chapter[\s_\-]*\d+\s*(?:[:：.\-—]\s*|\s+)?/i,
    /^\d+\s*[、.．:：_\-—]\s*/,
  ];
  for (const rule of rules) {
    const stripped = text.replace(rule, '').trim();
    if (stripped && stripped !== text) return stripped;
  }
  return text;
}

module.exports = {
  CHAPTER_UNITS,
  CHAPTER_MARKER_RE,
  readVolumePrefix,
  volumeNumber,
  readVolumeHeading,
  readChapterHeading,
  readSpecialHeading,
  parseFileStem,
  removeChapterPrefix,
};

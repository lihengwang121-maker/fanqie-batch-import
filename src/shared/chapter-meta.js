'use strict';

/**
 * 章节在进度台账与日志中的统一标识。
 */

function entryKey(chapter) {
  const title = String(chapter.title || '').replace(/\s+/g, '');
  const num = chapter.num === null || chapter.num === undefined ? 'x' : chapter.num;
  return `${num}|${title}`;
}

function describeChapter(chapter) {
  const num = chapter.num === null || chapter.num === undefined ? chapter.index + 1 : chapter.num;
  const volumePrefix = chapter.volume ? `${chapter.volume} ` : '';
  return `${volumePrefix}第${num}章《${chapter.title}》`;
}

module.exports = { entryKey, describeChapter };

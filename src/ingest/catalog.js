'use strict';

/**
 * 解析后的收尾处理：重名标题处理与基础校验。
 */

const { countBodyChars } = require('../shared/text');

/**
 * 批次内重复标题追加「（章号）」或「（序号）」后缀，确保标题互不相同。
 * 原地修改章节对象的 title，返回改动列表。
 */
function ensureUniqueTitles(chapters) {
  const titleFrequency = new Map();
  for (const chapter of chapters) {
    titleFrequency.set(chapter.title, (titleFrequency.get(chapter.title) || 0) + 1);
  }
  const taken = new Set(
    chapters.filter((chapter) => titleFrequency.get(chapter.title) === 1).map((chapter) => chapter.title),
  );

  const occurrence = new Map();
  const changes = [];
  for (const chapter of chapters) {
    if (titleFrequency.get(chapter.title) <= 1) continue;

    const ordinal = (occurrence.get(chapter.title) || 0) + 1;
    occurrence.set(chapter.title, ordinal);
    const suffixNumber = chapter.num !== null && chapter.num !== undefined ? chapter.num : ordinal;
    const originalTitle = chapter.title;

    let candidate = `${originalTitle}（${suffixNumber}）`;
    let bump = ordinal;
    while (taken.has(candidate)) {
      bump += 1;
      candidate = `${originalTitle}（${suffixNumber}-${bump}）`;
    }
    taken.add(candidate);
    chapter.title = candidate;
    changes.push({ index: chapter.index, from: originalTitle, to: candidate });
  }
  return changes;
}

function numberKey(chapter) {
  const volume = chapter.volume ? String(chapter.volume) : '';
  return `${volume}|${chapter.num}`;
}

/**
 * 为章节追加基础校验提示（写回 chapter.issues）。
 * @returns {{errors:number, warnings:number}}
 */
function validateChapterList(chapters) {
  const numberCounts = new Map();
  const titleCounts = new Map();

  for (const chapter of chapters) {
    if (chapter.num !== null && chapter.num !== undefined) {
      const key = numberKey(chapter);
      numberCounts.set(key, (numberCounts.get(key) || 0) + 1);
    }
    titleCounts.set(chapter.title, (titleCounts.get(chapter.title) || 0) + 1);
  }

  let errors = 0;
  let warnings = 0;

  for (const chapter of chapters) {
    if (!Array.isArray(chapter.issues)) chapter.issues = [];
    const issues = chapter.issues;

    const pushIssue = (code, level, text) => {
      if (!issues.some((item) => item.code === code && item.text === text)) {
        issues.push({ code, level, text });
      }
    };

    const chars = typeof chapter.chars === 'number' ? chapter.chars : countBodyChars(chapter.content || '');
    chapter.chars = chars;

    if (chars === 0) {
      pushIssue('empty', 'error', '正文为空');
    } else if (chars < 1000) {
      pushIssue('short', 'warn', `正文仅 ${chars} 字，平台要求至少 1000 字（发布时会被拒绝）`);
    }

    if (chapter.title && chapter.title.length < 5 && chapter.title !== '未命名章节') {
      pushIssue('title_short', 'warn', `标题「${chapter.title}」不足 5 个字，平台可能要求标题至少 5 个字`);
    }
    if (chapter.title && chapter.title.length > 30) {
      pushIssue('title_long', 'warn', '标题超过 30 个字，可能超出平台限制');
    }

    if (chapter.num === null || chapter.num === undefined) {
      pushIssue('no_num', 'warn', '未识别到章节号，导入时“章节序号”将留空');
    } else {
      const repeats = numberCounts.get(numberKey(chapter)) || 0;
      if (repeats > 1) {
        const volumeLabel = chapter.volume ? `${chapter.volume} ` : '';
        pushIssue('dup_num', 'warn', `${volumeLabel}章节号 ${chapter.num} 在本批次中重复出现 ${repeats} 次`);
      }
    }

    const titleRepeats = titleCounts.get(chapter.title) || 0;
    if (titleRepeats > 1) {
      pushIssue('dup_title', 'warn', `标题「${chapter.title}」在本批次中重复出现 ${titleRepeats} 次`);
    }

    if (!chapter.source) chapter.source = '';
  }

  for (const chapter of chapters) {
    for (const issue of chapter.issues || []) {
      if (issue.level === 'error') errors += 1;
      else if (issue.level === 'warn') warnings += 1;
    }
  }
  return { errors, warnings };
}

module.exports = {
  ensureUniqueTitles,
  validateChapterList,
};

'use strict';

/**
 * 文件夹模式解析：一个 .txt / .md 文件 = 一章。
 */

const {
  tidyTitle,
  countBodyChars,
  trimOuterLines,
} = require('../shared/text');
const {
  readVolumePrefix,
  readChapterHeading,
  readSpecialHeading,
  parseFileStem,
  removeChapterPrefix,
} = require('./tokens');
const {
  parentDir,
  baseName,
  fileStem,
  isIgnoredChapterFile,
  orderChapterFiles,
} = require('./sorting');
const { cleanMarkdown } = require('./markdown');

function firstNonBlankIndex(lines) {
  let i = 0;
  while (i < lines.length && lines[i].trim() === '') i += 1;
  return i;
}

/** 若章节文件位于以卷名命名的子文件夹中，用文件夹名作为本地卷标识。 */
function detectFolderVolume(relPath) {
  const dir = parentDir(relPath);
  if (!dir) return null;
  const parts = dir.split('/').filter(Boolean);
  const folder = parts[parts.length - 1] || '';
  const prefixed = readVolumePrefix(folder);
  return prefixed && prefixed.label ? prefixed.label : null;
}

function applyMarkdownHeading(state, headingLine) {
  const h = readChapterHeading(headingLine);
  if (h && h.volume && !state.volume) state.volume = h.volume;
  if (state.num === null && h) state.num = h.num;
  const headingTitle = removeChapterPrefix(headingLine);
  if (!state.title) state.title = headingTitle || headingLine;
  else if (h && h.num !== null && state.num !== null && h.num !== state.num) {
    state.issues.push({
      code: 'num_mismatch',
      level: 'warn',
      text: `文件名章号（${state.num}）与首行章号（${h.num}）不一致，采用文件名章号`,
    });
  }
  if (headingTitle) state.title = headingTitle;
}

/**
 * 解析单个章节文件。
 * @param {{path?:string, name?:string, text?:string, encoding?:string}} file
 */
function readChapterFile(file) {
  const relPath = file.path || file.name || '';
  const base = baseName(relPath);
  const stem = fileStem(base);
  const isMarkdown = /\.(md|markdown)$/i.test(base);
  const rawText = String(file.text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const lines = rawText.split('\n');
  const issues = [];

  const firstIndex = firstNonBlankIndex(lines);
  const firstLine = firstIndex < lines.length ? lines[firstIndex].trim() : '';

  const fromName = parseFileStem(stem);
  const state = {
    num: fromName.num,
    title: fromName.title,
    volume: fromName.volume !== undefined ? fromName.volume : null,
    issues,
  };
  let contentStart = firstIndex;
  let hashedHeading = null;

  if (firstLine) {
    const hashMatch = firstLine.match(/^#{1,6}\s+(.*)$/);
    if (hashMatch) {
      hashedHeading = hashMatch[1].trim();
      contentStart = firstIndex + 1;
    } else {
      const chapterHeading = readChapterHeading(firstLine);
      if (chapterHeading && firstLine.length <= 50) {
        contentStart = firstIndex + 1;
        if (chapterHeading.volume && !state.volume) state.volume = chapterHeading.volume;
        const headingTitle = removeChapterPrefix(firstLine);
        if (state.num === null) {
          state.num = chapterHeading.num;
        } else if (chapterHeading.num !== null && chapterHeading.num !== state.num) {
          issues.push({
            code: 'num_mismatch',
            level: 'warn',
            text: `文件名章号（${state.num}）与首行章号（${chapterHeading.num}）不一致，采用文件名章号`,
          });
        }
        if (headingTitle) state.title = headingTitle;
        else if (chapterHeading.title) state.title = chapterHeading.title;
      } else {
        const special = readSpecialHeading(firstLine);
        if (special) {
          contentStart = firstIndex + 1;
          if (!state.title) state.title = special.title;
        } else {
          // 首行与文件名相同，或形如「1. 标题」且章号与文件名一致：视为标题行并移除
          const numbered = firstLine.match(/^(?:第\s*)?0*(\d+)\s*[、.．:：_\-—]\s*(.*)$/);
          const sameAsStem = firstLine === stem;
          const sameNumber = numbered && fromName.num !== null &&
            parseInt(numbered[1], 10) === fromName.num && firstLine.length <= 40;
          if (sameAsStem || sameNumber) {
            contentStart = firstIndex + 1;
            if (!state.title && numbered && numbered[2]) state.title = tidyTitle(numbered[2]);
          }
        }
      }
    }

    if (hashedHeading) {
      applyMarkdownHeading(state, hashedHeading);
    }
  }

  if (!state.volume) {
    state.volume = detectFolderVolume(relPath);
  }

  let content = trimOuterLines(lines.slice(contentStart).join('\n'));
  if (isMarkdown) content = cleanMarkdown(content);
  content = trimOuterLines(content.replace(/[ \t]+$/gm, ''));

  const title = state.title || '未命名章节';
  if (!content) {
    issues.push({ code: 'empty', level: 'error', text: '正文为空' });
  }

  return {
    num: state.num,
    title,
    volume: state.volume || null,
    content,
    chars: countBodyChars(content),
    source: relPath,
    encoding: file.encoding || 'utf-8',
    issues,
  };
}

/**
 * 解析上传的文件夹章节列表。
 * @returns {{chapters: object[], warnings: {level:string,text:string}[]}}
 */
function readChapterFolder(files) {
  const warnings = [];
  const all = Array.isArray(files) ? files : [];
  const usable = all.filter((file) => !isIgnoredChapterFile(file.path || file.name));
  const skipped = all.length - usable.length;
  if (skipped > 0) {
    warnings.push({
      level: 'info',
      text: `已忽略 ${skipped} 个非章节文件（非 .txt/.md、隐藏文件或系统文件）`,
    });
  }

  const sorted = orderChapterFiles(usable);
  const chapters = sorted.map((file) => {
    const chapter = readChapterFile(file);
    chapter.source = file.path || file.name;
    return chapter;
  });
  chapters.forEach((chapter, index) => {
    chapter.index = index;
  });
  return { chapters, warnings };
}

module.exports = {
  readChapterFile,
  readChapterFolder,
};

'use strict';

/**
 * 整本 TXT / MD 切章：扫描独占一行的标题行，把正文分配到各章。
 */

const {
  tidyTitle,
  countBodyChars,
  trimOuterLines,
} = require('../shared/text');
const {
  readChapterHeading,
  readSpecialHeading,
  readVolumeHeading,
} = require('./tokens');
const { cleanMarkdown } = require('./markdown');

const MAX_HEADING_LINE_LENGTH = 60;

function locateMarkers(lines) {
  const markers = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.length > MAX_HEADING_LINE_LENGTH) continue;

    const chapter = readChapterHeading(line);
    if (chapter) {
      markers.push({
        kind: 'chapter',
        lineIndex: i,
        num: chapter.num,
        title: chapter.title || '未命名章节',
        volume: chapter.volume || null,
        raw: line,
      });
      continue;
    }

    const special = readSpecialHeading(line);
    if (special) {
      markers.push({
        kind: 'chapter',
        lineIndex: i,
        num: null,
        title: special.title,
        volume: null,
        raw: line,
      });
      continue;
    }

    const volume = readVolumeHeading(line);
    if (volume) {
      markers.push({
        kind: 'volume',
        lineIndex: i,
        label: volume.label,
        title: volume.title,
        raw: line,
      });
    }
  }
  return markers;
}

/**
 * 按章节标题行切分整本文本。
 * @param {string} text
 * @param {{sourceName?: string}} [options]
 * @returns {{chapters: object[], warnings: {level:string,text:string}[]}}
 */
function splitSingleBook(text, options = {}) {
  const raw = String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const lines = raw.split('\n');
  const sourceName = options.sourceName || '整本文件';
  const markers = locateMarkers(lines);
  const chapterMarkerCount = markers.filter((marker) => marker.kind === 'chapter').length;

  if (chapterMarkerCount === 0) {
    const error = new Error('没有在文本中识别到「第X章」这样的章节标题行，请检查文件格式或改用“文件夹”模式');
    error.code = 'NO_HEADING';
    throw error;
  }

  const warnings = [];
  const prefaceLength = lines
    .slice(0, markers[0].lineIndex)
    .join('\n')
    .replace(/\s+/g, '').length;
  if (prefaceLength > 0) {
    warnings.push({
      level: 'warn',
      text: `第一个章节标题之前有约 ${prefaceLength} 字内容，未归入任何章节（已忽略）`,
    });
  }

  const isMarkdown = /\.(md|markdown)$/i.test(sourceName);
  const chapters = [];
  let inheritedVolume = null;

  for (let i = 0; i < markers.length; i += 1) {
    const marker = markers[i];
    if (marker.kind === 'volume') {
      inheritedVolume = marker.label;
      continue;
    }

    const nextMarker = markers[i + 1];
    const endIndex = nextMarker ? nextMarker.lineIndex : lines.length;
    let content = trimOuterLines(lines.slice(marker.lineIndex + 1, endIndex).join('\n'));
    if (isMarkdown) content = cleanMarkdown(content);
    content = trimOuterLines(content.replace(/[ \t]+$/gm, ''));

    const issues = [];
    if (!content) issues.push({ code: 'empty', level: 'error', text: '正文为空' });

    const volume = marker.volume || inheritedVolume || null;
    if (marker.volume) inheritedVolume = marker.volume;

    chapters.push({
      num: marker.num,
      title: marker.title,
      volume,
      content,
      chars: countBodyChars(content),
      source: `${sourceName} · 第 ${marker.lineIndex + 1} 行`,
      issues,
    });
  }

  chapters.forEach((chapter, index) => {
    chapter.index = index;
  });
  return { chapters, warnings };
}

module.exports = { splitSingleBook };

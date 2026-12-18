'use strict';

/**
 * 仅用于 .md 文件的轻量清理：保留正文文字，去掉常见 Markdown 标记。
 */

const RULES = [
  [/^\s*```[\s\S]*?^\s*```\s*$/gm, ''],
  [/```[\s\S]*?```/g, ''],
  [/!\[([^\]]*)\]\([^)]*\)/g, ''],
  [/\[([^\]]*)\]\([^)]*\)/g, '$1'],
  [/<!--[\s\S]*?-->/g, ''],
  [/<\/?[a-zA-Z][^>\n]*>/g, ''],
  [/^#{1,6}\s+/gm, ''],
  [/^\s*>\s?/gm, ''],
  [/^\s*([-*_]\s*){3,}$/gm, ''],
  [/~~([^~\n]+)~~/g, '$1'],
  [/\*\*\*([^*\n]+)\*\*\*/g, '$1'],
  [/\*\*([^*\n]+)\*\*/g, '$1'],
  [/(?<![\w*])\*([^*\n]+)\*(?![\w*])/g, '$1'],
  [/(?<!\w)_{1,2}([^_\n]+)_{1,2}(?!\w)/g, '$1'],
  [/`([^`\n]*)`/g, '$1'],
  [/^\s*[-*+]\s+\[[ xX]\]\s+/gm, ''],
  [/^\s*\d+[.)]\s+\[[ xX]\]\s+/gm, ''],
  [/^\s*[-*+]\s+/gm, ''],
  [/^\s*\d+[.)]\s+/gm, ''],
];

function cleanMarkdown(input) {
  let text = String(input === null || input === undefined ? '' : input).replace(/\r\n?/g, '\n');
  for (const [pattern, replacement] of RULES) {
    text = text.replace(pattern, replacement);
  }
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { cleanMarkdown };

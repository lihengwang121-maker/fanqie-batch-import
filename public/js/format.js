export function pad2(value) {
  return String(value).padStart(2, '0');
}

export function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

export function formatInteger(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number.toLocaleString('zh-CN') : '0';
}

export function formatCharacterCount(value) {
  const number = Number(value || 0);
  if (number >= 10000) return `${(number / 10000).toFixed(1)} 万字`;
  return `${formatInteger(number)} 字`;
}

export function formatLocalDateTime(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function shortChapterLabel(chapter) {
  const number = chapter.num === null || chapter.num === undefined ? chapter.index + 1 : chapter.num;
  const volumePrefix = chapter.volume ? `${chapter.volume} ` : '';
  return `${volumePrefix}第${number}章《${chapter.title}》`;
}

export const STATUS_META = {
  pending: { label: '待导入' },
  ok: { label: '成功' },
  failed: { label: '失败' },
  skipped: { label: '跳过' },
  unknown: { label: '待核实' },
  running: { label: '导入中' },
};

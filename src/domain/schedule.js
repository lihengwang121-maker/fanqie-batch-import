'use strict';

/**
 * 定时发布排期：起始时间校验、逐章时段生成、平台已有排期队列冲突检查。
 */

const { padTwo } = require('../shared/text');

const PUBLISHED_DISPLAY_STATUS = new Set([1, 5]);
const MINIMUM_LEAD_MS = 10 * 60 * 1000;

function formatDate(date) {
  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())}`;
}

function formatTime(date) {
  return `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;
}

function formatUnix(seconds) {
  const date = new Date(Number(seconds) * 1000);
  if (Number.isNaN(date.getTime())) return '';
  return `${formatDate(date)} ${formatTime(date)}`;
}

/** 解析本地日期 YYYY-MM-DD 与时间 HH:MM；不合法返回 null。 */
function parseLocalDateTime(dateText, timeText) {
  const dateMatch = String(dateText || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = String(timeText || '').match(/^(\d{2}):(\d{2})$/);
  if (!dateMatch || !timeMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;

  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

/**
 * 生成 count 个定时发布时段。
 * @param {number} count
 * @param {{startDate?:string, startTime?:string, intervalHours?:number|string}} options
 * @param {number} [nowMs]
 */
function planSlots(count, options, nowMs = Date.now()) {
  const start = parseLocalDateTime(options && options.startDate, options && options.startTime);
  if (!start) return { ok: false, error: '起始日期或时间格式不正确' };

  const intervalHours = Number(options && options.intervalHours);
  if (!Number.isFinite(intervalHours) || intervalHours < 0.5 || intervalHours > 720) {
    return { ok: false, error: '发布间隔需在 0.5～720 小时之间' };
  }
  if (start.getTime() < nowMs + MINIMUM_LEAD_MS) {
    return { ok: false, error: '起始时间必须晚于当前时间至少 10 分钟' };
  }

  const stepMs = Math.round(intervalHours * 3600 * 1000);
  const slots = [];
  for (let i = 0; i < count; i += 1) {
    const slotDate = new Date(start.getTime() + i * stepMs);
    slots.push({
      date: formatDate(slotDate),
      time: formatTime(slotDate),
      ts: Math.floor(slotDate.getTime() / 1000),
    });
  }
  return { ok: true, slots };
}

/** 平台未公开章节里最晚的定时发布时间（队列尾）。 */
function findQueueTail(items) {
  let tail = null;
  for (const item of items || []) {
    const status = Number(item.display_status);
    if (PUBLISHED_DISPLAY_STATUS.has(status)) continue;
    const timestamp = Number(item.timer_time);
    if (!Number.isFinite(timestamp) || timestamp <= 0) continue;
    if (!tail || timestamp > tail.ts) {
      const formatted = formatUnix(timestamp).split(' ');
      tail = {
        ts: timestamp,
        date: formatted[0],
        time: formatted[1],
        title: item.title || '',
      };
    }
  }
  return tail;
}

/** 新排期起始时段必须晚于平台已有队列尾。 */
function checkScheduleAgainstQueue(slots, items) {
  const tail = findQueueTail(items);
  if (!tail) return { ok: true, tail: null };
  if (slots.length && slots[0].ts <= tail.ts) {
    const suggestion = new Date((tail.ts + 3600) * 1000);
    return {
      ok: false,
      tail,
      error: `平台已有排期排到 ${formatUnix(tail.ts)}（${tail.title || '已有章节'}）。` +
        `新章会追加到书末，起始时间必须晚于该时刻，例如 ${formatDate(suggestion)} ${formatTime(suggestion)}。`,
    };
  }
  return { ok: true, tail };
}

module.exports = {
  PUBLISHED_DISPLAY_STATUS,
  MINIMUM_LEAD_MS,
  formatDate,
  formatTime,
  formatUnix,
  parseLocalDateTime,
  planSlots,
  findQueueTail,
  checkScheduleAgainstQueue,
};

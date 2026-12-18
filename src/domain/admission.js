'use strict';

/**
 * 导入前检查：把章节、平台已有章节、进度台账和选项编译成可执行计划。
 */

const { entryKey, describeChapter } = require('../shared/chapter-meta');
const { volumeNumber } = require('../ingest/tokens');
const {
  findOne,
  findNumberConflict,
  scopeToLastVolume,
} = require('./platform');
const {
  planSlots,
  checkScheduleAgainstQueue,
} = require('./schedule');

const MODE_LABELS = {
  draft: '仅存草稿',
  schedule: '定时发布',
  publish: '立即发布',
};

const ALERT_TEXT_LIMIT = 30;

function boundedNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

/** 归一化批次选项；显式传入的 intervalHours=0 不得被默认值 8 覆盖。 */
function normalizeRunOptions(mode, rawOptions) {
  const raw = rawOptions || {};
  let delayMin = boundedNumber(raw.delayMin, 3, 0, 120);
  let delayMax = boundedNumber(raw.delayMax, 6, 0, 120);
  const low = Math.min(delayMin, delayMax);
  const high = Math.max(delayMin, delayMax);
  delayMin = low;
  delayMax = high;

  const rawSchedule = raw.schedule || {};
  const rawInterval = rawSchedule.intervalHours;
  const intervalHours = (rawInterval === undefined || rawInterval === null || rawInterval === '')
    ? 8
    : Number(rawInterval);

  return {
    useAi: Boolean(raw.useAi),
    skipDone: raw.skipDone !== false,
    delayMin,
    delayMax,
    maxRetries: Math.round(boundedNumber(raw.maxRetries, 1, 0, 3)),
    schedule: {
      startDate: String(rawSchedule.startDate || ''),
      startTime: String(rawSchedule.startTime || ''),
      intervalHours,
    },
  };
}

function limitMessages(list) {
  if (list.length <= ALERT_TEXT_LIMIT) return list;
  return [...list.slice(0, ALERT_TEXT_LIMIT), `…还有 ${list.length - ALERT_TEXT_LIMIT} 条`];
}

/**
 * @param {object} input
 * @param {'draft'|'publish'|'schedule'} input.mode
 * @param {object} input.rawOptions
 * @param {{id:string,name:string}|null} input.book
 * @param {object[]} input.chapters
 * @param {{items?:object[], volumes?:object[], source?:string, bookId?:string}|null} input.existing
 * @param {object} input.ledger
 * @param {number} [input.now]
 */
function compileAdmission(input) {
  const { mode, rawOptions, book, chapters, existing, ledger } = input;
  const options = normalizeRunOptions(mode, rawOptions);
  const nowMs = typeof input.now === 'number' ? input.now : Date.now();

  const blocking = [];
  const warnings = [];
  const skipped = [];

  if (!book) blocking.push('请先选择目标作品');
  if (!chapters || !chapters.length) blocking.push('请先载入本地章节');
  if (!existing || (book && (!existing.bookId || String(existing.bookId) !== String(book.id)))) {
    blocking.push('尚未读取平台已有章节，请先刷新平台章节');
  }

  const allItems = existing ? existing.items || [] : [];
  const targetScope = scopeToLastVolume(allItems, existing ? existing.volumes : null);
  const targetVolume = targetScope.target;
  const scopedItems = targetScope.items;
  const bookId = book ? String(book.id) : null;

  const isAlreadyRecorded = (chapter) => Boolean(
    bookId && ledger && ledger[bookId] && ledger[bookId][entryKey(chapter)],
  );

  const selected = (chapters || []).filter((chapter) => chapter.selected !== false);
  if (!selected.length) blocking.push('没有选中的章节');

  for (const chapter of selected) {
    const displayNum = chapter.num === null || chapter.num === undefined ? chapter.index + 1 : chapter.num;
    if (!chapter.content || chapter.chars === 0) {
      blocking.push(`第 ${chapter.index + 1} 个章节「${chapter.title}」正文为空`);
    }
    if (mode !== 'draft' && chapter.chars < 1000) {
      blocking.push(`第${displayNum}章「${chapter.title}」只有 ${chapter.chars} 字：平台要求正文至少 1000 字`);
    }
    if (chapter.title && chapter.title.length > 30) {
      warnings.push(`第${displayNum}章标题超过 30 字，可能被平台截断或拒绝`);
    }
  }

  const skipReasons = new Map();
  const runnable = [];

  for (const chapter of selected) {
    const alreadyOnPlatform = findOne(scopedItems, chapter);
    if (alreadyOnPlatform) {
      skipReasons.set(chapter.index, `平台已存在相同章节（${alreadyOnPlatform.title}）`);
      continue;
    }
    const conflict = findNumberConflict(scopedItems, chapter);
    if (conflict) {
      skipReasons.set(chapter.index, `平台已有第${chapter.num}章（${conflict.title}），与本地标题不同，已跳过`);
      warnings.push(`第${chapter.num}章「${chapter.title}」与平台已有章节「${conflict.title}」章号相同但标题不同：已跳过，请确认是否选错作品或章节号有误`);
      continue;
    }
    if (options.skipDone && isAlreadyRecorded(chapter)) {
      skipReasons.set(chapter.index, '进度记录显示此前已成功导入，已跳过');
      continue;
    }
    runnable.push(chapter);
  }

  for (const [index, reason] of skipReasons) skipped.push({ index, reason });
  skipped.sort((a, b) => a.index - b.index);

  const seenWarnings = new Set(warnings);
  const pushWarning = (text) => {
    if (seenWarnings.has(text)) return;
    seenWarnings.add(text);
    warnings.push(text);
  };

  for (const chapter of runnable) {
    for (const issue of chapter.issues || []) {
      if (issue.level !== 'warn' && issue.level !== 'error') continue;
      const displayNum = chapter.num === null || chapter.num === undefined ? chapter.index + 1 : chapter.num;
      pushWarning(`第${displayNum}章：${issue.text}`);
    }
  }

  const numberGroups = new Map();
  for (const chapter of runnable) {
    if (chapter.num === null || chapter.num === undefined) continue;
    const key = `${chapter.volume ? String(chapter.volume) : ''}|${chapter.num}`;
    if (!numberGroups.has(key)) {
      numberGroups.set(key, { num: chapter.num, volume: chapter.volume || null, count: 0 });
    }
    numberGroups.get(key).count += 1;
  }
  for (const group of numberGroups.values()) {
    if (group.count > 1) {
      pushWarning(
        `待导入章节中${group.volume ? `（${group.volume}）` : ''}，章节号 ${group.num} 出现 ${group.count} 次（章节顺序按列表顺序追加）`,
      );
    }
  }

  const volumeGroups = new Map();
  for (const chapter of runnable) {
    if (!chapter.volume) continue;
    const number = volumeNumber(chapter.volume);
    const key = number !== null ? `n:${number}` : `s:${chapter.volume}`;
    if (!volumeGroups.has(key)) volumeGroups.set(key, { label: chapter.volume, count: 0 });
    volumeGroups.get(key).count += 1;
  }
  const localVolumes = Array.from(volumeGroups.values());

  if (localVolumes.length > 1) {
    const summary = localVolumes.map((entry) => `${entry.label} ${entry.count} 章`).join('、');
    pushWarning(`本批章节包含多个卷（${summary}）：番茄的新章节只会追加到全书最后一卷，工具无法按卷自动分流；请先按卷拆分批次，并在后台建好对应卷后再导入`);
  }
  if (targetVolume && localVolumes.length === 1) {
    const localNumber = volumeNumber(localVolumes[0].label);
    const targetNumber = volumeNumber(targetVolume.volume_name || '');
    if (localNumber !== null && targetNumber !== null && localNumber !== targetNumber) {
      pushWarning(`本批章节标记为「${localVolumes[0].label}」，但平台当前最后一卷是「${targetVolume.volume_name}」（新章节只能追加到最后一卷）。如需放入新卷，请先在作家后台创建对应分卷并刷新平台章节`);
    }
  }

  const slots = {};
  let scheduleSummary = null;

  if (mode === 'schedule') {
    if (runnable.length) {
      const slotPlan = planSlots(runnable.length, options.schedule, nowMs);
      if (!slotPlan.ok) {
        blocking.push(slotPlan.error);
      } else {
        const queueCheck = checkScheduleAgainstQueue(slotPlan.slots, allItems);
        if (!queueCheck.ok) {
          blocking.push(queueCheck.error);
        } else {
          runnable.forEach((chapter, index) => {
            slots[chapter.index] = slotPlan.slots[index];
          });
          scheduleSummary = {
            first: slotPlan.slots[0],
            last: slotPlan.slots[slotPlan.slots.length - 1],
            queueTail: queueCheck.tail || null,
          };
        }
      }
    }
    if (existing && existing.source === 'dom') {
      pushWarning('平台已有章节来自页面表格读取，无法核对已有排期时间，请自行确认起始时间晚于平台已有排期');
    }
  }

  if (!runnable.length && !blocking.length) {
    blocking.push('没有需要导入的章节（全部已存在或已跳过）');
  }

  const totalChars = runnable.reduce((sum, chapter) => sum + chapter.chars, 0);

  return {
    ok: blocking.length === 0,
    blocking: limitMessages(blocking),
    warnings: limitMessages(warnings),
    warningsTotal: warnings.length,
    skipped,
    runnableIndices: runnable.map((chapter) => chapter.index),
    slots,
    options,
    summary: {
      mode,
      modeLabel: MODE_LABELS[mode] || mode,
      totalSelected: selected.length,
      runnable: runnable.length,
      skipped: skipped.length,
      existingCount: allItems.length,
      targetVolume: targetVolume ? {
        id: targetVolume.volume_id,
        name: targetVolume.volume_name || '',
        itemCount: typeof targetVolume.item_count === 'number' ? targetVolume.item_count : null,
      } : null,
      localVolumes: localVolumes.map((entry) => ({ label: entry.label, count: entry.count })),
      totalChars,
      first: runnable.length ? describeChapter(runnable[0]) : null,
      last: runnable.length ? describeChapter(runnable[runnable.length - 1]) : null,
      schedule: scheduleSummary,
      useAi: options.useAi,
    },
  };
}

module.exports = {
  MODE_LABELS,
  normalizeRunOptions,
  compileAdmission,
};

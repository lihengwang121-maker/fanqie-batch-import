'use strict';

/**
 * 批次收尾与「结果未知」章节的复核。
 */

const { entryKey, describeChapter } = require('../shared/chapter-meta');
const {
  findMatches,
  findOne,
  scopeToLastVolume,
} = require('../domain/platform');

/**
 * 读取草稿箱 / 章节列表，核对本批标记为成功的章节是否真的在平台上。
 * 草稿模式还会检测同一章对应多份草稿的情况。
 */
async function reconcileBatch({ store, automation, log }, bookId, mode, claimedOk) {
  if (!claimedOk.length) return;

  if (mode === 'draft') {
    let draftInfo;
    try {
      draftInfo = await automation.getDraftList(bookId);
    } catch (error) {
      log('warn', '草稿箱对账失败（不影响已保存的草稿，请到草稿箱人工核对）：' + error.message);
      return;
    }

    const drafts = draftInfo.drafts || [];
    const claimed = claimedOk
      .map((index) => store.state.chapters[index])
      .filter((chapter) => chapter && chapter.status === 'ok');
    if (!claimed.length) return;

    const claimedWithNumber = claimed.filter((chapter) => chapter.num !== null && chapter.num !== undefined);
    const parsedDraftNumbers = drafts.filter((draft) => draft.num !== null && draft.num !== undefined).length;
    if (claimedWithNumber.length && drafts.length && parsedDraftNumbers === 0) {
      log('warn', '草稿箱条目中未能解析出章节号，跳过自动对账，请到草稿箱人工核对');
      return;
    }

    const missing = [];
    const duplicated = [];
    for (const chapter of claimed) {
      const matches = findMatches(drafts, chapter);
      if (!matches.length) missing.push(chapter);
      else if (matches.length > 1) duplicated.push({ chapter, count: matches.length });
    }

    let hasProblem = false;
    if (missing.length) {
      hasProblem = true;
      for (const chapter of missing) {
        chapter.status = 'failed';
        chapter.error = '草稿箱对账：未在草稿箱找到本章（可能被覆盖或未保存）';
        store.dropRecord(bookId, chapter);
      }
      const labelList = missing.slice(0, 12).map((chapter) => `第${chapter.num}章`).join('、');
      log(
        'error',
        `草稿箱对账：有 ${missing.length} 章未找到：${labelList}${missing.length > 12 ? ' 等' : ''}。可点击「继续导入」重新导入这些章节。`,
      );
    }
    if (duplicated.length) {
      hasProblem = true;
      const labelList = duplicated.slice(0, 12)
        .map((entry) => `第${entry.chapter.num ?? entry.chapter.index + 1}章×${entry.count}`)
        .join('、');
      log(
        'warn',
        `草稿箱重复提示：有 ${duplicated.length} 章出现多份草稿：${labelList}${duplicated.length > 12 ? ' 等' : ''}。请到作家后台草稿箱删除多余草稿（工具不会自动删草稿）。`,
      );
    }

    if (!hasProblem) {
      log('success', `草稿箱对账通过：本批 ${claimed.length} 章在草稿箱中各有 1 条（草稿箱共 ${draftInfo.total} 条）`);
    } else if (!missing.length) {
      log('info', `草稿箱对账：本批 ${claimed.length} 章均在草稿箱中找到（草稿箱共 ${draftInfo.total} 条，但存在重复草稿）`);
    }
    return;
  }

  let list;
  try {
    list = await automation.getPlatformChapters(bookId);
  } catch (error) {
    log('warn', '批末对账失败（不影响已记录结果，请到后台章节管理核对）：' + error.message);
    return;
  }

  store.state.existing = { ...list, bookId, fetchedAt: Date.now() };
  const scopedItems = scopeToLastVolume(list.items, list.volumes).items;
  const missing = [];
  for (const index of claimedOk) {
    const chapter = store.state.chapters[index];
    if (!chapter || chapter.status !== 'ok') continue;
    if (!findOne(scopedItems, chapter)) missing.push(chapter);
  }

  if (missing.length) {
    for (const chapter of missing) {
      chapter.status = 'failed';
      chapter.error = '批末对账：平台章节列表中未找到本章';
      store.dropRecord(bookId, chapter);
    }
    const labelList = missing.slice(0, 12)
      .map((chapter) => `第${chapter.num ?? chapter.index + 1}章`)
      .join('、');
    log(
      'error',
      `⚠ 批末对账发现 ${missing.length} 章日志记成功但平台上没有：${labelList}${missing.length > 12 ? ' 等' : ''}`,
    );
  } else {
    log('success', `批末对账通过：本批 ${claimedOk.length} 章均已在平台章节列表中找到`);
  }
}

/**
 * 复核状态为 unknown 的章节：
 *  - 草稿模式：安全重做，直接回到待导入；
 *  - 发布/定时：在最后一卷里查平台章节，已存在记为成功，否则重新待导入。
 * 返回的 commit/rollback 允许调用方在计划检查不通过时整体回退。
 */
function resolveUnknownChapters({ store, log }, mode, existing, { persist = true } = {}) {
  const changes = [];
  const scopedItems = mode === 'draft'
    ? []
    : scopeToLastVolume(existing ? existing.items : [], existing ? existing.volumes : null).items;

  for (const chapter of store.state.chapters) {
    if (chapter.status !== 'unknown') continue;

    const previous = {
      chapter,
      status: chapter.status,
      error: chapter.error || '',
      addedKey: null,
    };

    if (mode === 'draft') {
      chapter.status = 'pending';
      chapter.error = '';
      changes.push({
        ...previous,
        level: 'info',
        message: `上次中断时「${chapter.title}」状态未确认；草稿可安全重做，已重新排入待导入`,
      });
      continue;
    }

    const match = findOne(scopedItems, chapter);
    if (match) {
      chapter.status = 'ok';
      chapter.error = '';
      const key = entryKey(chapter);
      const bookId = store.state.book ? store.state.book.id : null;
      const alreadyRecorded = Boolean(bookId && store.ledger[bookId] && store.ledger[bookId][key]);
      store.recordDone(bookId, chapter, mode);
      previous.addedKey = alreadyRecorded ? null : key;
      changes.push({
        ...previous,
        level: 'success',
        message: `复核：${describeChapter(chapter)} 已在平台上，记为成功`,
      });
    } else {
      chapter.status = 'pending';
      chapter.error = '';
      changes.push({
        ...previous,
        level: 'warn',
        message: `复核：${describeChapter(chapter)} 平台上没有，已重新排入待导入`,
      });
    }
  }

  const commit = () => {
    if (!changes.length) return;
    for (const change of changes) log(change.level, change.message);
    store.saveLedger();
    store.persistBatchState();
  };

  const rollback = () => {
    for (const change of changes) {
      change.chapter.status = change.status;
      change.chapter.error = change.error;
      const bookId = store.state.book ? store.state.book.id : null;
      if (change.addedKey && bookId && store.ledger[bookId]) {
        delete store.ledger[bookId][change.addedKey];
      }
    }
  };

  if (persist) commit();
  return { count: changes.length, commit, rollback };
}

module.exports = {
  reconcileBatch,
  resolveUnknownChapters,
};

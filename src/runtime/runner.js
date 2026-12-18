'use strict';

/**
 * 批量执行器：逐章调度、重试判定、结果归一与批次收尾。
 */

const { describeChapter } = require('../shared/chapter-meta');
const { scopeToLastVolume, findOne } = require('../domain/platform');
const { formatUnix } = require('../domain/schedule');
const { canRetryError } = require('../automation/errors');
const { reconcileBatch } = require('./reconciler');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomInt = (min, max) => Math.floor(min + Math.random() * (max - min + 1));

function interruptibleSleep(ms, shouldStop) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - startedAt >= ms || (shouldStop && shouldStop())) {
        clearInterval(timer);
        resolve();
      }
    }, 200);
  });
}

class BatchRunner {
  constructor({ store, automation, log }) {
    this.store = store;
    this.automation = automation;
    this.log = typeof log === 'function' ? log : (level, text) => store.log(level, text);
  }

  get state() {
    return this.store.state;
  }

  /**
   * 处理单章，返回归一化结果：
   *  {ok, draftId?, note?} | {pause, error} | {dailyLimit, error} |
   *  {unknown, error} | {fail, error}
   */
  async runChapter(chapter) {
    const state = this.state;
    const mode = state.batch.mode;
    const options = state.batch.options;
    const bookId = state.book.id;
    const maxRetries = options.maxRetries;
    let lastError = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (attempt > 0) {
        this.log('info', `  第 ${attempt + 1} 次尝试（最多 ${maxRetries + 1} 次）…`);
        await sleep(randomInt(800, 1600));
      }

      try {
        if (mode === 'draft') {
          const result = await this.automation.draftOneChapter(bookId, chapter, { log: this.log });
          const lastDraft = state.batch.lastDraft;
          if (
            result.draftId && lastDraft &&
            lastDraft.id === result.draftId && lastDraft.index !== chapter.index
          ) {
            const previous = state.chapters[lastDraft.index];
            if (previous) {
              previous.status = 'failed';
              previous.error = `草稿ID ${result.draftId} 被后续章节复用，草稿可能已被覆盖`;
              this.store.dropRecord(bookId, previous);
              this.store.saveLedger();
              this.store.persistBatchState();
              this.log('warn', `  ⚠ 草稿ID ${result.draftId} 被复用：上一章「${previous.title}」可能已被覆盖，已标记为失败`);
            }
          }
          state.batch.lastDraft = { id: result.draftId || null, index: chapter.index };
          return { ok: true, draftId: result.draftId || null };
        }

        const slot = options.slots ? options.slots[chapter.index] : null;
        await this.automation.publishOneChapter(bookId, chapter, {
          mode,
          slot,
          useAi: options.useAi,
          log: this.log,
        });

        let verified = false;
        let matched = null;
        try {
          for (let round = 0; round < 2 && !verified; round += 1) {
            if (round > 0) await sleep(1500);
            const list = await this.automation.getPlatformChapters(bookId);
            state.existing = { ...list, bookId, fetchedAt: Date.now() };
            const scoped = scopeToLastVolume(list.items, list.volumes).items;
            matched = findOne(scoped, chapter);
            verified = Boolean(matched);
            if (!verified) {
              this.log('warn', `  暂未在平台章节列表（最后一卷）中找到本章，稍后复核（${round + 1}/2）…`);
            }
          }
        } catch (error) {
          return {
            unknown: true,
            error: new Error(`已提交，但核对平台章节列表失败：${error.message}`),
          };
        }

        if (!verified) {
          return {
            unknown: true,
            error: new Error('接口返回成功，但平台章节列表中未找到本章，提交结果待核实'),
          };
        }

        let note = '';
        if (mode === 'schedule' && slot && matched.timerTime) {
          const actual = formatUnix(matched.timerTime);
          const expected = `${slot.date} ${slot.time}`;
          if (actual !== expected) {
            note = `平台记录的定时时间为 ${actual}，与预期 ${expected} 不一致，请到后台核对`;
            this.log('warn', `  ⚠ ${note}`);
          }
        }
        return { ok: true, note };
      } catch (error) {
        lastError = error;

        if (error && error.dailyLimit) return { dailyLimit: true, error };
        if (error && (error.risk || error.login)) {
          if (error.stage === 'submitting') return { unknown: true, error };
          return { pause: true, error };
        }
        if (error && error.unknown) return { unknown: true, error };
        if (error && error.stage === 'submitting') {
          const uncertain = new Error(error.message || '提交阶段出错，结果未确认');
          return { unknown: true, error: uncertain };
        }

        this.log('warn', `  本章第 ${attempt + 1} 次尝试失败：${error && error.message ? error.message : error}`);
        if (!canRetryError(error)) return { fail: true, error };
      }
    }

    return { fail: true, error: lastError || new Error('未知错误') };
  }

  async run() {
    const store = this.store;
    const state = store.state;
    const batch = state.batch;
    const log = this.log;
    const bookId = state.book.id;
    const mode = batch.mode;
    const options = batch.options;
    const queue = batch.queue.slice();
    const claimedOk = [];
    let consecutiveFailures = 0;

    try {
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const index = queue[cursor];
        const chapter = state.chapters[index];
        if (!chapter) continue;

        if (batch.stopRequested) {
          batch.stoppedReason = 'stopped';
          log('warn', `已按请求停止：已处理 ${cursor}/${queue.length} 章，剩余 ${queue.length - cursor} 章未处理。`);
          break;
        }

        batch.currentIndex = index;
        chapter.status = 'running';
        chapter.error = '';
        store.persistBatchState();

        const label = describeChapter(chapter);
        log('info', `[${cursor + 1}/${queue.length}] ${label} · ${chapter.chars} 字`);

        const result = await this.runChapter(chapter);

        if (result.ok) {
          chapter.status = 'ok';
          chapter.error = '';
          if (result.draftId) chapter.draftId = result.draftId;
          consecutiveFailures = 0;
          claimedOk.push(index);
          store.recordDone(bookId, chapter, mode);
          store.saveLedger();
          store.persistBatchState();
          const doneLabel = mode === 'draft' ? '已存草稿' : mode === 'schedule' ? '已定时发布' : '已发布';
          log('success', `  ✓ ${label} ${doneLabel}${result.note ? `（${result.note}）` : ''}`);
        } else if (result.pause) {
          chapter.status = 'pending';
          chapter.error = '';
          store.persistBatchState();
          batch.paused = true;
          batch.stoppedReason = 'paused';
          batch.pauseReason = `${result.error.login ? '登录状态失效' : '触发平台安全验证/风控'}：${result.error.message}。请在浏览器窗口中手动处理（重新登录或完成验证），然后点击「继续导入」。`;
          log('error', `  ⚠ ${batch.pauseReason}`);
          break;
        } else if (result.dailyLimit) {
          chapter.status = 'failed';
          chapter.error = result.error.message;
          store.persistBatchState();
          batch.paused = true;
          batch.stoppedReason = 'daily_limit';
          batch.pauseReason = `${result.error.message}。已停止整批：平台发布字数额度用完后无法继续发布。额度恢复后点击「继续导入」，会从本章继续（已完成章节自动跳过）。`;
          log('error', `  ✗ ${label}：${result.error.message}`);
          log('warn', '  已停止整批，剩余章节未处理。');
          break;
        } else if (result.unknown) {
          chapter.status = 'unknown';
          chapter.error = result.error.message;
          store.persistBatchState();
          batch.paused = true;
          batch.stoppedReason = 'unknown';
          batch.pauseReason = `${label} 提交结果未确认：${result.error.message}。已暂停：请先查看平台章节管理；点击「继续导入」时会先核对平台，确认未落地才会重试。`;
          log('error', `  ⚠ ${batch.pauseReason}`);
          break;
        } else {
          chapter.status = 'failed';
          chapter.error = result.error.message;
          store.persistBatchState();
          consecutiveFailures += 1;
          log('error', `  ✗ ${label} 失败：${result.error.message}`);
          if (mode === 'draft') {
            if (consecutiveFailures >= 3) {
              batch.paused = true;
              batch.stoppedReason = 'consecutive_fail';
              batch.pauseReason = '连续 3 章存草稿失败，已停止。请根据日志排查后点击「继续导入」。';
              log('error', `  ${batch.pauseReason}`);
              break;
            }
            log('warn', '  跳过本章，继续下一章…');
          } else {
            batch.paused = true;
            batch.stoppedReason = 'chapter_failed';
            batch.pauseReason = '发布类操作失败即中止整批（避免跳过造成章节顺序缺口）。排查原因后点击「继续导入」，会从本章继续。';
            log('error', `  ${batch.pauseReason}`);
            break;
          }
        }

        if (cursor < queue.length - 1 && !batch.stopRequested) {
          const waitMs = randomInt(options.delayMin, options.delayMax) * 1000;
          if (waitMs > 0) {
            log('info', `  … 等待 ${Math.round(waitMs / 1000)} 秒后继续`);
            await interruptibleSleep(waitMs, () => batch.stopRequested);
          }
        }
      }
    } catch (error) {
      batch.paused = true;
      batch.stoppedReason = 'crashed';
      batch.pauseReason = '批量任务异常中止：' + (error && error.message ? error.message : error) + '。请检查后点击「继续导入」。';
      log('error', batch.pauseReason);
    } finally {
      batch.currentIndex = null;
      try {
        if (this.automation.isRunning() && claimedOk.length > 0) {
          await reconcileBatch(
            { store, automation: this.automation, log },
            bookId,
            mode,
            claimedOk,
          );
        }
      } catch (error) {
        log('warn', '批末对账异常（不影响已记录结果）：' + (error && error.message ? error.message : error));
      }
      batch.running = false;
      batch.finishedAt = Date.now();
      const counts = store.summary();
      log(
        'info',
        `批次结束：成功 ${counts.ok}，失败 ${counts.failed}，跳过 ${counts.skipped}，待处理 ${counts.pending}${counts.unknown ? `，结果待核实 ${counts.unknown}` : ''}`,
      );
      if (batch.pauseReason) log('warn', batch.pauseReason);
      store.persistBatchState();
      store.saveLedger();
    }
  }
}

module.exports = { BatchRunner, interruptibleSleep };

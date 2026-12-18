'use strict';

/**
 * 运行状态与本地持久化：settings / chapters / batch-state / ledger 四份 JSON。
 * 文件名和字段保持稳定，以便已有 data 目录直接恢复。
 */

const fs = require('node:fs');
const path = require('node:path');
const { LIMITS } = require('../config');
const { entryKey } = require('../shared/chapter-meta');
const { countBodyChars } = require('../shared/text');
const { lastVolume } = require('../domain/platform');

const RESTORABLE_STATUSES = new Set(['pending', 'ok', 'failed', 'skipped', 'unknown']);

function createEmptyBatch() {
  return {
    running: false,
    paused: false,
    stopRequested: false,
    pauseReason: '',
    mode: null,
    options: null,
    startedAt: null,
    finishedAt: null,
    currentIndex: null,
    stoppedReason: '',
    queue: [],
    lastDraft: null,
  };
}

function createInitialState() {
  return {
    browser: { running: false },
    login: null,
    books: [],
    book: null,
    existing: null,
    chapters: [],
    sourceName: '',
    batchId: null,
    batch: createEmptyBatch(),
    logs: [],
    logSeq: 0,
  };
}

class WorkspaceStore {
  constructor({ dataDir }) {
    this.dataDir = dataDir;
    this.state = createInitialState();
    this.ledger = {};
    this.chaptersMeta = {};
  }

  ensureDataDir() {
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  readJson(name, fallback) {
    try {
      const filePath = path.join(this.dataDir, name);
      if (!fs.existsSync(filePath)) return fallback;
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
      console.error(`[warn] 读取 ${name} 失败，已忽略:`, error.message);
      return fallback;
    }
  }

  writeJson(name, value) {
    try {
      this.ensureDataDir();
      const filePath = path.join(this.dataDir, name);
      const tmpPath = `${filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(value));
      fs.renameSync(tmpPath, filePath);
    } catch (error) {
      console.error(`[warn] 写入 ${name} 失败:`, error.message);
    }
  }

  load() {
    this.ensureDataDir();
    this.ledger = this.readJson('ledger.json', {}) || {};

    const settings = this.readJson('settings.json', {}) || {};
    if (settings.book && settings.book.id) this.state.book = settings.book;

    const chapterFile = this.readJson('chapters.json', null);
    if (chapterFile && Array.isArray(chapterFile.chapters)) {
      this.state.chapters = chapterFile.chapters.map((item, index) => ({
        index,
        num: item.num === undefined ? null : item.num,
        title: item.title || '未命名章节',
        volume: item.volume || null,
        content: item.content || '',
        chars: typeof item.chars === 'number' ? item.chars : countBodyChars(item.content || ''),
        source: item.source || '',
        issues: Array.isArray(item.issues) ? item.issues : [],
        selected: true,
        status: 'pending',
        error: '',
      }));
      this.state.batchId = chapterFile.batchId || null;
      this.state.sourceName = chapterFile.sourceName || '';
      this.chaptersMeta = {
        batchId: chapterFile.batchId || null,
        bookId: chapterFile.bookId || null,
        bookName: chapterFile.bookName || null,
        sourceName: chapterFile.sourceName || '',
        loadedAt: chapterFile.loadedAt || null,
      };

      if (!this.state.book && chapterFile.bookId) {
        this.state.book = {
          id: String(chapterFile.bookId),
          name: chapterFile.bookName || `作品 ${chapterFile.bookId}`,
        };
      }

      const batchFile = this.readJson('batch-state.json', null);
      const sameBook = batchFile && (
        !batchFile.bookId ||
        !this.state.book ||
        String(batchFile.bookId) === String(this.state.book.id)
      );
      if (batchFile && batchFile.batchId === this.state.batchId && batchFile.statuses && sameBook) {
        this.restoreBatchState(batchFile);
      }
    }
  }

  restoreBatchState(batchFile) {
    for (const chapter of this.state.chapters) {
      const saved = batchFile.statuses[chapter.index];
      if (!saved) continue;
      let status = saved.status;
      if (status === 'running') status = 'unknown';
      chapter.status = RESTORABLE_STATUSES.has(status) ? status : 'pending';
      chapter.error = saved.error || '';
    }

    if (batchFile.selection) {
      for (const chapter of this.state.chapters) {
        if (batchFile.selection[chapter.index] === false) chapter.selected = false;
      }
    }

    if (batchFile.lastOptions && batchFile.lastOptions.mode) {
      this.state.batch.mode = batchFile.lastOptions.mode;
      this.state.batch.options = {
        useAi: Boolean(batchFile.lastOptions.useAi),
        skipDone: batchFile.lastOptions.skipDone !== false,
        delayMin: batchFile.lastOptions.delayMin,
        delayMax: batchFile.lastOptions.delayMax,
        maxRetries: batchFile.lastOptions.maxRetries,
        schedule: batchFile.lastOptions.schedule || { startDate: '', startTime: '', intervalHours: 8 },
        slots: {},
      };
    }

    const unfinished = this.state.chapters.some((chapter) => (
      chapter.selected !== false && ['pending', 'failed', 'unknown'].includes(chapter.status)
    ));
    if (batchFile.lastOptions && batchFile.lastOptions.mode && unfinished) {
      this.state.batch.pauseReason = '已恢复上次未完成的导入进度。点击「继续导入」继续未完成章节（已完成章节会自动跳过）。';
    }
  }

  log(level, text) {
    const entry = {
      seq: (this.state.logSeq += 1),
      t: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      level,
      text: String(text),
    };
    this.state.logs.push(entry);
    if (this.state.logs.length > LIMITS.maxStoredLogs) {
      this.state.logs.splice(0, this.state.logs.length - LIMITS.maxStoredLogs);
    }
    const label = { info: 'INFO', warn: 'WARN', error: 'ERROR', success: 'OK' }[level] || 'INFO';
    console.log(`[${entry.t}] [${label}] ${entry.text}`);
  }

  // ------------------------------------------------------------------ ledger

  isRecorded(bookId, chapter) {
    return Boolean(bookId && this.ledger[bookId] && this.ledger[bookId][entryKey(chapter)]);
  }

  recordDone(bookId, chapter, mode) {
    if (!bookId) return;
    if (!this.ledger[bookId]) this.ledger[bookId] = {};
    this.ledger[bookId][entryKey(chapter)] = {
      title: chapter.title,
      num: chapter.num,
      time: Date.now(),
      mode,
    };
  }

  dropRecord(bookId, chapter) {
    this.dropRecordKey(bookId, entryKey(chapter));
  }

  dropRecordKey(bookId, key) {
    if (bookId && this.ledger[bookId]) delete this.ledger[bookId][key];
  }

  saveLedger() {
    this.writeJson('ledger.json', this.ledger);
  }

  // ------------------------------------------------------------- chapters/state

  saveSettings() {
    this.writeJson('settings.json', { book: this.state.book });
  }

  saveChapters() {
    const chapters = this.state.chapters.map((chapter) => ({
      index: chapter.index,
      num: chapter.num,
      title: chapter.title,
      volume: chapter.volume || null,
      content: chapter.content,
      chars: chapter.chars,
      source: chapter.source,
      issues: chapter.issues || [],
    }));
    this.writeJson('chapters.json', { ...this.chaptersMeta, chapters });
  }

  replaceChapters(chapters, sourceName) {
    this.state.chapters = chapters.map((chapter, index) => ({
      index,
      num: chapter.num === undefined ? null : chapter.num,
      title: chapter.title || '未命名章节',
      volume: chapter.volume || null,
      content: chapter.content || '',
      chars: typeof chapter.chars === 'number' ? chapter.chars : countBodyChars(chapter.content || ''),
      source: chapter.source || '',
      issues: (chapter.issues || []).map((issue) => ({
        code: issue.code,
        level: issue.level,
        text: issue.text,
      })),
      selected: true,
      status: 'pending',
      error: '',
    }));
    this.state.sourceName = sourceName;
    this.state.batchId = `b${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
    this.state.batch = createEmptyBatch();
    this.chaptersMeta = {
      batchId: this.state.batchId,
      bookId: this.state.book ? this.state.book.id : null,
      bookName: this.state.book ? this.state.book.name : null,
      sourceName,
      loadedAt: Date.now(),
    };
    this.saveChapters();
    this.persistBatchState();
  }

  persistBatchState() {
    const statuses = {};
    const selection = {};
    for (const chapter of this.state.chapters) {
      statuses[chapter.index] = {
        status: chapter.status,
        error: chapter.error || '',
      };
      if (chapter.selected === false) selection[chapter.index] = false;
    }
    const batch = this.state.batch;
    const options = batch.options;
    const lastOptions = batch.mode && options ? {
      mode: batch.mode,
      useAi: Boolean(options.useAi),
      skipDone: options.skipDone !== false,
      delayMin: options.delayMin,
      delayMax: options.delayMax,
      maxRetries: options.maxRetries,
      schedule: options.schedule || null,
    } : null;
    this.writeJson('batch-state.json', {
      batchId: this.state.batchId,
      bookId: this.state.book ? this.state.book.id : null,
      statuses,
      selection,
      lastOptions,
      updatedAt: Date.now(),
    });
  }

  // ---------------------------------------------------------------- snapshots

  summary() {
    const counts = {
      ok: 0,
      failed: 0,
      skipped: 0,
      pending: 0,
      unknown: 0,
      running: 0,
      total: this.state.chapters.length,
      selected: 0,
    };
    for (const chapter of this.state.chapters) {
      if (chapter.selected !== false) counts.selected += 1;
      const status = Object.prototype.hasOwnProperty.call(counts, chapter.status)
        ? chapter.status
        : 'pending';
      counts[status] += 1;
    }
    return counts;
  }

  chapterDetail(index) {
    const chapter = this.state.chapters[index];
    if (!chapter) return null;
    return {
      index: chapter.index,
      num: chapter.num,
      title: chapter.title,
      volume: chapter.volume || null,
      content: chapter.content,
      chars: chapter.chars,
      source: chapter.source,
      issues: chapter.issues || [],
    };
  }

  snapshot(browser = { running: false, launching: false }) {
    const state = this.state;
    const bookId = state.book ? state.book.id : null;
    const chapters = state.chapters.map((chapter) => ({
      index: chapter.index,
      num: chapter.num,
      title: chapter.title,
      volume: chapter.volume || null,
      chars: chapter.chars,
      source: chapter.source,
      selected: chapter.selected !== false,
      status: chapter.status,
      error: chapter.error || '',
      ledgerDone: this.isRecorded(bookId, chapter),
      issues: chapter.issues || [],
    }));

    const unfinished = state.chapters.some((chapter) => (
      chapter.selected !== false && ['pending', 'failed', 'unknown'].includes(chapter.status)
    ));

    let existingView = null;
    if (state.existing) {
      const volumes = state.existing.volumes || [];
      const targetVolume = lastVolume(volumes);
      existingView = {
        count: state.existing.items.length,
        source: state.existing.source,
        fetchedAt: state.existing.fetchedAt,
        bookId: state.existing.bookId,
        volumeCount: volumes.length,
        volumes: volumes.map((volume) => ({
          name: volume.volume_name || '',
          itemCount: volume.item_count,
        })),
        targetVolume: targetVolume ? {
          name: targetVolume.volume_name || '',
          itemCount: typeof targetVolume.item_count === 'number' ? targetVolume.item_count : null,
        } : null,
      };
    }

    const options = state.batch.options;
    return {
      now: Date.now(),
      browser: {
        running: Boolean(browser.running),
        launching: Boolean(browser.launching),
      },
      login: state.login,
      books: state.books,
      book: state.book,
      existing: existingView,
      sourceName: state.sourceName,
      batchId: state.batchId,
      chapters,
      counts: this.summary(),
      unfinished,
      canResume: !state.batch.running && unfinished && (Boolean(state.batch.mode) || Boolean(state.batch.startedAt)),
      batch: {
        running: state.batch.running,
        paused: state.batch.paused,
        stopRequested: state.batch.stopRequested,
        pauseReason: state.batch.pauseReason,
        mode: state.batch.mode,
        startedAt: state.batch.startedAt,
        finishedAt: state.batch.finishedAt,
        currentIndex: state.batch.currentIndex,
        stoppedReason: state.batch.stoppedReason,
        queueLength: state.batch.queue ? state.batch.queue.length : 0,
        options: options ? {
          useAi: options.useAi,
          skipDone: options.skipDone,
          delayMin: options.delayMin,
          delayMax: options.delayMax,
          maxRetries: options.maxRetries,
          schedule: options.schedule,
        } : null,
      },
      logs: state.logs.slice(-LIMITS.maxPublicLogs),
    };
  }
}

module.exports = {
  WorkspaceStore,
  createEmptyBatch,
  createInitialState,
};

'use strict';

/**
 * 应用服务：把持久化状态、导入计划、浏览器自动化与批量执行器组合成页面可调用的操作。
 */

const { LIMITS } = require('../config');
const { httpError } = require('../web/http');
const { WorkspaceStore, createEmptyBatch } = require('./store');
const { BatchRunner } = require('./runner');
const { resolveUnknownChapters } = require('./reconciler');
const { SiteAutomation } = require('../automation');
const { decodeText } = require('../ingest/encoding');
const { readChapterFolder } = require('../ingest/chapter-files');
const { splitSingleBook } = require('../ingest/single-book');
const { ensureUniqueTitles, validateChapterList } = require('../ingest/catalog');
const { compileAdmission } = require('../domain/admission');
const { describeChapter } = require('../shared/chapter-meta');
const { lastVolume, findMatches } = require('../domain/platform');

class ImportService {
  constructor({ dataDir }) {
    this.store = new WorkspaceStore({ dataDir });
    this.store.load();
    this.automation = new SiteAutomation({
      dataDir,
      log: (level, text) => this.store.log(level, text),
      onClosed: () => {
        if (this.store.state.batch.running) this.store.state.batch.stopRequested = true;
      },
    });
    this.runner = new BatchRunner({
      store: this.store,
      automation: this.automation,
    });
  }

  get state() {
    return this.store.state;
  }

  snapshot() {
    return this.store.snapshot({
      running: this.automation.isRunning(),
      launching: Boolean(this.automation.launching),
    });
  }

  log(level, text) {
    this.store.log(level, text);
  }

  assertHasBook() {
    if (!this.state.book) throw httpError(400, '请先选择目标作品');
  }

  assertBotRunning() {
    if (!this.automation.isRunning()) {
      throw httpError(400, '浏览器未启动，请先点击「打开浏览器并登录」');
    }
  }

  // ------------------------------------------------------------------ browser

  async openBrowser() {
    try {
      await this.automation.launch();
    } catch (error) {
      this.store.log('error', error.message);
      throw httpError(500, error.message);
    }
  }

  async closeBrowser() {
    await this.automation.close();
  }

  async refreshBooks() {
    let result;
    try {
      result = await this.automation.getBooks();
    } catch (error) {
      if (error.login) this.state.login = false;
      throw httpError(400, error.message);
    }
    this.state.login = result.loggedIn;
    this.state.books = result.books || [];
    if (result.loggedIn) this.store.log('info', `已读取作品列表：${this.state.books.length} 部作品`);
    else this.store.log('warn', '尚未登录：请在浏览器窗口中完成登录后重新点击「读取我的作品」');
    return result;
  }

  selectBook(rawId, rawName) {
    const match = String(rawId || '').trim().match(/\d{5,}/);
    if (!match) throw httpError(400, '作品 ID 不正确');
    const id = match[0];
    const found = this.state.books.find((book) => String(book.bookId) === id);
    const name = (rawName && String(rawName).trim()) || (found && found.name) || `作品 ${id}`;
    const oldBookId = this.state.book ? this.state.book.id : null;

    this.state.book = { id, name: name.slice(0, 60) };
    if (oldBookId !== id) {
      this.state.existing = null;
      // 换作品后上一部作品的批次模式与进度全部作废
      this.state.batch = createEmptyBatch();
      for (const chapter of this.state.chapters) {
        chapter.status = 'pending';
        chapter.error = '';
      }
      this.store.persistBatchState();
    }
    this.store.saveSettings();
    this.store.log('info', `已选择目标作品：《${this.state.book.name}》（ID ${id}）`);
    return this.state.book;
  }

  // ------------------------------------------------------------ platform & plan

  async refreshPlatform(force = false) {
    if (!this.state.book) throw new Error('请先选择目标作品');
    if (!this.automation.isRunning()) throw new Error('浏览器未启动，请先打开浏览器并登录');

    const current = this.state.existing;
    const fresh = current &&
      current.bookId === this.state.book.id &&
      Date.now() - current.fetchedAt < LIMITS.catalogCacheMs;
    if (!fresh || force) {
      const fetched = await this.automation.getPlatformChapters(this.state.book.id);
      this.state.existing = { ...fetched, bookId: this.state.book.id, fetchedAt: Date.now() };
    }
    return this.state.existing;
  }

  compilePlan(mode, rawOptions) {
    return compileAdmission({
      mode,
      rawOptions,
      book: this.state.book,
      chapters: this.state.chapters,
      existing: this.state.existing,
      ledger: this.store.ledger,
      now: Date.now(),
    });
  }

  async preflight(mode, options) {
    this.assertHasBook();
    this.assertBotRunning();
    if (!this.state.chapters.length) throw httpError(400, '请先载入本地章节');

    let existing;
    try {
      existing = await this.refreshPlatform(true);
    } catch (error) {
      throw httpError(400, `读取平台章节列表失败：${error.message}。请确认浏览器中登录状态正常。`);
    }
    const plan = this.compilePlan(mode, options);
    plan.summary.existingCount = existing.items.length;
    return plan;
  }

  async startBatch(mode, rawOptions) {
    this.assertHasBook();
    this.assertBotRunning();
    if (!this.state.chapters.length) throw httpError(400, '请先载入本地章节');

    let existing;
    try {
      existing = await this.refreshPlatform(true);
    } catch (error) {
      throw httpError(400, `读取平台章节列表失败：${error.message}。请确认浏览器中登录状态正常。`);
    }

    const logFn = (level, text) => this.store.log(level, text);
    // 先复核上次未知章节；计划不通过时回滚，不留下半更新状态
    const resolved = resolveUnknownChapters({ store: this.store, log: logFn }, mode, existing, { persist: false });
    const plan = this.compilePlan(mode, rawOptions);
    if (!plan.ok) {
      resolved.rollback();
      throw httpError(400, plan.blocking[0] || '导入前检查未通过', {
        blocking: plan.blocking,
        warnings: plan.warnings,
      });
    }
    resolved.commit();

    const skipReasons = new Map(plan.skipped.map((item) => [item.index, item.reason]));
    const queue = [];
    for (const chapter of this.state.chapters) {
      if (chapter.selected === false) continue;
      if (skipReasons.has(chapter.index)) {
        chapter.status = 'skipped';
        chapter.error = skipReasons.get(chapter.index);
        continue;
      }
      if (plan.runnableIndices.includes(chapter.index)) {
        chapter.status = 'pending';
        chapter.error = '';
        queue.push(chapter.index);
      }
    }
    if (!queue.length) {
      throw httpError(400, '没有需要导入的章节（全部已存在或已跳过）');
    }

    this.state.batch = {
      ...createEmptyBatch(),
      running: true,
      mode,
      options: { ...plan.options, slots: plan.slots },
      startedAt: Date.now(),
      queue,
    };
    this.store.persistBatchState();
    this.store.log(
      'info',
      `开始批量导入：${plan.summary.modeLabel} · 待处理 ${queue.length} 章 · 跳过 ${plan.skipped.length} 章`,
    );
    for (const warning of plan.warnings) this.store.log('warn', warning);

    this.runner.run().catch((error) => {
      this.store.log('error', '批量任务异常：' + (error && error.message ? error.message : error));
      this.state.batch.running = false;
    });

    return { queueLength: queue.length, summary: plan.summary };
  }

  stopBatch() {
    if (!this.state.batch.running) return { active: false };
    this.state.batch.stopRequested = true;
    this.store.log('warn', '收到停止请求：将在当前章节处理完成后停止（通常需要几十秒）');
    return { active: true };
  }

  resetProgress() {
    this.state.batch = createEmptyBatch();
    for (const chapter of this.state.chapters) {
      chapter.status = 'pending';
      chapter.error = '';
      chapter.selected = true;
    }
    this.store.persistBatchState();
    this.store.log('info', '已重置本批次的导入状态');
  }

  clearLedger() {
    this.assertHasBook();
    delete this.store.ledger[this.state.book.id];
    this.store.saveLedger();
    this.store.log('info', `已清除《${this.state.book.name}》的历史导入记录`);
  }

  // ----------------------------------------------------------------- chapters

  loadChapters(body) {
    const files = Array.isArray(body.files) ? body.files : [];
    if (!files.length) throw httpError(400, '没有收到任何文件');
    if (files.length > LIMITS.maxUploadFiles) throw httpError(400, '文件数量过多');
    const mode = body.mode === 'single' ? 'single' : 'folder';
    if (mode === 'single' && files.length !== 1) {
      throw httpError(400, '整本文件模式只能选择一个 TXT / MD 文件');
    }

    let parsed;
    let sourceName = '';
    try {
      if (mode === 'single') {
        const file = files[0];
        const bytes = Buffer.from(String(file.b64 || ''), 'base64');
        if (!bytes.length) throw new Error('文件内容为空');
        const decoded = decodeText(bytes);
        sourceName = file.name || '整本文件';
        parsed = splitSingleBook(decoded.text, { sourceName });
        parsed.warnings.unshift({
          level: 'info',
          text: `已按章节标题自动切分《${sourceName}》（编码 ${decoded.encoding}）`,
        });
      } else {
        const decodedFiles = [];
        let totalBytes = 0;
        for (const file of files) {
          const bytes = Buffer.from(String(file.b64 || ''), 'base64');
          totalBytes += bytes.length;
          if (totalBytes > LIMITS.maxFolderUploadBytes) throw new Error('文件总大小过大');
          const decoded = decodeText(bytes);
          decodedFiles.push({
            path: file.path || file.name || '未命名.txt',
            name: file.name || '未命名.txt',
            text: decoded.text,
            encoding: decoded.encoding,
          });
        }
        parsed = readChapterFolder(decodedFiles);
        const first = files[0];
        sourceName = String(body.sourceName || (
          first.path
            ? `${String(first.path).split('/')[0]} 等 ${files.length} 个文件`
            : `${files.length} 个文件`
        ));
      }
    } catch (error) {
      if (error.code === 'NO_HEADING') throw httpError(400, error.message);
      throw httpError(400, '解析章节失败：' + error.message);
    }

    const chapters = parsed.chapters;
    if (!chapters.length) {
      throw httpError(400, '没有解析出任何章节：请检查文件是否为 .txt / .md，或改用另一种导入方式');
    }

    const globalWarnings = (parsed.warnings || []).slice();
    if (body.autoDedupe !== false) {
      const changed = ensureUniqueTitles(chapters);
      if (changed.length) {
        globalWarnings.push({
          level: 'info',
          text: `已自动为 ${changed.length} 个重复标题追加章号后缀（如「${changed[0].from}」→「${changed[0].to}」）`,
        });
      }
    }
    validateChapterList(chapters);

    this.store.replaceChapters(chapters, sourceName);

    let errorCount = 0;
    let warnCount = 0;
    let totalChars = 0;
    for (const chapter of this.state.chapters) {
      totalChars += chapter.chars;
      for (const issue of chapter.issues || []) {
        if (issue.level === 'error') errorCount += 1;
        else if (issue.level === 'warn') warnCount += 1;
      }
    }

    this.store.log(
      'info',
      `已载入 ${sourceName}：共 ${this.state.chapters.length} 章，${totalChars} 字（警告 ${warnCount} 条，错误 ${errorCount} 条）`,
    );
    for (const warning of globalWarnings) {
      this.store.log(warning.level === 'warn' ? 'warn' : 'info', warning.text);
    }

    return {
      count: this.state.chapters.length,
      totalChars,
      warnings: globalWarnings,
      errorChapters: errorCount,
      warnChapters: warnCount,
    };
  }

  chapterDetail(index) {
    const detail = this.store.chapterDetail(index);
    if (!detail) throw httpError(404, '章节不存在');
    return detail;
  }

  setAllSelected(selected) {
    if (!this.state.chapters.length) throw httpError(400, '尚未载入章节');
    for (const chapter of this.state.chapters) chapter.selected = selected;
    this.store.persistBatchState();
  }

  setChapterSelected(index, selected) {
    const chapter = this.state.chapters[index];
    if (!chapter) throw httpError(404, '章节不存在');
    chapter.selected = selected;
    this.store.persistBatchState();
  }

  // ------------------------------------------------------------ diagnostics

  async inspectDrafts() {
    this.assertHasBook();
    this.assertBotRunning();
    let draftInfo;
    try {
      draftInfo = await this.automation.getDraftList(this.state.book.id);
    } catch (error) {
      throw httpError(400, '读取草稿箱失败：' + error.message);
    }

    const drafts = draftInfo.drafts || [];
    const duplicateByChapter = [];
    for (const chapter of this.state.chapters) {
      const count = findMatches(drafts, chapter).length;
      if (count > 1) duplicateByChapter.push({ num: chapter.num, title: chapter.title, count });
    }

    let duplicates = duplicateByChapter;
    if (!duplicates.length) {
      const groups = new Map();
      for (const draft of drafts) {
        const numberKey = draft.num === null || draft.num === undefined ? 'x' : draft.num;
        const key = `${numberKey}|${String(draft.title || '').replace(/\s+/g, '')}`;
        if (!groups.has(key)) groups.set(key, { num: draft.num, title: draft.title || '', count: 0 });
        groups.get(key).count += 1;
      }
      duplicates = [...groups.values()].filter((group) => group.count > 1);
    }

    if (duplicates.length) {
      const list = duplicates.slice(0, 12)
        .map((entry) => `第${entry.num ?? '?'}章「${entry.title}」×${entry.count}`)
        .join('、');
      this.store.log('warn', `草稿箱共 ${draftInfo.total} 条，发现重复：${list}${duplicates.length > 12 ? ' 等' : ''}`);
    } else {
      this.store.log('info', `草稿箱共 ${draftInfo.total} 条，未发现重复草稿`);
    }
    this.store.log(
      'info',
      `草稿箱内容（共 ${draftInfo.total} 条）：${drafts.slice(0, 6).map((draft) => draft.title || '（无标题）').join('；')}${drafts.length > 6 ? ' …' : ''}`,
    );

    return {
      total: draftInfo.total,
      count: drafts.length,
      drafts: drafts.slice(0, 200).map((draft) => ({
        title: draft.title,
        num: draft.num,
        itemId: draft.itemId,
        words: draft.wordNumber,
      })),
      duplicates,
    };
  }

  async syncExisting() {
    this.assertHasBook();
    this.assertBotRunning();
    let info;
    try {
      info = await this.refreshPlatform(true);
    } catch (error) {
      throw httpError(400, '读取平台章节失败：' + error.message);
    }

    const targetVolume = lastVolume(info.volumes || []);
    const volumeText = (info.volumes || []).length
      ? ` · 共 ${info.volumes.length} 卷${targetVolume ? `，新章节将追加到最后一卷「${targetVolume.volume_name || '未命名卷'}」` : ''}`
      : '';
    this.store.log(
      'info',
      `平台《${this.state.book.name}》当前已有 ${info.items.length} 章${volumeText}（来源：${info.source === 'api' ? '接口' : '页面表格'}）`,
    );

    return {
      count: info.items.length,
      source: info.source,
      volumeCount: (info.volumes || []).length,
      targetVolume: targetVolume
        ? { name: targetVolume.volume_name || '', itemCount: targetVolume.item_count }
        : null,
      sample: info.items.slice(0, 8).map((item) => ({ title: item.title, status: item.status })),
    };
  }

  async testFill(index) {
    this.assertHasBook();
    this.assertBotRunning();
    const chapter = this.state.chapters[index];
    if (!chapter) throw httpError(404, '章节不存在');
    this.store.log('info', `试填：${describeChapter(chapter)}（只填入编辑器，不保存、不发布）…`);
    let result;
    try {
      result = await this.automation.testFillChapter(this.state.book.id, chapter);
    } catch (error) {
      this.store.log('error', '试填失败：' + error.message);
      throw httpError(400, '试填失败：' + error.message);
    }
    this.store.log(
      'success',
      `试填完成：请到浏览器窗口检查标题、章节序号与正文。编辑器显示字数 ${result.wordCount}（预期约 ${result.expected}）`,
    );
    return result;
  }

  async shutdown() {
    if (this.state.batch.running) this.state.batch.stopRequested = true;
    try {
      await this.automation.close();
    } catch (_) {
      // 忽略关闭异常
    }
    try {
      this.store.persistBatchState();
      this.store.saveLedger();
    } catch (_) {
      // 忽略落盘异常
    }
  }
}

module.exports = { ImportService };

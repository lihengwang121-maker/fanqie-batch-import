import { $, $$, toast, askConfirm, closeAskConfirm } from './ui.js';
import { request } from './api.js';
import {
  pad2,
  escapeHtml as esc,
  formatInteger as fmtInt,
  formatCharacterCount as fmtChars,
  formatLocalDateTime,
  shortChapterLabel as chapterShort,
  STATUS_META as ST_META,
} from './format.js';

class BatchImportApp {
  constructor() {
    this.state = null;
    this.ui = {
      chapterSig: '',
      booksSig: '',
      sbSig: '',
      bannerSig: '',
      logSeq: -1,
      polling: false,
      disconnected: false,
      pending: new Set(),
      optionsInited: false,
      loadInfo: null,
      modalCtx: null,
      previewSeq: 0,
    };
  }

  // ------------------------------------------------------------ 表单选项

  currentMode() {
    const selected = document.querySelector('input[name="mode"]:checked');
    return selected ? selected.value : 'draft';
  }

  collectOptions() {
    const ai = document.querySelector('input[name="useAi"]:checked');
    return {
      useAi: Boolean(ai && ai.value === 'true'),
      skipDone: $('#skipDone').checked,
      delayMin: Number($('#delayMin').value),
      delayMax: Number($('#delayMax').value),
      maxRetries: Number($('#maxRetries').value),
      schedule: {
        startDate: $('#scheduleDate').value,
        startTime: $('#scheduleTime').value,
        intervalHours: Number($('#scheduleInterval').value),
      },
    };
  }

  applyOptionsToForm(source) {
    if (!source) return;
    const mode = ['draft', 'schedule', 'publish'].includes(source.mode) ? source.mode : 'draft';
    const modeRadio = document.querySelector(`input[name="mode"][value="${mode}"]`);
    if (modeRadio) modeRadio.checked = true;

    const aiValue = source.useAi ? 'true' : 'false';
    const aiRadio = document.querySelector(`input[name="useAi"][value="${aiValue}"]`);
    if (aiRadio) aiRadio.checked = true;

    if (source.delayMin !== undefined && source.delayMin !== null) $('#delayMin').value = source.delayMin;
    if (source.delayMax !== undefined && source.delayMax !== null) $('#delayMax').value = source.delayMax;
    if (source.maxRetries !== undefined && source.maxRetries !== null) $('#maxRetries').value = source.maxRetries;
    if (source.skipDone !== undefined) $('#skipDone').checked = source.skipDone !== false;

    if (source.schedule) {
      if (source.schedule.startDate) $('#scheduleDate').value = source.schedule.startDate;
      if (source.schedule.startTime) $('#scheduleTime').value = source.schedule.startTime;
      const interval = source.schedule.intervalHours;
      if (interval !== undefined && interval !== null && interval !== '') {
        $('#scheduleInterval').value = interval;
      }
    }
  }

  saveOptionsLocal() {
    try {
      localStorage.setItem('fq_options', JSON.stringify({
        mode: this.currentMode(),
        ...this.collectOptions(),
      }));
    } catch (_) {
      // 本地存储不可用时忽略偏好保存
    }
  }

  initOptions() {
    let source = null;
    if (this.state && this.state.batch && this.state.batch.mode && this.state.batch.options) {
      source = { mode: this.state.batch.mode, ...this.state.batch.options };
    } else {
      try {
        source = JSON.parse(localStorage.getItem('fq_options') || 'null');
      } catch (_) {
        source = null;
      }
    }
    if (source) this.applyOptionsToForm(source);

    if (!$('#scheduleDate').value) {
      const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
      $('#scheduleDate').value = `${tomorrow.getFullYear()}-${pad2(tomorrow.getMonth() + 1)}-${pad2(tomorrow.getDate())}`;
    }
    this.updateModeUI();
    this.saveOptionsLocal();
  }

  // ---------------------------------------------------------------- 状态渲染

  applyState(state) {
    if (!state) return;
    this.state = state;
    this.ui.disconnected = false;

    if (!this.ui.optionsInited) {
      this.ui.optionsInited = true;
      this.initOptions();
    }

    this.renderHeader();
    this.renderStepper();
    this.renderBooks();
    this.renderSelectedBook();
    this.renderChapters();
    this.renderControls();
    this.updateModeUI();
    this.renderProgress();
    this.renderLogs();
  }

  renderHeader() {
    const S = this.state;
    if (!S) return;

    const browserPill = $('#pillBrowser');
    if (this.ui.disconnected) {
      browserPill.className = 'pill pill-red';
      browserPill.textContent = '本地服务已断开';
    } else if (S.batch.running) {
      browserPill.className = 'pill pill-blue';
      browserPill.textContent = '批量导入中';
    } else if (S.browser.running) {
      browserPill.className = 'pill pill-green';
      browserPill.textContent = '浏览器已启动';
    } else if (S.browser.launching) {
      browserPill.className = 'pill pill-orange';
      browserPill.textContent = '浏览器启动中…';
    } else {
      browserPill.className = 'pill pill-off';
      browserPill.textContent = '浏览器未启动';
    }

    const loginPill = $('#pillLogin');
    if (!S.browser.running) {
      loginPill.className = 'pill pill-off';
      loginPill.textContent = '未登录';
    } else if (S.login === true) {
      loginPill.className = 'pill pill-green';
      loginPill.textContent = '已登录';
    } else if (S.login === false) {
      loginPill.className = 'pill pill-orange';
      loginPill.textContent = '未登录';
    } else {
      loginPill.className = 'pill pill-off';
      loginPill.textContent = '登录状态待确认';
    }

    const bookPill = $('#pillBook');
    if (S.book) {
      bookPill.className = 'pill pill-blue';
      bookPill.textContent = `《${S.book.name}》`;
      bookPill.title = `作品 ID ${S.book.id}`;
    } else {
      bookPill.className = 'pill pill-off';
      bookPill.textContent = '未选择作品';
      bookPill.title = '';
    }
  }

  renderStepper() {
    const S = this.state;
    if (!S) return;
    const counts = S.counts || {};
    const batch = S.batch || {};
    const completed = [
      Boolean(S.browser.running && S.login === true),
      Boolean(S.book),
      Boolean(S.chapters && S.chapters.length > 0),
      Boolean(
        batch.mode || batch.startedAt || batch.finishedAt ||
        ((counts.ok || 0) + (counts.failed || 0) + (counts.skipped || 0) > 0),
      ),
    ];
    let currentStep = completed.findIndex((done) => !done);
    if (currentStep === -1) currentStep = 3;
    $$('#stepper .step-pill').forEach((element) => {
      const index = Number(element.dataset.step) - 1;
      element.classList.toggle('done', Boolean(completed[index]));
      element.classList.toggle('current', index === currentStep);
    });
  }

  renderBooks() {
    const S = this.state;
    if (!S) return;
    const box = $('#bookList');
    const signature = JSON.stringify([S.books, S.book && S.book.id, S.batch.running]);
    if (signature === this.ui.booksSig) return;
    this.ui.booksSig = signature;

    if (!S.books.length) {
      box.innerHTML = '';
      return;
    }

    box.innerHTML = S.books.map((book) => {
      const selected = S.book && String(S.book.id) === String(book.bookId);
      const meta = [`ID ${esc(book.bookId)}`];
      if (book.chapters) meta.push(`${esc(book.chapters)} 章`);
      if (book.words) meta.push(`${esc(book.words)} 字`);
      if (book.status) meta.push(esc(book.status));
      return `<div class="book-item ${selected ? 'selected' : ''}" data-book-id="${esc(book.bookId)}" data-book-name="${esc(book.name)}">
        <span class="book-radio"></span>
        <div class="book-main">
          <div class="book-name">${esc(book.name)}</div>
          <div class="book-meta">${meta.join(' · ')}</div>
        </div>
      </div>`;
    }).join('');
  }

  renderSelectedBook() {
    const S = this.state;
    if (!S) return;
    const box = $('#selectedBookBox');
    if (!S.book) {
      box.hidden = true;
      box.innerHTML = '';
      this.ui.sbSig = '';
      return;
    }

    const signature = JSON.stringify([
      S.book,
      S.existing,
      S.batch.running,
      this.ui.pending.has('existing'),
      this.ui.pending.has('drafts'),
      S.browser.running,
    ]);
    if (signature === this.ui.sbSig) return;
    this.ui.sbSig = signature;
    box.hidden = false;

    const existing = S.existing;
    let syncText = existing ? `平台已有 ${existing.count} 章` : '尚未同步平台章节';
    if (existing && existing.volumeCount) syncText += ` · 共 ${existing.volumeCount} 卷`;
    if (existing && existing.targetVolume) {
      const volumeName = existing.targetVolume.name || '未命名卷';
      syncText += ` · 新章将追加到最后一卷「${volumeName}」`;
    }

    const busy = this.ui.pending.has('existing') || this.ui.pending.has('drafts');
    const canSync = S.browser.running && !S.batch.running && !busy;
    box.innerHTML = `
      <span class="sb-name">当前作品：《${esc(S.book.name)}》</span>
      <span class="sb-meta">ID ${esc(S.book.id)} · ${esc(syncText)}</span>
      <span class="spacer"></span>
      <button class="btn btn-small" id="btnCheckDrafts" ${canSync ? '' : 'disabled'}>${this.ui.pending.has('drafts') ? '读取中…' : '查看草稿箱'}</button>
      <button class="btn btn-small" id="btnSyncExisting" ${canSync ? '' : 'disabled'}>${this.ui.pending.has('existing') ? '同步中…' : '刷新平台章节'}</button>
    `;
    const syncButton = $('#btnSyncExisting');
    if (syncButton) syncButton.onclick = () => this.syncExisting(false);
    const draftsButton = $('#btnCheckDrafts');
    if (draftsButton) draftsButton.onclick = () => this.checkDrafts();
  }

  renderChapters() {
    const S = this.state;
    if (!S) return;
    const chapters = S.chapters || [];
    const area = $('#chapterArea');
    const empty = $('#emptyChapters');

    if (!chapters.length) {
      area.hidden = true;
      empty.hidden = false;
      this.ui.chapterSig = '';
      $('#chapterStats').textContent = '';
      return;
    }

    empty.hidden = true;
    area.hidden = false;

    const signature = JSON.stringify([
      S.batch.running,
      S.batchId,
      this.ui.pending.has('testfill'),
      chapters.map((chapter) => [
        chapter.index,
        chapter.num,
        chapter.title,
        chapter.volume || '',
        chapter.chars,
        chapter.selected,
        chapter.status,
        chapter.error,
        chapter.ledgerDone,
        (chapter.issues || []).map((issue) => `${issue.level}:${issue.text}`),
      ]),
    ]);
    if (signature === this.ui.chapterSig) return;
    this.ui.chapterSig = signature;

    const tbody = $('#chapterTbody');
    const wrap = tbody.closest('.table-wrap');
    const previousScrollTop = wrap ? wrap.scrollTop : 0;
    const rowDisabled = S.batch.running || this.ui.pending.has('testfill');

    tbody.innerHTML = chapters.map((chapter) => {
      const meta = ST_META[chapter.status] || ST_META.pending;
      const issues = chapter.issues || [];
      const errors = issues.filter((issue) => issue.level === 'error');
      const warnings = issues.filter((issue) => issue.level === 'warn');

      let issueHtml = '';
      if (errors.length) {
        issueHtml += `<span class="issue err" title="${esc(issues.map((issue) => issue.text).join('\n'))}">✕ ${esc(errors[0].text)}${errors.length > 1 ? ` +${errors.length - 1}` : ''}</span>`;
      } else if (warnings.length) {
        issueHtml += `<span class="issue" title="${esc(warnings.map((issue) => issue.text).join('\n'))}">⚠ ${esc(warnings[0].text)}${warnings.length > 1 ? ` +${warnings.length - 1}` : ''}</span>`;
      }

      const rowError = chapter.error
        ? `<div class="row-error" title="${esc(chapter.error)}">${esc(chapter.error)}</div>`
        : '';
      const ledgerNote = chapter.ledgerDone && chapter.status === 'pending'
        ? '<span class="ledger-note" title="本工具记录该章此前已成功导入">上次已成功</span>'
        : '';
      const disableAttr = rowDisabled ? 'disabled' : '';

      return `<tr class="row-${chapter.status}" data-index="${chapter.index}">
        <td><input type="checkbox" class="chk-row" data-index="${chapter.index}" ${chapter.selected ? 'checked' : ''} ${disableAttr}></td>
        <td class="c-idx">${chapter.index + 1}</td>
        <td class="c-num">${chapter.num === null || chapter.num === undefined ? '<span class="muted">—</span>' : esc(chapter.num)}</td>
        <td class="c-title"><span class="cell-title" data-act="preview" data-index="${chapter.index}" title="${esc(chapter.title)}（点击预览）">${chapter.volume ? `<span class="vol-tag" title="本地卷标识">${esc(chapter.volume)}</span>` : ''}${esc(chapter.title)}</span></td>
        <td class="c-chars">${fmtInt(chapter.chars)}</td>
        <td class="c-status"><span class="status-chip s-${chapter.status}">${meta.label}</span>${ledgerNote}${issueHtml}${rowError}</td>
        <td class="c-act">
          <button class="act-link" data-act="preview" data-index="${chapter.index}">预览</button>
          <button class="act-link" data-act="testfill" data-index="${chapter.index}" ${disableAttr}>试填</button>
        </td>
      </tr>`;
    }).join('');

    if (wrap) wrap.scrollTop = previousScrollTop;

    const selectedCount = chapters.filter((chapter) => chapter.selected !== false).length;
    const totalChars = chapters.reduce((sum, chapter) => sum + (chapter.chars || 0), 0);
    $('#chapterStats').textContent = `共 ${chapters.length} 章 · 合计 ${fmtChars(totalChars)} · 已选 ${selectedCount} 章`;

    const checkAll = $('#checkAll');
    checkAll.checked = selectedCount === chapters.length && chapters.length > 0;
    checkAll.indeterminate = selectedCount > 0 && selectedCount < chapters.length;
  }

  renderControls() {
    const S = this.state;
    if (!S) return;
    const running = S.batch.running;
    const browser = S.browser.running;
    const pending = (key) => this.ui.pending.has(key);

    const openButton = $('#btnOpenBrowser');
    if (S.browser.launching || pending('open')) {
      openButton.textContent = '正在启动…';
      openButton.disabled = true;
    } else if (browser) {
      openButton.textContent = '重新打开作家后台';
      openButton.disabled = running;
    } else {
      openButton.textContent = '打开浏览器';
      openButton.disabled = false;
    }

    const closeButton = $('#btnCloseBrowser');
    closeButton.hidden = !browser;
    closeButton.disabled = running || pending('open');

    $('#browserHint').textContent = browser
      ? (S.login === true ? '已登录，可在浏览器窗口中继续操作' : '浏览器已打开：请在弹出的窗口中登录番茄作家后台')
      : '点击后会在独立的 Chrome 窗口中打开作家后台';

    const booksButton = $('#btnRefreshBooks');
    booksButton.disabled = !browser || running || pending('books');
    booksButton.textContent = pending('books') ? '读取中…' : '读取我的作品';

    let booksHint = '';
    if (!browser) booksHint = '请先打开浏览器';
    else if (S.login === false) booksHint = '尚未登录：请先在浏览器窗口中完成登录';
    else if (S.login === null) booksHint = '点击后自动检查登录状态并读取作品';
    else if (S.books.length) booksHint = `已读取 ${S.books.length} 部作品`;
    $('#booksHint').textContent = booksHint;

    $('#manualBookId').disabled = running || pending('book');
    $('#btnUseManualBook').disabled = running || pending('book');

    const loadBusy = pending('load');
    $('#folderInput').disabled = loadBusy || running;
    $('#singleInput').disabled = loadBusy || running;
    $('#uploadFolderBox').classList.toggle('loading', loadBusy || running);
    $('#uploadSingleBox').classList.toggle('loading', loadBusy || running);

    $$('input[name="mode"]').forEach((element) => { element.disabled = running; });
    $$('input[name="useAi"]').forEach((element) => {
      element.disabled = running || this.currentMode() === 'draft';
    });
    ['scheduleDate', 'scheduleTime', 'scheduleInterval', 'delayMin', 'delayMax', 'maxRetries', 'skipDone']
      .forEach((id) => {
        const element = $('#' + id);
        if (element) element.disabled = running;
      });

    const selectedCount = S.chapters.filter((chapter) => chapter.selected !== false).length;
    const canStartBase = browser && Boolean(S.book) && S.chapters.length > 0 && selectedCount > 0;
    const precheckBusy = pending('preflight') || pending('start');

    const startButton = $('#btnStart');
    startButton.hidden = running || S.canResume;
    startButton.disabled = running || precheckBusy || !canStartBase;
    startButton.textContent = precheckBusy && !S.canResume ? '正在检查…' : '开始批量导入';

    const resumeButton = $('#btnResume');
    resumeButton.hidden = !(S.canResume && !running);
    resumeButton.disabled = precheckBusy || !browser;
    resumeButton.textContent = precheckBusy ? '正在检查…' : '继续导入';

    const stopButton = $('#btnStop');
    stopButton.hidden = !running;
    stopButton.disabled = pending('stop') || S.batch.stopRequested;
    stopButton.textContent = S.batch.stopRequested ? '正在停止…' : '停止';

    let hint = '';
    if (running) {
      hint = S.batch.stopRequested
        ? '已请求停止：将在当前章节处理完后停止'
        : '批量导入进行中，请勿手动操作同一个浏览器窗口';
    } else if (!browser) {
      hint = '第 1 步：先打开浏览器并登录';
    } else if (!S.book) {
      hint = '第 2 步：选择目标作品';
    } else if (!S.chapters.length) {
      hint = '第 3 步：载入本地章节';
    } else if (!selectedCount) {
      hint = '第 3 步：请至少勾选一个章节';
    }
    $('#startHint').textContent = hint;

    const testFirstButton = $('#btnTestFillFirst');
    testFirstButton.disabled = running || pending('testfill') || !browser || !S.book || selectedCount === 0;
    testFirstButton.textContent = pending('testfill') ? '试填中…' : '试填第 1 个选中章节';

    $('#btnResetBatch').disabled = running || pending('reset') || !S.chapters.length;
    $('#btnClearLedger').disabled = running || pending('ledger') || !S.book;
    $('#checkAll').disabled = running || !S.chapters.length || pending('selectall');

    const loadInfoBox = $('#loadInfo');
    if (this.ui.loadInfo && this.ui.loadInfo.text) {
      loadInfoBox.hidden = false;
      loadInfoBox.textContent = this.ui.loadInfo.text;
      loadInfoBox.className = 'load-info' + (this.ui.loadInfo.kind === 'error' ? ' error' : '');
    } else {
      loadInfoBox.hidden = true;
    }
  }

  updateModeUI() {
    const mode = this.currentMode();
    $('#scheduleBox').hidden = mode !== 'schedule';
    $('#aiBox').hidden = mode === 'draft';
    this.renderSchedulePreview();
  }

  renderSchedulePreview() {
    const box = $('#schedulePreview');
    if (!box) return;
    const dateValue = $('#scheduleDate').value;
    const timeValue = $('#scheduleTime').value;
    const interval = Number($('#scheduleInterval').value);

    if (!dateValue || !timeValue || !Number.isFinite(interval) || interval <= 0) {
      box.textContent = '请填写起始日期、时间与发布间隔';
      return;
    }

    const start = new Date(`${dateValue}T${timeValue}:00`);
    if (Number.isNaN(start.getTime())) {
      box.textContent = '日期或时间格式不正确';
      return;
    }

    const selectedCount = this.state
      ? this.state.chapters.filter((chapter) => chapter.selected !== false).length
      : 0;
    if (!selectedCount) {
      box.textContent = '载入并勾选章节后，这里会显示排期示例';
      return;
    }

    const parts = [];
    for (let i = 0; i < Math.min(3, selectedCount); i += 1) {
      parts.push(`第 ${i + 1} 章 ${formatLocalDateTime(new Date(start.getTime() + i * interval * 3600000))}`);
    }
    let text = `示例：${parts.join(' → ')}`;
    if (selectedCount > 3) {
      text += ` → … → 第 ${selectedCount} 章 ${formatLocalDateTime(new Date(start.getTime() + (selectedCount - 1) * interval * 3600000))}`;
    }
    box.textContent = text;
  }

  renderProgress() {
    const S = this.state;
    if (!S) return;
    const counts = S.counts || {};
    const batch = S.batch || {};
    const hasRun = Boolean(
      batch.startedAt || batch.finishedAt || batch.mode || batch.pauseReason ||
      ((counts.ok || 0) + (counts.failed || 0) + (counts.skipped || 0) + (counts.unknown || 0) > 0),
    );

    const emptyBox = $('#progressEmpty');
    const bodyBox = $('#progressBody');
    const modeBadge = $('#batchModeBadge');

    if (batch.mode) {
      const badgeMap = {
        draft: ['仅存草稿', 'badge-green'],
        schedule: ['定时发布', 'badge-blue'],
        publish: ['立即发布', 'badge-red'],
      };
      const entry = badgeMap[batch.mode] || [batch.mode, ''];
      modeBadge.hidden = false;
      modeBadge.textContent = entry[0];
      modeBadge.className = `badge ${entry[1]}`;
    } else {
      modeBadge.hidden = true;
    }

    if (!hasRun && !batch.running) {
      emptyBox.hidden = false;
      bodyBox.hidden = true;
      $('#progressPct').textContent = '0%';
      $('#progressBar').classList.remove('running');
      return;
    }

    emptyBox.hidden = true;
    bodyBox.hidden = false;

    const total = counts.total || 0;
    const done = (counts.ok || 0) + (counts.failed || 0) + (counts.skipped || 0);
    const percent = total ? Math.round((done / total) * 100) : 0;
    $('#progressFill').style.width = `${percent}%`;
    $('#progressPct').textContent = `${percent}%`;
    $('#progressBar').classList.toggle('running', Boolean(batch.running));

    let text;
    if (batch.running) {
      const current = batch.currentIndex !== null && batch.currentIndex !== undefined
        ? S.chapters[batch.currentIndex]
        : null;
      text = current
        ? `正在处理：第 ${current.num === null || current.num === undefined ? current.index + 1 : current.num} 章《${current.title}》 · 本批队列 ${batch.queueLength || '?'} 章`
        : `正在准备… 本批队列 ${batch.queueLength || '?'} 章`;
      if (batch.stopRequested) text += '（已请求停止，等待本章结束）';
    } else {
      text = `整体进度 ${done} / ${total}`;
      if (batch.queueLength) text += ` · 最近批次队列 ${batch.queueLength} 章`;
      if (batch.finishedAt) {
        text += ` · 结束于 ${new Date(batch.finishedAt).toLocaleTimeString('zh-CN', { hour12: false })}`;
      }
    }
    $('#progressText').textContent = text;

    let stats = `<span class="stat s-ok">成功 <b>${counts.ok || 0}</b></span>`
      + `<span class="stat s-failed">失败 <b>${counts.failed || 0}</b></span>`
      + `<span class="stat s-skipped">跳过 <b>${counts.skipped || 0}</b></span>`
      + `<span class="stat">待处理 <b>${counts.pending || 0}</b></span>`;
    if (counts.unknown) stats += `<span class="stat s-unknown">待核实 <b>${counts.unknown}</b></span>`;
    if (counts.running) stats += `<span class="stat s-unknown">进行中 <b>${counts.running}</b></span>`;
    $('#statRow').innerHTML = stats;

    const banner = $('#pauseBanner');
    const bannerSignature = JSON.stringify([batch.running, batch.pauseReason, batch.stoppedReason, S.canResume]);
    if (bannerSignature !== this.ui.bannerSig) {
      this.ui.bannerSig = bannerSignature;
      if (!batch.running && batch.pauseReason) {
        banner.hidden = false;
        const isError = ['crashed', 'daily_limit', 'chapter_failed'].includes(batch.stoppedReason);
        banner.className = 'pause-banner' + (isError ? ' error' : '');
        banner.innerHTML = `<div>${esc(batch.pauseReason)}</div>${S.canResume ? '<button class="btn btn-small btn-warn" id="bannerResume">继续导入</button>' : ''}`;
        const resumeButton = $('#bannerResume');
        if (resumeButton) resumeButton.onclick = () => this.resumeFlow();
      } else {
        banner.hidden = true;
        banner.innerHTML = '';
      }
    }
  }

  renderLogs() {
    const S = this.state;
    if (!S) return;
    const logs = S.logs || [];
    const lastSeq = logs.length ? logs[logs.length - 1].seq : 0;
    const signature = `${logs.length}:${lastSeq}`;
    if (signature === this.ui.logSeq) return;
    this.ui.logSeq = signature;

    const box = $('#logBox');
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    if (!logs.length) {
      box.innerHTML = '<div class="log-empty">等待操作…</div>';
      $('#logCount').textContent = '';
      return;
    }

    box.innerHTML = logs.map((line) => (
      `<div class="log-line log-${esc(line.level)}"><span class="log-t">${esc(line.t)}</span><span class="log-x">${esc(line.text)}</span></div>`
    )).join('');
    $('#logCount').textContent = `${logs.length} 条`;
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }

  // ---------------------------------------------------------------- 弹窗

  closeConfirmModal() {
    $('#confirmModal').hidden = true;
    this.ui.modalCtx = null;
  }

  showPlanModal(plan, ctx) {
    const S = this.state;
    const summary = plan.summary || {};
    const requireAck = ctx.mode !== 'draft';
    const isResume = Boolean(ctx.isResume);
    $('#confirmTitle').textContent = plan.ok
      ? (isResume ? '确认继续导入' : '确认开始导入')
      : '还不能开始';

    const sections = [];
    if (!plan.ok) {
      const blocking = plan.blocking || [];
      sections.push(`<div class="plan-section block"><h4>请先处理以下问题</h4><ul>${blocking.map((item) => `<li>${esc(item)}</li>`).join('')}</ul></div>`);
    } else {
      sections.push(`<div class="plan-grid">
        <div class="plan-cell"><div class="k">导入模式</div><div class="v">${esc(summary.modeLabel || '')}</div></div>
        <div class="plan-cell"><div class="k">待导入</div><div class="v">${summary.runnable ?? 0} <small>章</small></div></div>
        <div class="plan-cell"><div class="k">将跳过</div><div class="v">${summary.skipped ?? 0} <small>章</small></div></div>
        <div class="plan-cell"><div class="k">合计字数</div><div class="v">${esc(fmtChars(summary.totalChars || 0))}</div></div>
      </div>`);
      sections.push(`<div class="plan-line"><b>目标作品：</b>${esc(S.book ? `《${S.book.name}》` : '')}（ID ${esc(S.book ? S.book.id : '')}） · 平台当前已有 ${summary.existingCount ?? '-'} 章</div>`);
      if (summary.targetVolume) {
        const target = summary.targetVolume;
        const countText = target.itemCount !== null && target.itemCount !== undefined
          ? `当前 ${target.itemCount} 章`
          : '卷内章数未知';
        sections.push(`<div class="plan-line"><b>新章节去向：</b>追加到全书最后一卷「${esc(target.name || '未命名卷')}」（${esc(countText)}）</div>`);
      } else {
        sections.push('<div class="plan-line"><b>新章节去向：</b>追加到全书末尾（未读取到平台分卷信息）</div>');
      }
      if (summary.localVolumes && summary.localVolumes.length) {
        sections.push(`<div class="plan-line"><b>本批卷标识：</b>${summary.localVolumes.map((volume) => `${esc(volume.label)}（${volume.count} 章）`).join('、')}</div>`);
      }
      if (summary.first) {
        sections.push(`<div class="plan-line"><b>导入范围：</b>${esc(summary.first)}${summary.last && summary.last !== summary.first ? ` ～ ${esc(summary.last)}` : ''}</div>`);
      }
      if (summary.mode === 'schedule' && summary.schedule && summary.schedule.first) {
        sections.push(`<div class="plan-line"><b>定时排期：</b>第 1 章 ${esc(summary.schedule.first.date)} ${esc(summary.schedule.first.time)} → 最后 1 章 ${esc(summary.schedule.last.date)} ${esc(summary.schedule.last.time)}（每 ${esc(ctx.options.schedule.intervalHours)} 小时 1 章）</div>`);
      }
      if (summary.mode !== 'draft') {
        sections.push(`<div class="plan-line"><b>AI 声明：</b>${ctx.options.useAi ? '是（使用过 AI 辅助）' : '否（纯人工创作）'} · <b>章节间隔：</b>${ctx.options.delayMin}–${ctx.options.delayMax} 秒</div>`);
      }

      const skipped = plan.skipped || [];
      if (skipped.length) {
        const lines = skipped.slice(0, 8).map((item) => {
          const chapter = S.chapters[item.index];
          return `<li>${esc(chapter ? chapterShort(chapter) : `第 ${item.index + 1} 个章节`)}：${esc(item.reason)}</li>`;
        });
        if (skipped.length > 8) lines.push(`<li>…还有 ${skipped.length - 8} 章被跳过</li>`);
        sections.push(`<div class="plan-section skip"><h4>将跳过的章节（${skipped.length}）</h4><ul>${lines.join('')}</ul></div>`);
      }

      const warnings = plan.warnings || [];
      if (warnings.length) {
        const totalWarnings = plan.warningsTotal ?? warnings.length;
        const lines = warnings.slice(0, 12).map((warning) => `<li>${esc(warning)}</li>`);
        if (totalWarnings > 12) lines.push(`<li>…还有 ${totalWarnings - 12} 条，详见运行日志</li>`);
        sections.push(`<div class="plan-section warn"><h4>注意事项（${totalWarnings}）</h4><ul>${lines.join('')}</ul></div>`);
      }

      if (ctx.mode === 'publish') {
        sections.push('<div class="plan-note red"><b>立即发布不可撤销：</b>章节发布后无法删除，且只能追加到书末。若中途失败，整批会立即停止，避免章节顺序出现缺口。请确认章节顺序与内容无误。</div>');
      } else if (ctx.mode === 'schedule') {
        sections.push('<div class="plan-note"><b>定时发布：</b>新章节依然按创建顺序追加到书末，只是按设置的未来时间公开。平台每日 / 每月发布字数限额同样适用。</div>');
      } else {
        sections.push('<div class="plan-note"><b>仅存草稿：</b>逐章保存到作品草稿箱，不发布、不影响排序；每章只保存一次，批次结束会用草稿箱列表核对遗漏与重复。</div>');
      }

      if (requireAck) {
        sections.push(`<label class="ack-row"><input type="checkbox" id="ackCheck"><span>我已确认作品与章节无误；了解<b>${ctx.mode === 'publish' ? '发布后无法删除' : '定时发布按创建顺序入队'}</b>，且「是否使用AI」声明（${ctx.options.useAi ? '是' : '否'}）属实。</span></label>`);
      }
    }

    $('#confirmBody').innerHTML = sections.join('');
    $('#confirmBody').scrollTop = 0;
    $('#confirmFoot').innerHTML = plan.ok
      ? `<button class="btn" id="planCancel">取消</button><button class="btn btn-primary" id="planConfirm" ${requireAck ? 'disabled' : ''}>${isResume ? '确认继续导入' : '确认开始导入'}</button>`
      : '<button class="btn" id="planCancel">关闭</button>';

    this.ui.modalCtx = { plan, ctx };
    $('#confirmModal').hidden = false;

    const cancelButton = $('#planCancel');
    if (cancelButton) cancelButton.onclick = () => this.closeConfirmModal();
    const ack = $('#ackCheck');
    const confirmButton = $('#planConfirm');
    if (ack && confirmButton) ack.onchange = () => { confirmButton.disabled = !ack.checked; };
    if (confirmButton) confirmButton.onclick = () => this.doStart(ctx, confirmButton);
  }

  async doStart(ctx, button) {
    if (this.ui.pending.has('start')) return;
    this.ui.pending.add('start');
    button.disabled = true;
    button.textContent = '正在启动…';

    const oldError = $('#planError');
    if (oldError) oldError.remove();

    try {
      const result = await request('/api/batch/start', { mode: ctx.mode, options: ctx.options });
      this.saveOptionsLocal();
      this.closeConfirmModal();
      toast(`已开始导入：本批待处理 ${result.queueLength} 章`, 'success');
      if (result.state) this.applyState(result.state);
    } catch (error) {
      const box = document.createElement('div');
      box.id = 'planError';
      box.className = 'plan-error';
      let message = error.message || '启动失败';
      if (error.data && Array.isArray(error.data.blocking) && error.data.blocking.length) {
        message = error.data.blocking.join('；');
      }
      box.textContent = message;
      $('#confirmBody').appendChild(box);
      $('#confirmBody').scrollTop = $('#confirmBody').scrollHeight;
      button.disabled = false;
      button.textContent = ctx.isResume ? '确认继续导入' : '确认开始导入';
    } finally {
      this.ui.pending.delete('start');
      this.renderControls();
    }
  }

  // ---------------------------------------------------------------- 操作流程

  async poll() {
    if (this.ui.polling) return;
    this.ui.polling = true;
    try {
      const result = await request('/api/state');
      this.applyState(result.state);
    } catch (_) {
      if (!this.ui.disconnected) {
        this.ui.disconnected = true;
        this.renderHeader();
      }
    } finally {
      this.ui.polling = false;
    }
  }

  async openBrowser() {
    if (this.ui.pending.has('open')) return;
    this.ui.pending.add('open');
    this.renderControls();
    try {
      const result = await request('/api/browser/open', {});
      this.applyState(result.state);
      toast('浏览器已打开：请在弹出的 Chrome 窗口中登录番茄作家后台', 'info');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      this.ui.pending.delete('open');
      this.renderControls();
    }
  }

  async closeBrowser() {
    if (this.ui.pending.has('open')) return;
    const confirmed = await askConfirm(
      '关闭浏览器',
      '确定关闭用于自动化的浏览器窗口吗？\n\n如果正在批量导入请先点击「停止」。',
      { confirmText: '关闭浏览器' },
    );
    if (!confirmed) return;

    this.ui.pending.add('open');
    this.renderControls();
    try {
      const result = await request('/api/browser/close', {});
      this.applyState(result.state);
      toast('浏览器已关闭', 'info');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      this.ui.pending.delete('open');
      this.renderControls();
    }
  }

  async refreshBooks() {
    if (this.ui.pending.has('books')) return;
    this.ui.pending.add('books');
    this.renderControls();
    try {
      const result = await request('/api/books/refresh', {});
      this.applyState(result.state);
      if (result.loggedIn) toast(`已读取作品列表：${result.books.length} 部`, 'success');
      else toast('尚未登录：请先在浏览器窗口里完成登录，然后再次点击「读取我的作品」', 'warn');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      this.ui.pending.delete('books');
      this.renderControls();
    }
  }

  async selectBook(id, name) {
    if (!id || !/^\d{5,}$/.test(String(id))) {
      toast('作品 ID 不正确（应为数字，或粘贴章节管理页链接）', 'error');
      return;
    }
    if (this.ui.pending.has('book') || (this.state && this.state.batch.running)) return;
    this.ui.pending.add('book');
    this.renderControls();
    try {
      const result = await request('/api/book/select', { bookId: id, name });
      this.applyState(result.state);
      toast(`已选择《${result.state.book.name}》`, 'success');
      this.syncExisting(true);
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      this.ui.pending.delete('book');
      this.renderControls();
    }
  }

  async checkDrafts() {
    const S = this.state;
    if (this.ui.pending.has('drafts') || !S || !S.book || !S.browser.running || S.batch.running) return;
    this.ui.pending.add('drafts');
    this.renderSelectedBook();
    this.renderControls();
    try {
      const result = await request('/api/book/drafts', {});
      if (result.duplicates && result.duplicates.length) {
        const list = result.duplicates.slice(0, 5).map((item) => `第${item.num ?? '?'}章×${item.count}`).join('、');
        toast(`草稿箱共 ${result.total} 条，发现重复草稿：${list}${result.duplicates.length > 5 ? ' 等' : ''}（详见运行日志）`, 'warn');
      } else {
        toast(`草稿箱共 ${result.total} 条，未发现重复草稿`, 'success');
      }
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      this.ui.pending.delete('drafts');
      this.renderSelectedBook();
      this.renderControls();
    }
  }

  async syncExisting(silent) {
    const S = this.state;
    if (this.ui.pending.has('existing') || !S || !S.book || !S.browser.running) return;
    this.ui.pending.add('existing');
    this.renderControls();
    this.renderSelectedBook();
    try {
      const result = await request('/api/book/existing', {});
      this.applyState(result.state);
      if (!silent) toast(`平台已有 ${result.count} 章（来源：${result.source === 'api' ? '接口' : '页面表格'}）`, 'success');
    } catch (error) {
      if (!silent) toast(error.message, 'error');
    } finally {
      this.ui.pending.delete('existing');
      this.renderControls();
      this.renderSelectedBook();
    }
  }

  readFileAsBase64(file) {
    return file.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const chunkSize = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize));
      }
      return btoa(binary);
    });
  }

  async handleLoad(mode, fileList) {
    if (this.ui.pending.has('load') || (this.state && this.state.batch.running)) return;
    const allFiles = Array.from(fileList || []);
    let picked;

    if (mode === 'single') {
      const file = allFiles[0];
      if (!file) return;
      if (!/\.(txt|md|markdown)$/i.test(file.name)) {
        toast('请选择 .txt / .md 文件', 'error');
        return;
      }
      picked = [file];
    } else {
      picked = allFiles.filter((file) => {
        const relativePath = file.webkitRelativePath || file.name;
        if (!/\.(txt|md|markdown)$/i.test(file.name)) return false;
        if (file.name.startsWith('.') || file.name.startsWith('._')) return false;
        if (/(^|\/)__MACOSX\//.test(relativePath)) return false;
        if (/Thumbs\.db$/i.test(file.name)) return false;
        return true;
      });
      if (!picked.length) {
        toast('所选文件夹里没有 .txt / .md 文件', 'error');
        return;
      }
      if (picked.length > 5000) {
        toast('文件数量超过 5000 个，请分批导入', 'error');
        return;
      }
    }

    this.ui.pending.add('load');
    this.ui.loadInfo = { text: '正在读取文件…', kind: 'info' };
    this.renderControls();

    try {
      const payload = [];
      let totalBytes = 0;
      for (let i = 0; i < picked.length; i += 1) {
        const file = picked[i];
        if (i % 3 === 0 || picked.length <= 20) {
          this.ui.loadInfo = { text: `正在读取文件 ${i + 1}/${picked.length}：${file.name}`, kind: 'info' };
          this.renderControls();
        }
        const base64 = await this.readFileAsBase64(file);
        totalBytes += file.size;
        if (totalBytes > 240 * 1024 * 1024) throw new Error('文件总大小超过 240MB，请分批导入');
        payload.push({ name: file.name, path: file.webkitRelativePath || file.name, b64: base64 });
      }

      this.ui.loadInfo = { text: '正在解析章节…', kind: 'info' };
      this.renderControls();

      const result = await request('/api/load', { mode, files: payload });
      this.ui.loadInfo = {
        text: `已载入 ${result.count} 章 · 共 ${fmtChars(result.totalChars)} · 来源：${result.state.sourceName || ''}`,
        kind: 'ok',
      };
      this.applyState(result.state);
      const warnings = result.warnings || [];
      toast(
        `已载入 ${result.count} 章，共 ${fmtChars(result.totalChars)}` + (warnings.length ? `（${warnings.length} 条解析提示）` : ''),
        'success',
      );
    } catch (error) {
      this.ui.loadInfo = { text: '载入失败：' + (error.message || String(error)), kind: 'error' };
      toast(error.message || '载入失败', 'error');
    } finally {
      this.ui.pending.delete('load');
      this.renderControls();
    }
  }

  async openPreview(index) {
    const sequence = ++this.ui.previewSeq;
    try {
      const result = await request(`/api/chapter?index=${index}`);
      if (sequence !== this.ui.previewSeq) return;
      const chapter = result.chapter;
      const numText = chapter.num === null || chapter.num === undefined ? chapter.index + 1 : chapter.num;
      $('#previewTitle').textContent = `${chapter.volume ? `${chapter.volume} · ` : ''}第 ${numText} 章 · ${chapter.title}（${fmtInt(chapter.chars)} 字）`;
      const content = chapter.content || '';
      const limit = 30000;
      $('#previewContent').textContent = content.length > limit
        ? `${content.slice(0, limit)}\n\n…（内容过长，仅预览前 ${limit} 字；全文 ${content.length} 字）`
        : content;
      $('#previewModal').hidden = false;
      $('#previewContent').scrollTop = 0;
    } catch (error) {
      if (sequence !== this.ui.previewSeq) return;
      toast(error.message, 'error');
    }
  }

  async testFill(index) {
    const S = this.state;
    if (!S) return;
    if (this.ui.pending.has('testfill')) return;
    const chapter = S.chapters[index];
    if (!chapter) return;

    if (!S.browser.running || !S.book) {
      toast('请先打开浏览器并选择目标作品', 'warn');
      return;
    }
    if (S.batch.running) {
      toast('批量导入进行中，暂时不能试填', 'warn');
      return;
    }

    const confirmed = await askConfirm(
      '试填模式',
      `试填会把「${chapterShort(chapter)}」填入新建章节编辑器（不保存、不发布），并把浏览器停在编辑页供你检查。\n\n注意：进入编辑器可能让平台自动保存一份草稿。继续吗？`,
      { confirmText: '开始试填' },
    );
    if (!confirmed) return;

    this.ui.pending.add('testfill');
    this.renderControls();
    this.renderChapters();
    try {
      const result = await request('/api/test-fill', { index });
      toast(
        `试填完成：编辑器显示 ${fmtInt(result.wordCount)} 字（预期约 ${fmtInt(result.expected)}）。请到浏览器窗口检查标题、章节序号与正文。`,
        'success',
      );
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      this.ui.pending.delete('testfill');
      this.renderControls();
      this.renderChapters();
    }
  }

  openPreflight(mode, isResume = false) {
    if (!this.state) return;
    if (this.ui.pending.has('preflight') || this.ui.pending.has('start')) return;
    const options = this.collectOptions();
    this.saveOptionsLocal();
    this.ui.pending.add('preflight');
    this.renderControls();

    request('/api/batch/preflight', { mode, options })
      .then((result) => {
        this.showPlanModal(result.plan, { mode, options, isResume });
      })
      .catch((error) => {
        toast(error.message || '导入前检查失败', 'error');
      })
      .finally(() => {
        this.ui.pending.delete('preflight');
        this.renderControls();
      });
  }

  resumeFlow() {
    const S = this.state;
    if (!S || !S.canResume || S.batch.running) return;
    if (S.batch.mode && S.batch.options) {
      this.applyOptionsToForm({ mode: S.batch.mode, ...S.batch.options });
      this.updateModeUI();
      this.saveOptionsLocal();
    }
    this.openPreflight(this.currentMode(), true);
  }

  async stopBatch() {
    if (this.ui.pending.has('stop')) return;
    this.ui.pending.add('stop');
    this.renderControls();
    try {
      const result = await request('/api/batch/stop', {});
      if (result.state) this.applyState(result.state);
      toast('已请求停止：会在当前章节处理完成后停止', 'warn');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      this.ui.pending.delete('stop');
      this.renderControls();
    }
  }

  async resetBatch() {
    const S = this.state;
    if (!S || S.batch.running) return;
    const confirmed = await askConfirm(
      '重置本次进度',
      '确定把本次载入的所有章节状态重置为「待导入」吗？\n\n不会删除平台上的任何内容。',
      { confirmText: '重置进度', danger: true },
    );
    if (!confirmed) return;

    this.ui.pending.add('reset');
    this.renderControls();
    try {
      const result = await request('/api/batch/reset', {});
      this.applyState(result.state);
      toast('已重置本次进度', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      this.ui.pending.delete('reset');
      this.renderControls();
    }
  }

  async clearLedger() {
    const S = this.state;
    if (!S || !S.book || S.batch.running) return;
    const confirmed = await askConfirm(
      '清除历史成功记录',
      `确定清除《${S.book.name}》在本工具里的历史成功记录吗？\n\n这只影响「跳过此前已成功的章节」的判断，不会改动平台上的章节。`,
      { confirmText: '清除记录', danger: true },
    );
    if (!confirmed) return;

    this.ui.pending.add('ledger');
    this.renderControls();
    try {
      const result = await request('/api/ledger/clear', {});
      this.applyState(result.state);
      toast('已清除本作品的历史成功记录', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      this.ui.pending.delete('ledger');
      this.renderControls();
    }
  }

  async selectAll(selected) {
    const S = this.state;
    if (!S || S.batch.running) return;
    this.ui.pending.add('selectall');
    this.renderControls();
    try {
      const result = await request('/api/chapters/select-all', { selected });
      this.applyState(result.state);
    } catch (error) {
      toast(error.message, 'error');
      this.applyState(S);
    } finally {
      this.ui.pending.delete('selectall');
      this.renderControls();
    }
  }

  // ---------------------------------------------------------------- 事件绑定

  bindEvents() {
    $('#btnOpenBrowser').onclick = () => this.openBrowser();
    $('#btnCloseBrowser').onclick = () => this.closeBrowser();
    $('#btnRefreshBooks').onclick = () => this.refreshBooks();

    $('#bookList').addEventListener('click', (event) => {
      const item = event.target.closest('.book-item');
      if (!item || !this.state) return;
      if (this.state.batch.running || this.ui.pending.has('book')) return;
      this.selectBook(item.dataset.bookId, item.dataset.bookName);
    });

    $('#btnUseManualBook').onclick = () => {
      const raw = $('#manualBookId').value.trim();
      const match = raw.match(/\d{5,}/);
      if (!match) {
        toast('请输入正确的作品 ID，或粘贴章节管理页链接', 'error');
        return;
      }
      const found = this.state && this.state.books
        ? this.state.books.find((book) => String(book.bookId) === match[0])
        : null;
      this.selectBook(match[0], found ? found.name : null);
    };
    $('#manualBookId').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') $('#btnUseManualBook').click();
    });

    const folderInput = $('#folderInput');
    folderInput.addEventListener('change', () => {
      this.handleLoad('folder', folderInput.files);
      folderInput.value = '';
    });
    const singleInput = $('#singleInput');
    singleInput.addEventListener('change', () => {
      this.handleLoad('single', singleInput.files);
      singleInput.value = '';
    });

    $('#checkAll').addEventListener('change', (event) => {
      this.selectAll(event.target.checked);
    });

    const tbody = $('#chapterTbody');
    tbody.addEventListener('change', async (event) => {
      const checkbox = event.target.closest('.chk-row');
      if (!checkbox || !this.state || this.state.batch.running) return;
      const index = Number(checkbox.dataset.index);
      const selected = checkbox.checked;
      checkbox.disabled = true;
      try {
        const result = await request('/api/chapters/toggle', { index, selected });
        this.applyState(result.state);
      } catch (error) {
        checkbox.checked = !selected;
        checkbox.disabled = false;
        toast(error.message, 'error');
      }
    });

    tbody.addEventListener('click', (event) => {
      const element = event.target.closest('[data-act]');
      if (!element) return;
      const index = Number(element.dataset.index);
      const action = element.dataset.act;
      if (action === 'preview') this.openPreview(index);
      else if (action === 'testfill') this.testFill(index);
    });

    $('#btnTestFillFirst').onclick = () => {
      const S = this.state;
      if (!S) return;
      const first = S.chapters.find((chapter) => chapter.selected !== false);
      if (!first) {
        toast('没有选中的章节', 'warn');
        return;
      }
      this.testFill(first.index);
    };

    $$('input[name="mode"]').forEach((element) => {
      element.addEventListener('change', () => {
        this.updateModeUI();
        this.renderControls();
        this.saveOptionsLocal();
      });
    });
    $$('input[name="useAi"]').forEach((element) => {
      element.addEventListener('change', () => this.saveOptionsLocal());
    });
    ['scheduleDate', 'scheduleTime', 'scheduleInterval', 'delayMin', 'delayMax', 'maxRetries'].forEach((id) => {
      $('#' + id).addEventListener('input', () => {
        this.renderSchedulePreview();
        this.saveOptionsLocal();
      });
    });
    $('#skipDone').addEventListener('change', () => this.saveOptionsLocal());

    $('#btnStart').onclick = () => {
      const S = this.state;
      if (!S) return;
      if (!S.browser.running) { toast('请先打开浏览器并登录', 'warn'); return; }
      if (!S.book) { toast('请先选择目标作品', 'warn'); return; }
      if (!S.chapters.length) { toast('请先载入本地章节', 'warn'); return; }
      this.openPreflight(this.currentMode(), false);
    };
    $('#btnResume').onclick = () => this.resumeFlow();
    $('#btnStop').onclick = () => this.stopBatch();
    $('#btnResetBatch').onclick = () => this.resetBatch();
    $('#btnClearLedger').onclick = () => this.clearLedger();

    $('#confirmClose').onclick = () => this.closeConfirmModal();
    $('#confirmModal').addEventListener('mousedown', (event) => {
      if (event.target === event.currentTarget) this.closeConfirmModal();
    });
    $('#previewClose').onclick = () => { $('#previewModal').hidden = true; };
    $('#previewModal').addEventListener('mousedown', (event) => {
      if (event.target === event.currentTarget) $('#previewModal').hidden = true;
    });
    $('#uiModal').addEventListener('mousedown', (event) => {
      if (event.target === event.currentTarget) closeAskConfirm(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!$('#uiModal').hidden) { closeAskConfirm(false); return; }
      if (!$('#previewModal').hidden) { $('#previewModal').hidden = true; return; }
      if (!$('#confirmModal').hidden) this.closeConfirmModal();
    });
  }

  start() {
    this.bindEvents();
    this.poll();
    setInterval(() => this.poll(), 600);
  }
}

function launchApp() {
  const app = new BatchImportApp();
  app.start();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', launchApp);
} else {
  launchApp();
}

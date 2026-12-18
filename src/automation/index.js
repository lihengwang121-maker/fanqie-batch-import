'use strict';

/**
 * 番茄作家后台自动化门面：对外暴露稳定的启动 / 读取 / 草稿 / 发布 / 试填接口。
 */

const { ChromeSession } = require('./chrome-session');
const { CatalogReader } = require('./catalog-reader');
const { ChapterEditor } = require('./editor');
const { PublishingFlow } = require('./publishing');

class SiteAutomation {
  constructor({ dataDir, log, onClosed } = {}) {
    this.log = typeof log === 'function' ? log : () => {};
    this.session = new ChromeSession({ dataDir, log: this.log, onClosed });
    this.catalog = new CatalogReader({ session: this.session, log: this.log });
    this.editor = new ChapterEditor({ session: this.session, log: this.log });
    this.publishing = new PublishingFlow({
      session: this.session,
      editor: this.editor,
      log: this.log,
    });
  }

  get launching() {
    return this.session.launching;
  }

  isRunning() {
    return this.session.isRunning();
  }

  launch() {
    return this.session.launch();
  }

  close() {
    return this.session.close();
  }

  getBooks() {
    return this.catalog.listBooks();
  }

  getPlatformChapters(bookId, options) {
    return this.catalog.fetchChapters(bookId, options);
  }

  getDraftList(bookId) {
    return this.catalog.fetchDrafts(bookId);
  }

  draftOneChapter(bookId, chapter, options) {
    return this.editor.draftChapter(bookId, chapter, options);
  }

  publishOneChapter(bookId, chapter, options) {
    return this.publishing.publishChapter(bookId, chapter, options);
  }

  testFillChapter(bookId, chapter) {
    return this.publishing.testFill(bookId, chapter);
  }
}

module.exports = { SiteAutomation };

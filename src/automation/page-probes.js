'use strict';

/**
 * 通过 page.evaluate 注入到作家后台页面里的自包含探测 / 操作函数。
 * 每个函数都不得引用模块外部变量，以便 Playwright 单独序列化执行。
 */

function probeToasts() {
  const visible = (el) => !!el && el.getClientRects().length > 0;
  const textOf = (el) => ((el.innerText || el.textContent) || '').trim();
  const gather = (primarySelector, fallbackSelector) => {
    let nodes = Array.from(document.querySelectorAll(primarySelector)).filter(visible);
    if (!nodes.length) {
      nodes = Array.from(document.querySelectorAll(fallbackSelector)).filter(visible);
    }
    const out = [];
    for (const node of nodes) {
      const text = textOf(node);
      if (text && !out.includes(text)) out.push(text);
      if (out.length >= 8) break;
    }
    return out;
  };
  return {
    messages: gather('.arco-message-content', "[class*='arco-message']"),
    notifications: gather('.arco-notification-content', "[class*='arco-notification']"),
  };
}

function probePageText() {
  const excluded = (el) => !!(
    el && el.closest &&
    el.closest('.ProseMirror, [contenteditable="true"], textarea, script, style, noscript')
  );
  const chunks = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
  let node;
  let count = 0;
  while ((node = walker.nextNode()) && count < 5000) {
    const value = (node.nodeValue || '').trim();
    if (!value) continue;
    const parent = node.parentElement;
    if (!parent || excluded(parent)) continue;
    if (!parent.getClientRects || parent.getClientRects().length === 0) continue;
    chunks.push(value);
    count += 1;
  }
  return chunks.join('\n');
}

function probeBodyCount() {
  const inEditor = (el) => !!(
    el && el.closest && el.closest('.ProseMirror, [contenteditable="true"], textarea')
  );
  let bestValue = null;
  let bestLength = Infinity;

  for (const el of document.querySelectorAll('span, div, p, label, em, strong, b, i, section')) {
    if (inEditor(el) || el.getClientRects().length === 0) continue;
    const text = ((el.innerText || el.textContent) || '').trim();
    if (!text || text.length > 200) continue;
    const match = text.match(/正文字数\s*[:：]?\s*(\d[\d,]*)/);
    if (match && text.length < bestLength) {
      bestLength = text.length;
      bestValue = parseInt(match[1].replace(/,/g, ''), 10);
    }
  }
  if (bestValue !== null && Number.isFinite(bestValue)) return bestValue;

  for (const selector of ['.publish-header-count', '[class*="word-count"]', '[class*="wordCount"]']) {
    for (const el of document.querySelectorAll(selector)) {
      if (inEditor(el) || el.getClientRects().length === 0) continue;
      const match = ((el.innerText || el.textContent) || '').match(/(\d[\d,]*)/);
      if (match) return parseInt(match[1].replace(/,/g, ''), 10);
    }
  }
  return 0;
}

function probeMetaInputs() {
  const visible = (el) => !!(el && el.getClientRects().length > 0);
  const titleControl = document.querySelector('input[placeholder="请输入标题"]');
  let serialControl = document.querySelector('input.serial-input');

  if (!serialControl || !visible(serialControl)) {
    const metaOf = (input) => [
      input.className || '',
      input.id || '',
      input.getAttribute('aria-label') || '',
      input.placeholder || '',
    ].join(' ');
    const candidates = Array.from(document.querySelectorAll('input')).filter((input) => {
      if (input === titleControl) return false;
      if ((input.type || 'text') !== 'text') return false;
      if (!visible(input)) return false;
      if (/搜索|标题/.test(input.placeholder || '')) return false;
      return true;
    });
    serialControl = candidates.find((input) => /serial|序号|章节号|章节序号/i.test(metaOf(input))) ||
      candidates[0] || null;
  }

  return {
    title: titleControl ? titleControl.value : null,
    serial: serialControl ? serialControl.value : null,
  };
}

function writeMetaFields(args) {
  const { numStr, title } = args;
  const visible = (el) => !!(el && el.getClientRects().length > 0);
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const assign = (control, value) => {
    nativeSetter.call(control, value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const titleControl = document.querySelector('input[placeholder="请输入标题"]');
  if (!titleControl) return { error: '未找到标题输入框' };
  assign(titleControl, title);

  let serialControl = document.querySelector('input.serial-input');
  if (!serialControl || !visible(serialControl)) {
    const metaOf = (input) => [
      input.className || '',
      input.id || '',
      input.getAttribute('aria-label') || '',
      input.placeholder || '',
    ].join(' ');
    const candidates = Array.from(document.querySelectorAll('input')).filter((input) => {
      if (input === titleControl) return false;
      if ((input.type || 'text') !== 'text') return false;
      if (!visible(input)) return false;
      if (/搜索|标题/.test(input.placeholder || '')) return false;
      return true;
    });
    serialControl = candidates.find((input) => /serial|序号|章节号|章节序号/i.test(metaOf(input))) ||
      candidates[0] || null;
  }

  if (numStr && serialControl) assign(serialControl, String(numStr));
  return {
    ok: true,
    titleValue: titleControl.value,
    serialValue: serialControl ? serialControl.value : null,
  };
}

function pasteChapterIntoEditor(args) {
  const { numStr, title, text } = args;
  const visible = (el) => !!(el && el.getClientRects().length > 0);
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const assign = (control, value) => {
    nativeSetter.call(control, value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const titleControl = document.querySelector('input[placeholder="请输入标题"]');
  if (!titleControl) return { error: '未找到标题输入框' };
  assign(titleControl, title);

  let serialControl = document.querySelector('input.serial-input');
  if (!serialControl || !visible(serialControl)) {
    const metaOf = (input) => [
      input.className || '',
      input.id || '',
      input.getAttribute('aria-label') || '',
      input.placeholder || '',
    ].join(' ');
    const candidates = Array.from(document.querySelectorAll('input')).filter((input) => {
      if (input === titleControl) return false;
      if ((input.type || 'text') !== 'text') return false;
      if (!visible(input)) return false;
      if (/搜索|标题/.test(input.placeholder || '')) return false;
      return true;
    });
    serialControl = candidates.find((input) => /serial|序号|章节号|章节序号/i.test(metaOf(input))) ||
      candidates[0] || null;
  }
  if (numStr && serialControl) assign(serialControl, String(numStr));

  const editor = document.querySelector('.ProseMirror');
  if (!editor) return { error: '未找到正文编辑器' };
  try {
    editor.focus();
    const transfer = new DataTransfer();
    transfer.setData('text/plain', text);
    editor.dispatchEvent(new ClipboardEvent('paste', {
      clipboardData: transfer,
      bubbles: true,
      cancelable: true,
    }));
  } catch (err) {
    return { error: '触发粘贴事件失败: ' + err };
  }
  return {
    ok: true,
    titleValue: titleControl.value,
    serialValue: serialControl ? serialControl.value : null,
  };
}

function replaceEditorHtml(text) {
  const editor = document.querySelector('.ProseMirror');
  if (!editor) return false;
  const escapeHtml = (value) => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  editor.innerHTML = text
    .split('\n')
    .map((line) => `<p>${escapeHtml(line) || '<br>'}</p>`)
    .join('');
  try {
    editor.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      inputType: 'insertText',
      data: text,
    }));
  } catch (_) {
    // 某些页面环境不支持 InputEvent 构造，忽略即可
  }
  return true;
}

function clickTextExact(label) {
  const selectors = ['button', '[role="button"]', '.arco-radio', 'label', '.arco-card', 'li', 'span', 'div'];
  for (const selector of selectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (el.getClientRects().length === 0) continue;
      if ((el.textContent || '').trim() !== label) continue;
      const nested = el.querySelector(selector);
      if (nested && (nested.textContent || '').trim() === label) continue;
      el.click();
      return true;
    }
  }
  return false;
}

function pickAiDeclaration(target) {
  for (const el of document.querySelectorAll('label, span')) {
    if ((el.textContent || '').trim() !== target) continue;
    let box = el;
    for (let depth = 0; depth < 6; depth += 1) {
      if (!box.parentElement) break;
      box = box.parentElement;
      if ((box.textContent || '').includes('是否使用AI')) {
        const radio = el.querySelector('input[type="radio"]');
        if (radio) {
          radio.click();
          return true;
        }
        el.click();
        return true;
      }
    }
  }
  return false;
}

function toggleTimedPublish() {
  const visible = (el) => !!(el && el.getClientRects().length > 0);
  const modals = Array.from(document.querySelectorAll('.arco-modal')).filter(visible);
  const roots = modals.length ? modals : [document.body];

  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    while (walker.nextNode()) {
      const value = walker.currentNode.nodeValue || '';
      if (!value.includes('定时发布')) continue;
      let parent = walker.currentNode.parentElement;
      for (let depth = 0; depth < 6 && parent; depth += 1) {
        const toggle = parent.querySelector('button[role="switch"]');
        if (toggle && visible(toggle)) {
          if (toggle.getAttribute('aria-checked') !== 'true') toggle.click();
          return 'ok';
        }
        parent = parent.parentElement;
      }
    }
  }

  const fallback = Array.from(document.querySelectorAll('button[role="switch"]')).find(visible);
  if (fallback) {
    if (fallback.getAttribute('aria-checked') !== 'true') fallback.click();
    return 'fallback';
  }
  return 'not_found';
}

function probeWriterHomeState() {
  const bodyText = (document.body && document.body.innerText) || '';
  const loginPath = /\/login\b/i.test(location.pathname) || /\/login\b/i.test(location.href);
  const hasLoginInput = !!document.querySelector('input[placeholder*="手机号"], input[placeholder*="验证码"]');
  const loginText = /扫码登录|验证码登录|密码登录|立即登录|请先登录/.test(bodyText);
  return {
    url: location.href,
    login: loginPath || hasLoginInput || loginText,
    links: document.querySelectorAll('a[href*="chapter-manage/"]').length,
    writerNav: /作品管理|我的作品|我的小说|新建作品|创建作品|作家专区/.test(bodyText),
    bodyLen: bodyText.length,
  };
}

function scanBookList() {
  const results = [];
  const seen = new Set();

  for (const link of document.querySelectorAll('a[href*="chapter-manage/"]')) {
    const href = link.getAttribute('href') || '';
    const match = href.match(/chapter-manage\/(\d+)/);
    if (!match) continue;
    const bookId = match[1];
    if (seen.has(bookId)) continue;
    seen.add(bookId);

    let container = link;
    let infoText = '';
    for (let depth = 0; depth < 12 && container.parentElement; depth += 1) {
      container = container.parentElement;
      const text = container.innerText || container.textContent || '';
      if (text.length > 30 && (text.includes('万字') || /\d+\s*章/.test(text))) {
        infoText = text;
        break;
      }
    }
    if (!infoText) infoText = container.innerText || container.textContent || '';

    let name = '';
    const titleEl = container.querySelector(
      '[class*="book-title"], [class*="bookTitle"], [class*="book-name"], [class*="bookName"]',
    );
    if (titleEl) {
      const firstLine = (titleEl.innerText || titleEl.textContent || '').trim().split('\n')[0].trim();
      if (firstLine && firstLine.length <= 40 && !/作品管理|章节管理/.test(firstLine)) {
        name = firstLine;
      }
    }
    if (!name) {
      const linkText = (link.innerText || link.textContent || '').trim();
      if (linkText && linkText.length <= 40 && !/章节管理|查看章节|管理章节|编辑/.test(linkText)) {
        name = linkText.split('\n')[0].trim();
      }
    }
    if (!name) {
      const tail = href.match(/chapter-manage\/\d+&([^?]*)/);
      if (tail) {
        try {
          name = decodeURIComponent(tail[1]);
        } catch (_) {
          // 忽略非法转义
        }
      }
    }
    if (!name) {
      const lines = infoText.split('\n').map((line) => line.trim()).filter(Boolean);
      for (const line of lines) {
        if (
          line.length >= 2 && line.length <= 30 && !/^\d/.test(line) &&
          !/万字|章|作品管理|章节管理|已完结|连载中|签约/.test(line)
        ) {
          name = line;
          break;
        }
      }
    }
    if (!name) name = '未命名作品';

    const text = infoText || '';
    const chapterMatch = text.match(/(\d+)\s*章/);
    const wordMatch = text.match(/([\d.]+)\s*万字/);
    const statusMatch = text.match(/(连载中|已完结)/);
    const signMatch = text.match(/(已签约|未签约)/);
    results.push({
      bookId,
      name: name.slice(0, 40),
      chapters: chapterMatch ? chapterMatch[1] : '',
      words: wordMatch ? `${wordMatch[1]}万` : '',
      status: (statusMatch ? statusMatch[1] : '') + (signMatch ? ` · ${signMatch[1]}` : ''),
    });
  }
  return results;
}

async function fetchJsonInPage(url) {
  try {
    const response = await fetch(url, { credentials: 'include' });
    let json = null;
    try {
      json = await response.json();
    } catch (_) {
      return { error: `响应不是 JSON (HTTP ${response.status})` };
    }
    if (!response.ok) return { error: `HTTP ${response.status}` };
    if (json && json.code !== undefined && json.code !== 0 && json.code !== '0') {
      return { error: `接口 code=${json.code} ${json.message || ''}` };
    }
    return { data: json && json.data };
  } catch (err) {
    return { error: String(err) };
  }
}

async function crawlChapterPages(args) {
  const [url, pageSize] = args;
  if (!/page_index=\d+/.test(url) || !/page_count=\d+/.test(url)) {
    return { error: '签名 URL 里没有 page_index/page_count，无法翻页' };
  }

  const fetchPage = async (pageIndex, perPage) => {
    const pageUrl = url
      .replace(/page_index=\d+/, `page_index=${pageIndex}`)
      .replace(/page_count=\d+/, `page_count=${perPage}`);
    let response;
    let json;
    try {
      response = await fetch(pageUrl, { credentials: 'include' });
      json = await response.json();
    } catch (err) {
      return { error: `第 ${pageIndex} 页请求失败: ${err}` };
    }
    if (!response.ok) return { error: `第 ${pageIndex} 页 HTTP ${response.status}` };
    if (json && json.code !== undefined && json.code !== 0 && json.code !== '0') {
      return { error: `第 ${pageIndex} 页接口 code=${json.code} ${json.message || ''}` };
    }
    if (!json || !json.data) return { error: `第 ${pageIndex} 页响应无 data` };
    const total = typeof json.data.total_count === 'number'
      ? json.data.total_count
      : (typeof json.data.total === 'number' ? json.data.total : null);
    return { list: json.data.item_list || [], total };
  };

  const collected = [];
  const seen = new Set();
  let total = null;

  for (let pageIndex = 0; pageIndex < 100; pageIndex += 1) {
    const page = await fetchPage(pageIndex, pageSize);
    if (page.error) return page;
    if (page.total !== null) total = page.total;

    let added = 0;
    for (const item of page.list || []) {
      const key = item.item_id !== undefined
        ? String(item.item_id)
        : `${item.index}|${item.title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(item);
      added += 1;
    }
    if (!page.list || !page.list.length) break;
    if (!added) break;
  }

  if (total !== null && collected.length < total) {
    return { error: `章节列表只取到 ${collected.length}/${total} 条（分页可能被截断），拒绝返回不完整数据` };
  }
  return { items: collected, total };
}

async function crawlDraftPages(args) {
  const [url, pageSize] = args;
  if (!/page_index=\d+/.test(url) || !/page_count=\d+/.test(url)) {
    return { error: '草稿箱列表 URL 缺少分页参数' };
  }

  const drafts = [];
  const seen = new Set();
  let total = null;

  for (let pageIndex = 0; pageIndex < 200; pageIndex += 1) {
    const pageUrl = url
      .replace(/page_index=\d+/, `page_index=${pageIndex}`)
      .replace(/page_count=\d+/, `page_count=${pageSize}`);
    let response;
    let json;
    try {
      response = await fetch(pageUrl, { credentials: 'include' });
      if (!response.ok) return { error: `第 ${pageIndex} 页 HTTP ${response.status}` };
      json = await response.json();
    } catch (err) {
      return { error: `第 ${pageIndex} 页请求失败: ${err}` };
    }
    if (json && json.code !== undefined && json.code !== 0 && json.code !== '0') {
      return { error: `第 ${pageIndex} 页接口 code=${json.code}` };
    }
    const data = json && json.data;
    if (!data) return { error: `第 ${pageIndex} 页响应无 data` };
    if (total === null) total = typeof data.total_count === 'number' ? data.total_count : null;

    const list = data.draft_list || [];
    if (!list.length) break;

    let added = 0;
    for (const item of list) {
      const key = item.item_id !== undefined && item.item_id !== null
        ? `id:${item.item_id}`
        : `p:${pageIndex}|${item.title}|${item.word_number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      drafts.push({ title: item.title, word_number: item.word_number, item_id: item.item_id });
      added += 1;
    }
    if (!added) break;
    if (list.length < pageSize) break;
  }

  if (total !== null && drafts.length < total) {
    return { error: `草稿列表只取到 ${drafts.length}/${total} 条，拒绝返回不完整数据` };
  }
  return { drafts, total: total === null ? drafts.length : total };
}

function probeEditorHints() {
  const out = [];
  for (const el of document.querySelectorAll('.serial-editor-tip')) {
    if (el.getClientRects().length === 0) continue;
    const text = (el.innerText || '').trim();
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= 4) break;
  }
  return out;
}

async function readChapterTable() {
  const out = [];
  const seenPages = new Set();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const chineseToIntLocal = (input) => {
    const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    const units = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
    let total = 0;
    let section = 0;
    let digit = 0;
    let seen = false;
    for (const ch of String(input || '')) {
      if (ch in digits) {
        digit = digits[ch];
        seen = true;
      } else if (ch in units) {
        const unit = units[ch];
        seen = true;
        if (unit >= 10000) {
          section += digit;
          total += (section || 1) * unit;
          section = 0;
          digit = 0;
        } else {
          if (digit === 0 && unit === 10) digit = 1;
          section += digit * unit;
          digit = 0;
        }
      } else {
        return 0;
      }
    }
    return seen ? total + section + digit : 0;
  };
  const numberOf = (title) => {
    let match = title.match(/^第\s*(\d+)\s*[章回节话]/);
    if (match) return parseInt(match[1], 10);
    match = title.match(/^第\s*([零〇一二两三四五六七八九十百千万]+)\s*[章回节话]/);
    if (match) {
      const value = chineseToIntLocal(match[1]);
      return value > 0 ? value : null;
    }
    match = title.match(/^(\d+)(?=$|[\s:：_\-.、章回节话])/);
    if (match) return parseInt(match[1], 10);
    return null;
  };
  const grabRows = () => Array.from(document.querySelectorAll('tr'))
    .filter((row) => row.querySelectorAll('td').length >= 2);
  const signatureOf = (rows) => rows.map((row) => (row.textContent || '').trim()).join('\n');

  for (let pageIndex = 0; pageIndex < 300; pageIndex += 1) {
    const start = Date.now();
    while (!document.querySelector('tr td') && Date.now() - start < 8000) await wait(200);

    const rows = grabRows();
    const signature = signatureOf(rows);
    if (!signature || seenPages.has(signature)) break;
    seenPages.add(signature);

    for (const row of rows) {
      const cells = row.querySelectorAll('td');
      const title = (cells[0].textContent || '').trim();
      if (!title) continue;

      let status = '';
      for (let index = 1; index < cells.length; index += 1) {
        const cellText = (cells[index].textContent || '').trim();
        if (/待发布|已发布|审核中|审核不通过|草稿|已拒绝/.test(cellText)) {
          status = cellText;
          break;
        }
      }

      const dateMatch = (row.textContent || '').match(/(\d{4}[-/]\d{2}[-/]\d{2})\s+(\d{2}:\d{2})/);
      out.push({
        itemId: null,
        title,
        num: numberOf(title),
        status,
        displayStatus: null,
        timerTime: 0,
        createTime: 0,
        index: 0,
        timerText: dateMatch ? `${dateMatch[1].replace(/\//g, '-')} ${dateMatch[2]}` : '',
      });
    }

    let next = document.querySelector('li.arco-pagination-item-next:not(.arco-pagination-item-disabled)');
    if (!next) next = document.querySelector("button[aria-label='next']:not([disabled])");
    if (!next) break;

    next.click();
    await wait(150);
    const waitStart = Date.now();
    while (Date.now() - waitStart < 8000) {
      const current = signatureOf(grabRows());
      if (current && current !== signature) break;
      await wait(150);
    }
  }
  return { items: out };
}

module.exports = {
  probeToasts,
  probePageText,
  probeBodyCount,
  probeMetaInputs,
  writeMetaFields,
  pasteChapterIntoEditor,
  replaceEditorHtml,
  clickTextExact,
  pickAiDeclaration,
  toggleTimedPublish,
  probeWriterHomeState,
  scanBookList,
  fetchJsonInPage,
  crawlChapterPages,
  crawlDraftPages,
  probeEditorHints,
  readChapterTable,
};

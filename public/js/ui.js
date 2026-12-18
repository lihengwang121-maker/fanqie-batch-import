import { escapeHtml } from './format.js';

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export function toast(message, type = 'info') {
  const box = $('#toastBox');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 280);
  }, type === 'error' ? 6500 : 4200);
}

let pendingResolver = null;

export function askConfirm(title, message, { confirmText = '确定', cancelText = '取消', danger = false } = {}) {
  return new Promise((resolve) => {
    if (pendingResolver) closeAskConfirm(false);
    pendingResolver = resolve;

    $('#uiTitle').textContent = title;
    $('#uiBody').innerHTML = `<div class="plan-line">${escapeHtml(message).replace(/\n/g, '<br>')}</div>`;

    const okButton = $('#uiOk');
    const cancelButton = $('#uiCancel');
    okButton.textContent = confirmText;
    okButton.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
    cancelButton.textContent = cancelText;

    okButton.onclick = () => closeAskConfirm(true);
    cancelButton.onclick = () => closeAskConfirm(false);
    $('#uiClose').onclick = () => closeAskConfirm(false);
    $('#uiModal').hidden = false;
  });
}

export function closeAskConfirm(value) {
  const modal = $('#uiModal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  const resolve = pendingResolver;
  pendingResolver = null;
  if (resolve) resolve(Boolean(value));
}

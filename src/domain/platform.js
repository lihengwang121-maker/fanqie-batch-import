'use strict';

/**
 * 平台章节标题解析、章节匹配、同号冲突与「最后一卷」范围计算（纯函数）。
 */

const { chineseToInt, compactText } = require('../shared/text');

function parsePlatformTitle(title) {
  const text = String(title === null || title === undefined ? '' : title).trim();

  let match = text.match(/^第\s*(\d+)\s*[章回节话]/);
  if (match) return parseInt(match[1], 10);

  match = text.match(/^第\s*([零〇一二两三四五六七八九十百千万]+)\s*[章回节话]/);
  if (match) {
    const value = chineseToInt(match[1]);
    return value > 0 ? value : null;
  }

  match = text.match(/^(\d+)(?=$|[\s:：_\-.、章回节话])/);
  if (match) return parseInt(match[1], 10);

  return null;
}

function stripPlatformPrefix(title) {
  const text = String(title === null || title === undefined ? '' : title).trim();

  const chineseStyle = text.match(
    /^第\s*(?:\d+|[零〇一二两三四五六七八九十百千万]+)\s*[章回节话]\s*[:：、.．\-—_]*\s*/,
  );
  if (chineseStyle && chineseStyle[0]) {
    return text.slice(chineseStyle[0].length).trim();
  }

  const digitStyle = text.match(/^(\d+)\s*[\s:：_\-.、]\s*/);
  if (digitStyle && digitStyle[0]) {
    return text.slice(digitStyle[0].length).trim();
  }
  return text;
}

function draftIdFromUrl(url) {
  const match = String(url || '').match(/\/publish\/(\d+)/);
  return match ? match[1] : null;
}

function itemNumber(item) {
  if (item && item.num !== undefined && item.num !== null) return item.num;
  return parsePlatformTitle(item && item.title);
}

/** 单个平台章节 / 草稿条目是否对应本地章节（章号 + 标题）。 */
function matchesChapter(item, chapter) {
  if (!item) return false;
  const wantedTitle = compactText(chapter.title);
  const numberOnPlatform = itemNumber(item);

  if (
    chapter.num !== null && chapter.num !== undefined &&
    numberOnPlatform !== null && numberOnPlatform !== chapter.num
  ) {
    return false;
  }

  const platformBody = compactText(stripPlatformPrefix(item.title));

  if (chapter.num === null || chapter.num === undefined) {
    return platformBody === wantedTitle;
  }
  if (numberOnPlatform === null) {
    return Boolean(wantedTitle) && platformBody === wantedTitle;
  }
  if (!wantedTitle) return true;
  if (platformBody === wantedTitle) return true;
  return Boolean(
    platformBody && (platformBody.includes(wantedTitle) || wantedTitle.includes(platformBody)),
  );
}

function findMatches(items, chapter) {
  return (items || []).filter((item) => matchesChapter(item, chapter));
}

function findOne(items, chapter) {
  return findMatches(items, chapter)[0] || null;
}

/** 整本书的最后一卷（新章节只会在末尾追加，所以它决定新章归属）。 */
function lastVolume(volumes) {
  const list = (volumes || []).slice().sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0));
  if (!list.length) return null;
  const volume = list[list.length - 1];
  return {
    volume_id: volume.volume_id !== undefined ? volume.volume_id : volume.id,
    volume_name: volume.volume_name !== undefined ? volume.volume_name : (volume.name || ''),
    index: volume.index,
    item_count: volume.item_count !== undefined ? volume.item_count : volume.itemCount,
  };
}

function chaptersInVolume(items, volume) {
  if (!volume) return items || [];
  const id = volume.volume_id !== undefined ? volume.volume_id : volume.id;
  return (items || []).filter((item) => {
    if (item.volumeId !== null && item.volumeId !== undefined) {
      return String(item.volumeId) === String(id);
    }
    if (item.volumeName) return item.volumeName === volume.volume_name;
    return false;
  });
}

/**
 * 将章节范围限定在最后一卷；如果列表里完全没有卷标记，退回全部章节。
 */
function scopeToLastVolume(items, volumes) {
  const target = lastVolume(volumes);
  const list = items || [];
  const hasVolumeInfo = list.some((item) => item.volumeId !== null && item.volumeId !== undefined);
  if (target && hasVolumeInfo) {
    return { target, items: chaptersInVolume(list, target) };
  }
  return { target, items: list };
}

/** 平台最后一卷中与本地章节同号但标题不同的条目。 */
function findNumberConflict(items, chapter) {
  if (chapter.num === null || chapter.num === undefined) return null;
  const wanted = compactText(chapter.title);

  for (const item of items || []) {
    const platformNumber = itemNumber(item);
    if (platformNumber !== chapter.num) continue;

    const platformBody = compactText(stripPlatformPrefix(item.title));
    const sameTitle = platformBody === wanted ||
      (platformBody && wanted && (platformBody.includes(wanted) || wanted.includes(platformBody)));
    if (!sameTitle) return item;
  }
  return null;
}

module.exports = {
  parsePlatformTitle,
  stripPlatformPrefix,
  draftIdFromUrl,
  matchesChapter,
  findMatches,
  findOne,
  lastVolume,
  chaptersInVolume,
  scopeToLastVolume,
  findNumberConflict,
};

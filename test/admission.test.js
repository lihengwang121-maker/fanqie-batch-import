'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compileAdmission, normalizeRunOptions } = require('../src/domain/admission');
const { entryKey } = require('../src/shared/chapter-meta');
const platform = require('../src/domain/platform');
const errors = require('../src/automation/errors');

const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime();

function makeChapter(index, num, title, chars, extra = {}) {
  return {
    index,
    num,
    title,
    chars,
    content: 'x'.repeat(Math.max(1, chars)),
    selected: true,
    status: 'pending',
    error: '',
    issues: [],
    ...extra,
  };
}

function baseArgs(overrides = {}) {
  return {
    mode: 'draft',
    rawOptions: { delayMin: 1, delayMax: 2, maxRetries: 1 },
    book: { id: '1234567890', name: '测试书' },
    chapters: [
      makeChapter(0, 1, '初见', 1200),
      makeChapter(1, 2, '重逢', 1500),
    ],
    existing: { bookId: '1234567890', items: [], source: 'api' },
    ledger: {},
    now: NOW,
    ...overrides,
  };
}

test('normalizeRunOptions 默认值与区间', () => {
  const defaults = normalizeRunOptions('draft', {});
  assert.equal(defaults.useAi, false);
  assert.equal(defaults.skipDone, true);
  assert.equal(defaults.delayMin, 3);
  assert.equal(defaults.delayMax, 6);
  assert.equal(defaults.maxRetries, 1);

  const custom = normalizeRunOptions('draft', {
    delayMin: 10,
    delayMax: 2,
    maxRetries: 9,
    skipDone: false,
    useAi: true,
  });
  assert.equal(custom.delayMin, 2);
  assert.equal(custom.delayMax, 10);
  assert.equal(custom.maxRetries, 3);
  assert.equal(custom.skipDone, false);
  assert.equal(custom.useAi, true);
});

test('草稿模式允许短章节，发布模式阻断', () => {
  const chapters = [makeChapter(0, 1, '短的章节标题', 500)];
  const draft = compileAdmission(baseArgs({ mode: 'draft', chapters }));
  assert.equal(draft.ok, true);
  assert.equal(draft.summary.runnable, 1);

  const publish = compileAdmission(baseArgs({ mode: 'publish', chapters }));
  assert.equal(publish.ok, false);
  assert.match(publish.blocking.join('\n'), /至少 1000 字/);
});

test('平台已存在相同章节时跳过；同号不同题按冲突跳过并警告', () => {
  const chapters = [
    makeChapter(0, 1, '初见', 1200),
    makeChapter(1, 2, '重逢', 1500),
    makeChapter(2, 3, '新章', 1500),
  ];
  const existing = {
    bookId: '1234567890',
    source: 'api',
    items: [
      { title: '第1章 初见', num: 1 },
      { title: '第2章 完全不同的标题', num: 2 },
    ],
  };
  const plan = compileAdmission(baseArgs({ chapters, existing }));
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.runnableIndices, [2]);
  assert.equal(plan.skipped.length, 2);
  const reasons = plan.skipped.map((item) => item.reason).join('\n');
  assert.match(reasons, /平台已存在相同章节/);
  assert.match(reasons, /与本地标题不同/);
  assert.ok(plan.warnings.some((warning) => /章号相同但标题不同/.test(warning)));
});

test('进度记录里的成功章节默认跳过，skipDone=false 时重新导入', () => {
  const chapters = [makeChapter(0, 1, '初见', 1200), makeChapter(1, 2, '重逢', 1500)];
  const ledger = {
    '1234567890': {
      [entryKey(chapters[0])]: { title: '初见', num: 1 },
    },
  };
  const first = compileAdmission(baseArgs({ chapters, ledger }));
  assert.deepEqual(first.runnableIndices, [1]);
  assert.equal(first.skipped.length, 1);
  assert.match(first.skipped[0].reason, /此前已成功导入/);

  const second = compileAdmission(baseArgs({
    chapters,
    ledger,
    rawOptions: { ...baseArgs().rawOptions, skipDone: false },
  }));
  assert.deepEqual(second.runnableIndices, [0, 1]);
  assert.equal(second.skipped.length, 0);
});

test('正文为空阻断；没有可导入章节阻断', () => {
  const empty = compileAdmission(baseArgs({
    chapters: [makeChapter(0, 1, '空章节标题', 0, { content: '' })],
  }));
  assert.equal(empty.ok, false);
  assert.match(empty.blocking.join('\n'), /正文为空/);

  const allSkipped = compileAdmission(baseArgs({
    chapters: [makeChapter(0, 1, '初见', 1200)],
    existing: { bookId: '1234567890', source: 'api', items: [{ title: '第1章 初见', num: 1 }] },
  }));
  assert.equal(allSkipped.ok, false);
  assert.match(allSkipped.blocking.join('\n'), /没有需要导入的章节/);
});

test('未选中章节不参与计划；未选择作品阻断', () => {
  const chapters = [
    makeChapter(0, 1, '初见', 1200, { selected: false }),
    makeChapter(1, 2, '重逢', 1500),
  ];
  const plan = compileAdmission(baseArgs({ chapters }));
  assert.deepEqual(plan.runnableIndices, [1]);
  assert.equal(plan.summary.totalSelected, 1);

  const noBook = compileAdmission(baseArgs({ book: null }));
  assert.equal(noBook.ok, false);
  assert.match(noBook.blocking.join('\n'), /请先选择目标作品/);
});

test('定时发布：只为待导入章节生成递增排期', () => {
  const chapters = [
    makeChapter(0, 1, '初见', 1200),
    makeChapter(1, 2, '重逢', 1500),
    makeChapter(2, 3, '新章', 1500),
  ];
  const existing = {
    bookId: '1234567890',
    source: 'api',
    items: [{ title: '第1章 初见', num: 1 }],
  };
  const plan = compileAdmission(baseArgs({
    mode: 'schedule',
    chapters,
    existing,
    rawOptions: {
      delayMin: 1,
      delayMax: 2,
      maxRetries: 1,
      schedule: { startDate: '2026-12-19', startTime: '08:00', intervalHours: 8 },
    },
  }));
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.runnableIndices, [1, 2]);
  assert.equal(`${plan.slots[1].date} ${plan.slots[1].time}`, '2026-12-19 08:00');
  assert.equal(`${plan.slots[2].date} ${plan.slots[2].time}`, '2026-12-19 16:00');
  assert.equal(plan.slots[0], undefined);
  assert.ok(plan.summary.schedule.first);
});

test('定时发布：起始时间非法或早于平台队列尾时阻断', () => {
  const chapters = [makeChapter(0, 1, '初见', 1200)];
  const invalid = compileAdmission(baseArgs({
    mode: 'schedule',
    chapters,
    rawOptions: { schedule: { startDate: '2026-12-18', startTime: '12:05', intervalHours: 8 } },
  }));
  assert.equal(invalid.ok, false);
  assert.match(invalid.blocking.join('\n'), /至少 10 分钟/);

  const tailTs = Math.floor(new Date(2026, 11, 25, 9, 30, 0).getTime() / 1000);
  const conflict = compileAdmission(baseArgs({
    mode: 'schedule',
    chapters,
    existing: {
      bookId: '1234567890',
      source: 'api',
      items: [{ display_status: 10, timer_time: tailTs, title: '第9章 待发布', num: 9 }],
    },
    rawOptions: { schedule: { startDate: '2026-12-25', startTime: '09:00', intervalHours: 8 } },
  }));
  assert.equal(conflict.ok, false);
  assert.match(conflict.blocking.join('\n'), /已有排期排到 2026-12-25 09:30/);

  const valid = compileAdmission(baseArgs({
    mode: 'schedule',
    chapters,
    existing: {
      bookId: '1234567890',
      source: 'api',
      items: [{ display_status: 10, timer_time: tailTs, title: '第9章 待发布', num: 9 }],
    },
    rawOptions: { schedule: { startDate: '2026-12-25', startTime: '10:30', intervalHours: 8 } },
  }));
  assert.equal(valid.ok, true);
});

test('DOM 来源的已有章节：定时发布给出提醒', () => {
  const plan = compileAdmission(baseArgs({
    mode: 'schedule',
    existing: { bookId: '1234567890', source: 'dom', items: [] },
    rawOptions: { schedule: { startDate: '2026-12-19', startTime: '08:00', intervalHours: 8 } },
  }));
  assert.equal(plan.ok, true);
  assert.ok(plan.warnings.some((warning) => /页面表格读取/.test(warning)));
});

test('多卷作品：只按最后一卷查重/判断冲突（跨卷重号不误伤）', () => {
  const volumes = [
    { index: 0, volume_id: 'v1', volume_name: '第一卷 起点', item_count: 2 },
    { index: 1, volume_id: 'v2', volume_name: '第二卷 远方', item_count: 0 },
  ];
  const existing = {
    bookId: '1234567890',
    source: 'api',
    volumes,
    items: [
      { title: '第1章 初见', num: 1, volumeId: 'v1' },
      { title: '第2章 重逢', num: 2, volumeId: 'v1' },
    ],
  };
  const chapters = [
    makeChapter(0, 1, '初见', 1200, { volume: '第二卷' }),
    makeChapter(1, 2, '重逢', 1200, { volume: '第二卷' }),
  ];
  const plan = compileAdmission(baseArgs({ chapters, existing }));
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.runnableIndices, [0, 1]);
  assert.equal(plan.summary.targetVolume.name, '第二卷 远方');
  assert.equal(plan.summary.targetVolume.itemCount, 0);
  assert.deepEqual(plan.summary.localVolumes, [{ label: '第二卷', count: 2 }]);
  assert.ok(!plan.warnings.some((warning) => /包含多个卷/.test(warning)));
  assert.ok(!plan.warnings.some((warning) => /平台当前最后一卷是/.test(warning)));
});

test('多卷作品：目标卷内同号同题跳过、同号异题冲突', () => {
  const volumes = [
    { index: 0, volume_id: 'v1', volume_name: '第一卷 起点', item_count: 0 },
    { index: 1, volume_id: 'v2', volume_name: '第二卷 远方', item_count: 1 },
  ];
  const existing = {
    bookId: '1234567890',
    source: 'api',
    volumes,
    items: [{ title: '第1章 新篇', num: 1, volumeId: 'v2' }],
  };
  const chapters = [
    makeChapter(0, 1, '新篇', 1200),
    makeChapter(1, 1, '另一个标题', 1200),
    makeChapter(2, 2, '新章', 1200),
  ];
  const plan = compileAdmission(baseArgs({ chapters, existing }));
  assert.deepEqual(plan.runnableIndices, [2]);
  assert.equal(plan.skipped.length, 2);
  assert.match(plan.skipped[0].reason, /平台已存在相同章节/);
  assert.match(plan.skipped[1].reason, /与本地标题不同/);
});

test('多卷批次与目标卷不一致时给出警告', () => {
  const volumes = [
    { index: 0, volume_id: 'v1', volume_name: '第一卷 起点', item_count: 0 },
    { index: 1, volume_id: 'v2', volume_name: '第二卷 远方', item_count: 0 },
  ];
  const chapters = [
    makeChapter(0, 1, '甲', 1200, { volume: '第一卷' }),
    makeChapter(1, 1, '乙', 1200, { volume: '第二卷' }),
  ];
  const plan = compileAdmission(baseArgs({
    chapters,
    existing: { bookId: '1234567890', source: 'api', volumes, items: [] },
  }));
  assert.equal(plan.ok, true);
  assert.ok(plan.warnings.some((warning) => /包含多个卷/.test(warning)));
  assert.deepEqual(plan.summary.localVolumes, [
    { label: '第一卷', count: 1 },
    { label: '第二卷', count: 1 },
  ]);

  const chapters2 = [makeChapter(0, 1, '甲', 1200, { volume: '第三卷' })];
  const plan2 = compileAdmission(baseArgs({
    chapters: chapters2,
    existing: { bookId: '1234567890', source: 'api', volumes, items: [] },
  }));
  assert.ok(plan2.warnings.some((warning) => /标记为「第三卷」.*最后一卷是「第二卷 远方」/.test(warning)));
});

test('边界校验：intervalHours=0 不回退为 8，existing 缺 bookId 阻断，冲突时不填充 slots', () => {
  const zero = normalizeRunOptions('schedule', {
    schedule: { startDate: '2026-12-19', startTime: '08:00', intervalHours: 0 },
  });
  assert.equal(zero.schedule.intervalHours, 0);

  const badInterval = compileAdmission(baseArgs({
    mode: 'schedule',
    rawOptions: { schedule: { startDate: '2026-12-19', startTime: '08:00', intervalHours: 0 } },
  }));
  assert.equal(badInterval.ok, false);
  assert.match(badInterval.blocking.join('\n'), /0\.5～720/);

  const noBookId = compileAdmission(baseArgs({
    existing: { items: [], source: 'api' },
  }));
  assert.equal(noBookId.ok, false);
  assert.match(noBookId.blocking.join('\n'), /尚未读取平台已有章节/);

  const tailTs = Math.floor(new Date(2026, 11, 25, 9, 30, 0).getTime() / 1000);
  const conflict = compileAdmission(baseArgs({
    mode: 'schedule',
    chapters: [makeChapter(0, 1, '初见', 1200)],
    existing: {
      bookId: '1234567890',
      source: 'api',
      items: [{ display_status: 10, timer_time: tailTs, title: '第9章 待发布', num: 9 }],
    },
    rawOptions: { schedule: { startDate: '2026-12-25', startTime: '09:00', intervalHours: 8 } },
  }));
  assert.equal(conflict.ok, false);
  assert.deepEqual(conflict.slots, {});
  assert.equal(conflict.summary.schedule, null);
});

// ------------------------------------------------------------------ 平台标题与匹配

test('parsePlatformTitle / stripPlatformPrefix 平台标题解析', () => {
  assert.equal(platform.parsePlatformTitle('第12章 标题'), 12);
  assert.equal(platform.parsePlatformTitle('第 012 章 标题'), 12);
  assert.equal(platform.parsePlatformTitle('第十二章 标题'), 12);
  assert.equal(platform.parsePlatformTitle('12 标题'), 12);
  assert.equal(platform.parsePlatformTitle('第3回 出发'), 3);
  assert.equal(platform.parsePlatformTitle('2023年的夏天'), null);
  assert.equal(platform.parsePlatformTitle('番外一 后来'), null);

  assert.equal(platform.stripPlatformPrefix('第12章 标题'), '标题');
  assert.equal(platform.stripPlatformPrefix('第12章'), '');
  assert.equal(platform.stripPlatformPrefix('12 标题'), '标题');
  assert.equal(platform.stripPlatformPrefix('番外一 后来'), '番外一 后来');
  assert.equal(platform.draftIdFromUrl('https://fanqienovel.com/main/writer/123/publish/456?enter_from=newchapter_1'), '456');
  assert.equal(platform.draftIdFromUrl('https://fanqienovel.com/main/writer/123/publish/?enter_from=newchapter_1'), null);
  assert.equal(platform.draftIdFromUrl(''), null);
});

test('章节匹配、重复匹配与同号冲突', () => {
  const items = [
    { title: '第1章 初见', num: 1 },
    { title: '第2章 重逢', num: 2 },
    { title: '番外一 后来', num: null },
  ];
  assert.ok(platform.findOne(items, { num: 1, title: '初见' }));
  assert.ok(platform.findOne(items, { num: 2, title: '重逢' }));
  assert.ok(!platform.findOne(items, { num: 3, title: '新章' }));
  assert.ok(!platform.findOne(items, { num: 2, title: '完全不同的标题' }));
  assert.ok(platform.findOne(items, { num: null, title: '番外一 后来' }));
  assert.ok(!platform.findOne(items, { num: null, title: '番外二' }));

  assert.ok(platform.findNumberConflict(items, { num: 1, title: '改过的标题' }));
  assert.equal(platform.findNumberConflict(items, { num: 1, title: '初见' }), null);
  assert.equal(platform.findNumberConflict(items, { num: 9, title: '新章' }), null);

  const drafts = [
    { title: '第1章 初见', num: 1 },
    { title: '第1章 初见', num: 1 },
    { title: '第2章 重逢', num: 2 },
  ];
  assert.equal(platform.findMatches(drafts, { num: 1, title: '初见' }).length, 2);
  assert.equal(platform.findMatches(drafts, { num: 2, title: '重逢' }).length, 1);
  assert.equal(platform.findMatches(drafts, { num: 2, title: '不一样' }).length, 0);
  assert.equal(platform.findOne(drafts, { num: 1, title: '初见' }).num, 1);
});

test('多卷：目标卷取最后一卷，可按卷过滤章节', () => {
  const volumes = [
    { index: 1, volume_id: 'v2', volume_name: '第二卷 远方', item_count: 0 },
    { index: 0, volume_id: 'v1', volume_name: '第一卷 起点', item_count: 2 },
  ];
  const target = platform.lastVolume(volumes);
  assert.equal(target.volume_id, 'v2');
  assert.equal(target.volume_name, '第二卷 远方');
  assert.equal(platform.lastVolume([]), null);

  const items = [
    { title: '第1章 初见', num: 1, volumeId: 'v1' },
    { title: '第2章 重逢', num: 2, volumeId: 'v1' },
  ];
  const emptyNewVolume = platform.scopeToLastVolume(items, volumes);
  assert.equal(emptyNewVolume.target.volume_id, 'v2');
  assert.deepEqual(emptyNewVolume.items, []);

  const withNewChapter = [...items, { title: '第1章 新篇', num: 1, volumeId: 'v2' }];
  const scoped = platform.scopeToLastVolume(withNewChapter, volumes);
  assert.equal(scoped.items.length, 1);
  assert.equal(scoped.items[0].title, '第1章 新篇');

  const noVolumeInfo = platform.scopeToLastVolume([{ title: 'x', num: 1 }], []);
  assert.equal(noVolumeInfo.target, null);
  assert.equal(noVolumeInfo.items.length, 1);
});

test('canRetryError 分类', () => {
  assert.equal(errors.canRetryError(new errors.DailyQuotaError('上限')), false);
  assert.equal(errors.canRetryError(new errors.SecurityCheckError('验证码')), false);
  assert.equal(errors.canRetryError(new errors.SessionExpiredError('登录')), false);
  const draftError = new Error('存草稿未获得确认');
  draftError.draftUnconfirmed = true;
  assert.equal(errors.canRetryError(draftError), false);
  assert.equal(errors.canRetryError(new Error('本书中存在重复标题，请修改后再发布')), false);
  assert.equal(errors.canRetryError(new Error('等待发布结果超时')), true);
});

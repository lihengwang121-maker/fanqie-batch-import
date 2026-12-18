'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const schedule = require('../src/domain/schedule');

const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime(); // 2026-12-18 12:00 本地时间

test('planSlots 基本与跨天', () => {
  const result = schedule.planSlots(4, {
    startDate: '2026-12-19',
    startTime: '08:00',
    intervalHours: 8,
  }, NOW);
  assert.equal(result.ok, true);
  assert.deepEqual(result.slots.map((slot) => `${slot.date} ${slot.time}`), [
    '2026-12-19 08:00',
    '2026-12-19 16:00',
    '2026-12-20 00:00',
    '2026-12-20 08:00',
  ]);
});

test('planSlots 半小时间隔', () => {
  const result = schedule.planSlots(3, {
    startDate: '2026-12-18',
    startTime: '23:30',
    intervalHours: 0.5,
  }, NOW);
  assert.equal(result.ok, true);
  assert.deepEqual(result.slots.map((slot) => `${slot.date} ${slot.time}`), [
    '2026-12-18 23:30',
    '2026-12-19 00:00',
    '2026-12-19 00:30',
  ]);
});

test('planSlots 校验', () => {
  assert.equal(schedule.planSlots(2, { startDate: '2026-12-18', startTime: '12:05', intervalHours: 8 }, NOW).ok, false);
  assert.equal(schedule.planSlots(2, { startDate: '2026-13-01', startTime: '08:00', intervalHours: 8 }, NOW).ok, false);
  assert.equal(schedule.planSlots(2, { startDate: '2026-12-19', startTime: '08:00', intervalHours: 0 }, NOW).ok, false);
  assert.equal(schedule.planSlots(2, { startDate: '2026-12-19', startTime: '08:00', intervalHours: 'abc' }, NOW).ok, false);
});

test('findQueueTail 只看未公开且带 timer_time 的章', () => {
  const tailTs = Math.floor(new Date(2026, 11, 25, 9, 30, 0).getTime() / 1000);
  const items = [
    { display_status: 1, timer_time: tailTs + 999999, title: '已公开章（忽略）' },
    { display_status: 5, timer_time: tailTs + 999999, title: '已公开修改审核（忽略）' },
    { display_status: 10, timer_time: tailTs - 100, title: '待发布 A' },
    { display_status: 4, timer_time: tailTs, title: '审核中 B' },
    { display_status: 7, timer_time: 0, title: '审核不通过（无时刻）' },
  ];
  const tail = schedule.findQueueTail(items);
  assert.equal(tail.ts, tailTs);
  assert.equal(tail.date, '2026-12-25');
  assert.equal(tail.time, '09:30');
  assert.equal(tail.title, '审核中 B');
  assert.equal(schedule.findQueueTail([]), null);
});

test('checkScheduleAgainstQueue 冲突检查', () => {
  const tailTs = Math.floor(new Date(2026, 11, 25, 9, 30, 0).getTime() / 1000);
  const items = [{ display_status: 10, timer_time: tailTs, title: '第 50 章 测试' }];

  const early = schedule.planSlots(1, { startDate: '2026-12-25', startTime: '09:00', intervalHours: 8 }, NOW);
  const bad = schedule.checkScheduleAgainstQueue(early.slots, items);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /2026-12-25 09:30/);
  assert.match(bad.error, /2026-12-25 10:30/);

  const late = schedule.planSlots(1, { startDate: '2026-12-25', startTime: '10:30', intervalHours: 8 }, NOW);
  const good = schedule.checkScheduleAgainstQueue(late.slots, items);
  assert.equal(good.ok, true);

  const noQueue = schedule.checkScheduleAgainstQueue(late.slots, []);
  assert.equal(noQueue.ok, true);
  assert.equal(noQueue.tail, null);
});

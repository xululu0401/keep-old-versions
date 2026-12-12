'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');

function st(patch) { return Object.assign(C.defaultState(), patch || {}); }

test('1. 默认虚构场景：400 天历史，每天 2 点拍一次，留 7 日 + 4 周 + 6 月，共 14 份', () => {
  const r = C.compute(st());
  assert.equal(r.ok, true);
  assert.equal(r.snapshotCount, 400);
  assert.equal(r.keptCount, 14);
  assert.equal(r.oldest.time, '2026-07-31 02:00');
  assert.equal(r.maxGap.text, '31 天');
  assert.equal(r.verdict.level, 'bad');
  assert.ok(r.storageGB > 0 && r.storageGB < r.storageAllGB);
});

test('2. 只留最近 3 份：400 天历史 → 仅保留最后 3 天的快照', () => {
  const r = C.compute(st({ keepLast: 3, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 }));
  assert.equal(r.ok, true);
  assert.equal(r.keptCount, 3);
  assert.equal(r.kept[0].time, '2026-12-10 02:00');
  assert.equal(r.kept[2].time, '2026-12-12 02:00');
});

test('3. 全 0 规则被拒绝', () => {
  const r = C.compute(st({ keepLast: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.field === 'keepLast'));
});

test('4. 间隔 12 小时 × 400 天 = 800 份快照，留最近 10 份', () => {
  const r = C.compute(st({ intervalHours: 12, snapHour: 2, keepLast: 10, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 }));
  assert.equal(r.ok, true);
  assert.equal(r.snapshotCount, 800);
  assert.equal(r.keptCount, 10);
});

test('5. 每月留 12 个月 = 本月 + 前 11 个月各自的最后一份，最老是 1 月 31 日', () => {
  const r = C.compute(st({ historyDays: 400, keepDaily: 0, keepWeekly: 0, keepMonthly: 12, keepYearly: 0 }));
  assert.equal(r.ok, true);
  assert.equal(r.keptCount, 12);
  assert.equal(r.oldest.time, '2026-01-31 02:00'); // 本月算 1 个，所以只回到约 316 天前，不是一整年
  assert.equal(r.oldest.ageH, 7582);
});

test('6. 晚 1 天发现，损失在 1 天内 → 达标', () => {
  const r = C.compute(st({ checks: [{ delay: 1, maxLoss: 1 }] }));
  assert.equal(r.ok, true);
  const row = r.rows[0];
  assert.equal(row.pass, true);
  assert.ok(row.found);
  assert.ok(row.lossH <= 24);
});

test('7. 晚 365 天发现，默认历史 400 天但每月只留 6 个月 → 找不回', () => {
  const r = C.compute(st({ checks: [{ delay: 365, maxLoss: 31 }] }));
  assert.equal(r.ok, true);
  const row = r.rows[0];
  assert.equal(row.pass, false);
  assert.equal(row.found, false);
});

test('8. 建议：增大每月留存数量能修好 180 天回查', () => {
  const r = C.compute(st({ checks: [{ delay: 180, maxLoss: 31 }] }));
  assert.equal(r.ok, true);
  assert.ok(r.suggestions.some(s => s.id.startsWith('more-keep') && s.kind === 'goal'));
});

test('9. 估算存储：全留 > 按规则留 > 只留最后 1 份', () => {
  const r1 = C.compute(st({ keepLast: 400, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 }));
  const r2 = C.compute(st());
  const r3 = C.compute(st({ keepLast: 1, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 }));
  assert.ok(r1.storageGB > r2.storageGB);
  assert.ok(r2.storageGB > r3.storageGB);
});

test('10. 日期解析：合法日期 2026-12-12 → 日序号 20433', () => {
  const day = C.parseDate('2026-12-12');
  assert.ok(day != null && day > 20000 && day < 25000);
  const fmt = C.fmtHour(day * 24 + 2);
  assert.equal(fmt, '2026-12-12 02:00');
});

test('11. 非法输入：日期格式错、历史天数负数、间隔不在列表里 → 返回 errors', () => {
  const r1 = C.compute(st({ today: '2026-13-01' }));
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some(e => e.field === 'today'));
  const r2 = C.compute(st({ historyDays: -10 }));
  assert.equal(r2.ok, false);
  const r3 = C.compute(st({ intervalHours: 5 }));
  assert.equal(r3.ok, false);
});

test('12. 时长格式化：25 小时 = "1 天 1 小时"，24 小时 = "1 天"', () => {
  assert.equal(C.fmtSpan(25), '1 天 1 小时');
  assert.equal(C.fmtSpan(24), '1 天');
  assert.equal(C.fmtSpan(5), '5 小时');
});

test('13. 桶归属：同一天不同小时 → 同一个 daily 桶', () => {
  const day = C.parseDate('2026-12-12');
  const h1 = day * 24 + 2, h2 = day * 24 + 14;
  assert.equal(C.bucketOf('keepDaily', h1), C.bucketOf('keepDaily', h2));
});

test('14. 周一起算：2026-12-12 是周六 → 属于 2026-12-08（周一）那周', () => {
  const fri = C.parseDate('2026-12-12');
  const mon = C.parseDate('2026-12-08');
  assert.equal(C.bucketOf('keepWeekly', fri * 24), C.bucketOf('keepWeekly', mon * 24));
});

test('15. 晚 200 天、最多丢 7 天：加月留存修不好（月末那份在出事之后），加周留存要 30 周且是最小值', () => {
  const base = st({ historyDays: 400, checks: [{ delay: 200, maxLoss: 7 }] });
  const r = C.compute(base);
  assert.equal(r.ok, true);
  assert.ok(!r.rows[0].pass);
  assert.equal(r.rows[0].eventTime, '2026-05-27 00:00');
  assert.ok(!r.suggestions.some(s => s.id === 'more-keepMonthly'));
  const wk = r.suggestions.find(s => s.id === 'more-keepWeekly');
  assert.equal(wk.patch.keepWeekly, 30);
  assert.equal(C.compute(st(Object.assign({}, base, wk.patch))).rows[0].pass, true);
  assert.equal(C.compute(st(Object.assign({}, base, { keepWeekly: 29 }))).rows[0].pass, false); // 最小性
  for (const g of r.suggestions.filter(g => g.kind === 'goal')) {
    const r2 = C.compute(st(Object.assign({}, base, g.patch)));
    assert.equal(r2.failingCount, 0, g.id + ' 承诺全部达标');
  }
});

test('16. 超出空间上限：能调就给减小建议并代回进上限；上限小于一份完整备份时明说放不下', () => {
  const base = st({ budgetGB: 250 });
  const r = C.compute(base);
  assert.ok(r.overBudget);
  const b = r.suggestions.filter(s => s.kind === 'budget');
  assert.ok(b.length >= 1);
  for (const g of b) assert.ok(C.compute(st(Object.assign({}, base, g.patch))).storageGB <= 250, g.id);
  assert.equal(r.budgetNote, null);
  const r2 = C.compute(st({ budgetGB: 100 }));
  assert.ok(r2.overBudget);
  assert.equal(r2.suggestions.filter(s => s.kind === 'budget').length, 0);
  assert.match(r2.budgetNote, /比一份完整备份 200 GB 还小/);
});

test('17. 内部：筛选算法从新到旧遍历，每条规则留满各自的桶', () => {
  const snaps = C._internal.snapshotsOf(st({ historyDays: 10, intervalHours: 24, snapHour: 2 }));
  assert.equal(snaps.list.length, 10);
  const kept = C._internal.selectKept(snaps.list, st({ keepLast: 2, keepDaily: 3, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 }));
  assert.ok(kept.length <= 5);
  assert.ok(kept.every(k => k.reasons.length > 0));
});

test('18. 内部：lookBack 找事件之前最新的快照', () => {
  const keptHours = [10, 20, 30, 40];
  assert.equal(C._internal.lookBack(keptHours, 25), 1); // 20
  assert.equal(C._internal.lookBack(keptHours, 10), -1); // 10 不算（需严格早于）
  assert.equal(C._internal.lookBack(keptHours, 50), 3); // 40
});

test('19. 内部：存储估算 = 完整 + 各间隙变化量（上限完整）', () => {
  const gb = C._internal.storageOf([0, 24, 48], 100, 2);
  assert.ok(gb >= 100 && gb <= 104);
});

test('20. JSON 导入导出往返不变', () => {
  const s = st({ label: '测试标签', keepMonthly: 12 });
  const r = C.compute(s);
  const json = C.toJSON(s, r);
  const back = C.fromJSON(json);
  assert.equal(back.ok, true);
  assert.equal(back.state.label, s.label);
  assert.equal(back.state.keepMonthly, 12);
});

test('21. 确定性：相同输入 → 相同输出', () => {
  const r1 = C.compute(st());
  const r2 = C.compute(st());
  assert.equal(r1.keptCount, r2.keptCount);
  assert.equal(r1.storageGB, r2.storageGB);
  assert.equal(r1.verdict.title, r2.verdict.title);
});


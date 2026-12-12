/* 留旧版本 · 核心引擎（纯函数，无 DOM）
 * 每隔固定小时拍一次快照 → 按「保留最近 N 份 / 每天 / 每周 / 每月 / 每年各留最后一份」规则筛选
 * → 留下哪些、最老能退到哪天、晚 L 天才发现问题时能退回哪一份、丢几天改动、估算占用空间。
 * 时间全部用「虚拟日历上的整点小时序号」计算（UTC 日期算术，不受时区影响）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AppCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const INTERVALS = [1, 2, 3, 4, 6, 8, 12, 24, 48, 72, 168];
  const RULES = ['keepLast', 'keepDaily', 'keepWeekly', 'keepMonthly', 'keepYearly'];
  const RULE_LABEL = { keepLast: '最近几份', keepDaily: '每天留一份', keepWeekly: '每周留一份', keepMonthly: '每月留一份', keepYearly: '每年留一份' };
  const RULE_UNIT = { keepLast: '份', keepDaily: '天', keepWeekly: '周', keepMonthly: '个月', keepYearly: '年' };
  const MAX_COUNT = 1000;
  const MAX_SNAPSHOTS = 100000;
  const MAX_ROWS = 12;

  function defaultState() {
    return {
      label: '家里电脑的照片和文档',
      today: '2026-12-12',
      historyDays: 400,
      intervalHours: 24,
      snapHour: 2,
      keepLast: 0,
      keepDaily: 7,
      keepWeekly: 4,
      keepMonthly: 6,
      keepYearly: 0,
      fullGB: 200,
      changeGBPerDay: 1.5,
      budgetGB: 300,
      checks: [
        { delay: 1, maxLoss: 1 },
        { delay: 3, maxLoss: 1 },
        { delay: 7, maxLoss: 1 },
        { delay: 14, maxLoss: 7 },
        { delay: 30, maxLoss: 7 },
        { delay: 90, maxLoss: 31 },
        { delay: 180, maxLoss: 31 },
        { delay: 365, maxLoss: 31 }
      ]
    };
  }

  // ---------- 日期工具（UTC 日序号） ----------
  function parseDate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const [y, m, d] = s.split('-').map(Number);
    const t = Date.UTC(y, m - 1, d);
    const dt = new Date(t);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    if (y < 1971 || y > 2200) return null;
    return Math.round(t / 86400000);
  }
  function dayToDate(day) {
    const dt = new Date(day * 86400000);
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), dow: dt.getUTCDay() };
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function fmtHour(h) {
    const day = Math.floor(h / 24), hr = ((h % 24) + 24) % 24;
    const x = dayToDate(day);
    return x.y + '-' + pad(x.m) + '-' + pad(x.d) + ' ' + pad(hr) + ':00';
  }
  function fmtDay(day) { const x = dayToDate(day); return x.y + '-' + pad(x.m) + '-' + pad(x.d); }
  function bucketOf(rule, h) {
    const day = Math.floor(h / 24);
    if (rule === 'keepDaily') return day;
    if (rule === 'keepWeekly') { const dow = dayToDate(day).dow; return day - ((dow + 6) % 7); } // 周一起算
    if (rule === 'keepMonthly') { const x = dayToDate(day); return x.y * 12 + x.m; }
    if (rule === 'keepYearly') return dayToDate(day).y;
    return h;
  }
  // 时长（小时）→ 中文
  function fmtSpan(hours) {
    if (hours == null) return '—';
    const d = Math.floor(hours / 24), h = hours % 24;
    if (d === 0) return h + ' 小时';
    if (h === 0) return d + ' 天';
    return d + ' 天 ' + h + ' 小时';
  }

  // ---------- 校验 ----------
  function isInt(v) { return typeof v === 'number' && Number.isInteger(v); }
  function validate(s) {
    const errors = [];
    const add = (field, msg) => errors.push({ field, msg });
    if (!s || typeof s !== 'object') return [{ field: 'state', msg: '输入格式不对' }];
    if (typeof s.label !== 'string' || s.label.length > 60) add('label', '名称最多 60 个字');
    if (parseDate(s.today) == null) add('today', '「今天」要写成 2026-12-12 这样的有效日期（1971–2200 年）');
    if (!isInt(s.historyDays) || s.historyDays < 1 || s.historyDays > 3650) add('historyDays', '已经备份了几天：填 1–3650 的整数');
    if (!INTERVALS.includes(s.intervalHours)) add('intervalHours', '拍快照间隔只能从列表里选');
    if (!isInt(s.snapHour) || s.snapHour < 0 || s.snapHour > 23) add('snapHour', '几点拍：填 0–23 的整数');
    let any = 0;
    for (const r of RULES) {
      if (!isInt(s[r]) || s[r] < 0 || s[r] > MAX_COUNT) add(r, RULE_LABEL[r] + '：填 0–' + MAX_COUNT + ' 的整数');
      else any += s[r];
    }
    if (errors.every(e => !RULES.includes(e.field)) && any === 0) add('keepLast', '五条规则全是 0，什么都不留；至少一条要大于 0');
    const num = (v) => typeof v === 'number' && Number.isFinite(v);
    if (!num(s.fullGB) || s.fullGB <= 0 || s.fullGB > 100000) add('fullGB', '一份完整数据多大：填大于 0、不超过 100000 的 GB 数');
    if (!num(s.changeGBPerDay) || s.changeGBPerDay < 0 || s.changeGBPerDay > 100000) add('changeGBPerDay', '每天改动量：填 0–100000 的 GB 数');
    if (s.budgetGB !== null && (!num(s.budgetGB) || s.budgetGB < 0 || s.budgetGB > 1000000)) add('budgetGB', '空间上限：留空，或填 0–1000000 的 GB 数');
    if (!Array.isArray(s.checks) || s.checks.length > MAX_ROWS) add('checks', '回查行最多 ' + MAX_ROWS + ' 行');
    else s.checks.forEach((c, i) => {
      if (!c || !isInt(c.delay) || c.delay < 0 || c.delay > 3650) add('checks.' + i + '.delay', '第 ' + (i + 1) + ' 行「晚几天发现」：填 0–3650 的整数');
      if (c && c.maxLoss !== null && (!num(c.maxLoss) || c.maxLoss < 0 || c.maxLoss > 3650)) add('checks.' + i + '.maxLoss', '第 ' + (i + 1) + ' 行「最多丢几天」：留空或填 0–3650');
    });
    if (!errors.length) {
      const total = Math.floor((s.historyDays * 24 - 1 - s.snapHour) / s.intervalHours) + 1;
      if (s.snapHour >= s.historyDays * 24) add('snapHour', '还没到第一次拍快照的时间');
      else if (total > MAX_SNAPSHOTS) add('intervalHours', '快照总数 ' + total + ' 份超过上限 ' + MAX_SNAPSHOTS + '，请放大间隔或缩短天数');
    }
    return errors;
  }

  // ---------- 快照与筛选 ----------
  function snapshotsOf(s) {
    const today = parseDate(s.today);
    const startDay = today - s.historyDays + 1;
    const nowH = (today + 1) * 24; // 今天结束（24:00）
    const out = [];
    for (let h = startDay * 24 + s.snapHour; h < nowH; h += s.intervalHours) out.push(h);
    return { list: out, nowH, startDay, today };
  }
  // restic forget 同款语义：每条规则从新到旧，遇到新的时间桶就留下该桶里最新的一份，留满 N 个桶为止
  function selectKept(snaps, s) {
    const n = snaps.length;
    const reasons = new Map();
    const mark = (i, why) => { if (!reasons.has(i)) reasons.set(i, []); reasons.get(i).push(why); };
    if (s.keepLast > 0) for (let k = 0; k < Math.min(s.keepLast, n); k++) mark(n - 1 - k, 'keepLast');
    for (const r of ['keepDaily', 'keepWeekly', 'keepMonthly', 'keepYearly']) {
      let left = s[r], last = null;
      for (let i = n - 1; i >= 0 && left > 0; i--) {
        const b = bucketOf(r, snaps[i]);
        if (b !== last) { mark(i, r); last = b; left--; }
      }
    }
    const idx = [...reasons.keys()].sort((a, b) => a - b);
    return idx.map(i => ({ hour: snaps[i], reasons: reasons.get(i) }));
  }
  function bucketCount(snaps, r) {
    if (r === 'keepLast') return snaps.length;
    const set = new Set(); for (const h of snaps) set.add(bucketOf(r, h)); return set.size;
  }
  function storageOf(keptHours, fullGB, change) {
    if (!keptHours.length) return 0;
    let total = fullGB;
    for (let i = 1; i < keptHours.length; i++) total += Math.min(fullGB, change * (keptHours[i] - keptHours[i - 1]) / 24);
    return total;
  }
  // 事件发生在 eventH，能退回的是事件之前（严格早于）最新的一份
  function lookBack(keptHours, eventH) {
    let lo = 0, hi = keptHours.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (keptHours[mid] < eventH) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  }
  function round2(x) { return Math.round(x * 100) / 100; }

  function evaluate(s, snapsInfo) {
    const info = snapsInfo || snapshotsOf(s);
    const kept = selectKept(info.list, s);
    const keptHours = kept.map(k => k.hour);
    const rows = s.checks.map((c, i) => {
      const eventH = info.nowH - c.delay * 24;
      const j = lookBack(keptHours, eventH);
      const tooEarly = eventH <= info.list[0]; // 事件早于第一份快照：任何规则都救不回
      if (j < 0) return { i, delay: c.delay, maxLoss: c.maxLoss, eventH, found: false, tooEarly, pass: false };
      const lossH = eventH - keptHours[j];
      const pass = c.maxLoss === null ? true : lossH <= c.maxLoss * 24 + 1e-9;
      return { i, delay: c.delay, maxLoss: c.maxLoss, eventH, found: true, tooEarly, snapH: keptHours[j], lossH, pass };
    });
    let maxGap = null;
    for (let i = 1; i < keptHours.length; i++) {
      const g = keptHours[i] - keptHours[i - 1];
      if (!maxGap || g > maxGap.hours) maxGap = { hours: g, from: keptHours[i - 1], to: keptHours[i] };
    }
    const storage = storageOf(keptHours, s.fullGB, s.changeGBPerDay);
    const storageAll = storageOf(info.list, s.fullGB, s.changeGBPerDay);
    return { kept, keptHours, rows, maxGap, storage, storageAll, info };
  }

  function goalsOk(ev) { return ev.rows.every(r => r.pass); }
  function withPatch(s, patch) { return Object.assign({}, s, patch); }

  // 增大单条规则能否修好全部回查行：保留集合随计数单调增大 → 二分找最小值
  function searchIncrease(s, info, r) {
    const cap = Math.min(MAX_COUNT, bucketCount(info.list, r));
    if (s[r] >= cap) return null;
    if (!goalsOk(evaluate(withPatch(s, { [r]: cap }), info))) return null;
    let lo = s[r] + 1, hi = cap;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (goalsOk(evaluate(withPatch(s, { [r]: mid }), info))) hi = mid; else lo = mid + 1; }
    return lo;
  }
  // 减小单条规则能否塞进空间上限：存储随保留集合单调 → 二分找最大值
  function searchDecrease(s, info, r) {
    if (s[r] === 0) return null;
    // 存储随保留份数单调不减 → fits 在合法区间内单调，二分找最大可行值
    const othersOn = RULES.some(k => k !== r && s[k] > 0);
    const fits = v => evaluate(withPatch(s, { [r]: v }), info).storage <= s.budgetGB + 1e-9;
    let lo = othersOn ? 0 : 1, hi = s[r] - 1, best = null;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (fits(mid)) { best = mid; lo = mid + 1; } else hi = mid - 1; }
    return best;
  }

  // 组合调法（精确）：留存集合 = 各规则保留集合的并集，所以一行回查达标 ⇔ 某一条规则自己就留下了窗口
  // [出事时刻 − 最多丢几天, 出事时刻) 里的一份。先算每条规则覆盖每一行所需的最少份数 need[r][j]，
  // 再在「只增不减」的候选值里枚举所有组合，留下覆盖全部行的极小组合，按估算占用取最省的那个。
  function failCount(ev) { return ev.rows.filter(r => !r.pass).length; }
  function repsOf(list, r) { // 规则 r 从新到旧依次留下的代表快照（第 k 个 = 份数为 k 时最老的那份）
    const out = []; let last = null;
    for (let i = list.length - 1; i >= 0; i--) { const b = r === 'keepLast' ? i : bucketOf(r, list[i]); if (b !== last) { out.push(list[i]); last = b; } }
    return out;
  }
  function needTable(s, info) {
    const reps = {}, need = {};
    for (const r of RULES) {
      reps[r] = repsOf(info.list, r);
      need[r] = s.checks.map(c => {
        const eventH = info.nowH - c.delay * 24;
        const lo = c.maxLoss === null ? -Infinity : eventH - c.maxLoss * 24 - 1e-9;
        for (let k = 0; k < reps[r].length && k < MAX_COUNT; k++) { const h = reps[r][k]; if (h < eventH && h >= lo) return k + 1; if (h < lo) break; }
        return Infinity;
      });
    }
    return { reps, need };
  }
  function storageFromReps(reps, counts, s) {
    const set = new Set(); for (const r of RULES) for (let k = 0; k < counts[r] && k < reps[r].length; k++) set.add(reps[r][k]);
    const hs = [...set].sort((a, b) => a - b);
    return { storage: storageOf(hs, s.fullGB, s.changeGBPerDay), kept: hs.length };
  }
  function searchCombo(s, info) {
    const { reps, need } = needTable(s, info);
    const m = s.checks.length;
    const cand = RULES.map(r => { const v = new Set([s[r]]); for (const n of need[r]) if (n !== Infinity && n > s[r]) v.add(n); return [...v].sort((a, b) => a - b); });
    let total = 1; for (const c of cand) total *= c.length;
    if (total > 2000000) return null;
    const covers = cnt => { for (let j = 0; j < m; j++) { let ok = false; for (let q = 0; q < RULES.length; q++) if (cnt[q] >= need[RULES[q]][j]) { ok = true; break; } if (!ok) return false; } return true; };
    const good = []; const idx = new Array(RULES.length).fill(0);
    for (let t = 0; t < total; t++) {
      let x = t; for (let q = 0; q < RULES.length; q++) { idx[q] = x % cand[q].length; x = Math.floor(x / cand[q].length); }
      const cnt = idx.map((i, q) => cand[q][i]);
      if (covers(cnt)) good.push(cnt);
    }
    if (!good.length) return null;
    // 占用随每条规则的份数单调不减，最优解一定在极小组合里；极小 = 任何一条降到下一个候选值就不再覆盖
    let best = null;
    for (const cnt of good) {
      let minimal = true;
      for (let q = 0; q < RULES.length && minimal; q++) { const i = cand[q].indexOf(cnt[q]); if (i > 0) { const c2 = cnt.slice(); c2[q] = cand[q][i - 1]; if (covers(c2)) minimal = false; } }
      if (!minimal) continue;
      const counts = {}; RULES.forEach((r, q) => { counts[r] = cnt[q]; });
      const st = storageFromReps(reps, counts, s);
      if (!best || st.storage < best.storage - 1e-9 || (Math.abs(st.storage - best.storage) <= 1e-9 && st.kept < best.kept)) best = { counts, storage: st.storage, kept: st.kept };
    }
    const patch = {}; for (const r of RULES) if (best.counts[r] !== s[r]) patch[r] = best.counts[r];
    const ev = evaluate(withPatch(s, patch), info);
    if (failCount(ev) > 0) return null; // 防御：快路径与完整计算不一致时不给建议
    return { patch, ev, rules: RULES.filter(r => r in patch) };
  }

  function suggestionsOf(s, ev) {
    const out = [];
    const failing = ev.rows.filter(r => !r.pass);
    const hopeless = failing.filter(r => r.tooEarly);
    if (failing.length && !hopeless.length) {
      for (const r of RULES) {
        const v = searchIncrease(s, ev.info, r);
        if (v == null) continue;
        const ev2 = evaluate(withPatch(s, { [r]: v }), ev.info);
        out.push({
          id: 'more-' + r, kind: 'goal', patch: { [r]: v },
          title: RULE_LABEL[r] + '：' + s[r] + ' → ' + v + ' ' + RULE_UNIT[r],
          detail: '所有回查行都达标；留存从 ' + ev.kept.length + ' 份变成 ' + ev2.kept.length + ' 份，估算占用 ' + round2(ev.storage) + ' → ' + round2(ev2.storage) + ' GB',
          kept: ev2.kept.length, storage: round2(ev2.storage)
        });
      }
      out.sort((a, b) => a.storage - b.storage || a.kept - b.kept);
      const combo = searchCombo(s, ev.info);
      if (combo && combo.rules.length > 1 && !(out.length && out[0].storage <= round2(combo.ev.storage))) {
        out.unshift({
          id: 'combo', kind: 'goal', patch: combo.patch,
          title: '最省空间：一起调 ' + combo.rules.length + ' 条：' + combo.rules.map(r => RULE_LABEL[r] + ' ' + s[r] + '→' + combo.patch[r]).join('，'),
          detail: '所有回查行都达标；留存从 ' + ev.kept.length + ' 份变成 ' + combo.ev.kept.length + ' 份，估算占用 ' + round2(ev.storage) + ' → ' + round2(combo.ev.storage) + ' GB',
          kept: combo.ev.kept.length, storage: round2(combo.ev.storage)
        });
      }
    }
    if (s.budgetGB !== null && ev.storage > s.budgetGB + 1e-9) {
      for (const r of RULES) {
        const v = searchDecrease(s, ev.info, r);
        if (v == null) continue;
        const ev2 = evaluate(withPatch(s, { [r]: v }), ev.info);
        const broke = ev2.rows.filter(x => !x.pass).length - failing.length;
        out.push({
          id: 'less-' + r, kind: 'budget', patch: { [r]: v },
          title: RULE_LABEL[r] + '：' + s[r] + ' → ' + v + ' ' + RULE_UNIT[r],
          detail: '估算占用 ' + round2(ev.storage) + ' → ' + round2(ev2.storage) + ' GB，进入上限 ' + s.budgetGB + ' GB' + (broke > 0 ? '；代价：多 ' + broke + ' 行回查不达标' : '；回查结果不变差'),
          kept: ev2.kept.length, storage: round2(ev2.storage)
        });
      }
    }
    let budgetNote = null;
    if (s.budgetGB !== null && ev.storage > s.budgetGB + 1e-9 && !out.some(x => x.kind === 'budget')) {
      budgetNote = s.budgetGB < s.fullGB - 1e-9
        ? '上限 ' + s.budgetGB + ' GB 比一份完整备份 ' + s.fullGB + ' GB 还小，任何留存规则都放不下，先换更大的盘或缩小备份范围'
        : '单改一条规则进不了 ' + s.budgetGB + ' GB 上限，需要同时调小几条';
    }
    return { list: out.slice(0, 6), hopeless, budgetNote };
  }

  function compute(state) {
    const errors = validate(state);
    if (errors.length) return { ok: false, errors };
    const s = state;
    const ev = evaluate(s);
    const sug = suggestionsOf(s, ev);
    const failing = ev.rows.filter(r => !r.pass);
    const oldest = ev.keptHours[0];
    const overBudget = s.budgetGB !== null && ev.storage > s.budgetGB + 1e-9;
    let verdict;
    if (!failing.length && !overBudget) verdict = { level: 'ok', title: '这套规则够用：' + ev.rows.length + ' 行回查全部达标', sub: '留 ' + ev.kept.length + ' 份，估算占用 ' + round2(ev.storage) + ' GB' };
    else if (!failing.length) verdict = { level: 'warn', title: '回查都达标，但估算占用超出上限', sub: round2(ev.storage) + ' GB > ' + s.budgetGB + ' GB' };
    else {
      const worst = failing.reduce((a, b) => (b.delay > a.delay ? b : a));
      const none = failing.filter(r => !r.found);
      verdict = {
        level: 'bad',
        title: none.length ? '晚 ' + Math.min(...none.map(r => r.delay)) + ' 天才发现的问题，已经没有旧版本可退' : '有 ' + failing.length + ' 行回查丢得比你能接受的多',
        sub: failing.length + ' / ' + ev.rows.length + ' 行不达标，最晚一行：晚 ' + worst.delay + ' 天' + (overBudget ? '；估算占用也超出上限' : '')
      };
    }
    return {
      ok: true,
      snapshotCount: ev.info.list.length,
      keptCount: ev.kept.length,
      kept: ev.kept.map(k => ({ hour: k.hour, time: fmtHour(k.hour), ageH: ev.info.nowH - k.hour, reasons: k.reasons })),
      oldest: oldest == null ? null : { time: fmtHour(oldest), ageH: ev.info.nowH - oldest },
      firstSnapshot: fmtHour(ev.info.list[0]),
      nowLabel: fmtDay(ev.info.today) + ' 24:00',
      rows: ev.rows.map(r => Object.assign({}, r, {
        eventTime: fmtHour(r.eventH), snapTime: r.found ? fmtHour(r.snapH) : null,
        lossText: r.found ? fmtSpan(r.lossH) : null
      })),
      maxGap: ev.maxGap && { hours: ev.maxGap.hours, text: fmtSpan(ev.maxGap.hours), from: fmtHour(ev.maxGap.from), to: fmtHour(ev.maxGap.to) },
      storageGB: round2(ev.storage), storageAllGB: round2(ev.storageAll), overBudget,
      failingCount: failing.length,
      verdict,
      suggestions: sug.list,
      budgetNote: sug.budgetNote,
      hopeless: sug.hopeless.map(r => ({ delay: r.delay })),
      calendar: calendarOf(ev, 13)
    };
  }

  // 最近 months 个月的日历格：每天 0 = 没拍/早于开始，1 = 拍了但删了，2 = 有留下的
  function calendarOf(ev, months) {
    const today = ev.info.today; const t = dayToDate(today);
    const keptDays = new Set(ev.keptHours.map(h => Math.floor(h / 24)));
    const snapDays = new Set(ev.info.list.map(h => Math.floor(h / 24)));
    const out = [];
    for (let k = months - 1; k >= 0; k--) {
      let y = t.y, m = t.m - k; while (m <= 0) { m += 12; y--; }
      const first = Math.round(Date.UTC(y, m - 1, 1) / 86400000);
      const len = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const days = [];
      for (let d = 0; d < len; d++) {
        const day = first + d;
        days.push(day > today ? -1 : keptDays.has(day) ? 2 : snapDays.has(day) ? 1 : 0);
      }
      out.push({ label: y + '-' + pad(m), days });
    }
    return out;
  }

  // ---------- 导出 ----------
  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-?\d+(\.\d+)?$/.test(s))) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCSV(state, r) {
    const L = [['类别', '晚几天发现/时间', '出问题时刻/保留原因', '能退回的版本', '丢掉的改动', '能接受', '是否达标'].map(csvCell).join(',')];
    for (const x of r.rows) L.push(['回查', x.delay, x.eventTime, x.snapTime || '无', x.lossText || '找不回', x.maxLoss == null ? '不限' : x.maxLoss + ' 天', x.pass ? '达标' : '不达标'].map(csvCell).join(','));
    for (const k of r.kept.slice().reverse()) L.push(['留下的快照', k.time, k.reasons.map(z => RULE_LABEL[z]).join(' / '), '', '', '', ''].map(csvCell).join(','));
    return '\ufeff' + L.join('\r\n') + '\r\n';
  }
  function toMarkdown(state, r) {
    const s = state;
    const L = ['# 留旧版本：' + s.label, '', '> 默认数据是虚构示例；结果只按你填的规则推算，不代表任何备份软件的实际行为。', '',
      '**结论**：' + r.verdict.title + '（' + r.verdict.sub + '）', '',
      '- 规则：最近 ' + s.keepLast + ' 份 / 每天 ' + s.keepDaily + ' / 每周 ' + s.keepWeekly + ' / 每月 ' + s.keepMonthly + ' / 每年 ' + s.keepYearly,
      '- 每 ' + s.intervalHours + ' 小时拍一次（' + s.snapHour + ' 点起），已备份 ' + s.historyDays + ' 天，共拍 ' + r.snapshotCount + ' 份，留下 ' + r.keptCount + ' 份',
      '- 最老能退到 ' + (r.oldest ? r.oldest.time : '—') + '；留存之间最长空档 ' + (r.maxGap ? r.maxGap.text : '—'),
      '- 估算占用 ' + r.storageGB + ' GB（全部不删要 ' + r.storageAllGB + ' GB）' + (s.budgetGB != null ? '，上限 ' + s.budgetGB + ' GB' : ''), '',
      '| 晚几天发现 | 出问题时刻 | 能退回的版本 | 丢掉的改动 | 能接受 | 结果 |', '|---|---|---|---|---|---|'];
    for (const x of r.rows) L.push('| ' + x.delay + ' | ' + x.eventTime + ' | ' + (x.snapTime || '无') + ' | ' + (x.lossText || '找不回') + ' | ' + (x.maxLoss == null ? '不限' : x.maxLoss + ' 天') + ' | ' + (x.pass ? '达标' : '不达标') + ' |');
    if (r.suggestions.length) { L.push('', '## 可以怎么改'); for (const g of r.suggestions) L.push('- ' + g.title + '：' + g.detail); }
    return L.join('\n') + '\n';
  }
  function toJSON(state, r) {
    return JSON.stringify({ app: 'keep-old-versions', version: 1, note: '输入与这一次计算结果的快照；默认数据为虚构示例。', input: state, result: { verdict: r.verdict, keptCount: r.keptCount, storageGB: r.storageGB, rows: r.rows.map(x => ({ delay: x.delay, snapTime: x.snapTime, lossHours: x.found ? x.lossH : null, pass: x.pass })) } }, null, 2);
  }
  function fromJSON(text) {
    let o; try { o = JSON.parse(text); } catch (e) { return { ok: false, error: '不是有效的 JSON 文件' }; }
    const input = o && o.app === 'keep-old-versions' ? o.input : null;
    if (!input) return { ok: false, error: '这不是「留旧版本」导出的备份文件' };
    const s = Object.assign(defaultState(), input);
    const errs = validate(s);
    if (errs.length) return { ok: false, error: '备份里有不合法的值：' + errs[0].msg };
    return { ok: true, state: s };
  }

  return { INTERVALS, RULES, RULE_LABEL, RULE_UNIT, MAX_ROWS, defaultState, validate, compute, parseDate, fmtHour, fmtSpan, bucketOf,
    _internal: { snapshotsOf, selectKept, storageOf, lookBack, evaluate, searchCombo }, toCSV, toMarkdown, toJSON, fromJSON };
});

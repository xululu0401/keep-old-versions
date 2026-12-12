(function () {
  'use strict';
  var C = window.AppCore;
  var STORAGE_KEY = 'keep-old-versions:v1';
  var $ = function (id) { return document.getElementById(id); };
  var NUM_FIELDS = ['historyDays', 'snapHour', 'keepLast', 'keepDaily', 'keepWeekly', 'keepMonthly', 'keepYearly'];
  var DEC_FIELDS = ['fullGB', 'changeGBPerDay'];
  var state = C.defaultState();
  var lastResult = null;
  var undoStack = [];

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function parseNum(v) { v = String(v).trim(); if (v === '') return NaN; return /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : NaN; }
  function note(msg, bad) { var n = $('note'); n.textContent = msg; n.style.color = bad ? 'var(--err)' : 'var(--ok)'; }

  // ---------- 表单 ↔ state ----------
  var sel = $('intervalHours');
  C.INTERVALS.forEach(function (h) {
    var o = document.createElement('option'); o.value = h;
    o.textContent = h < 24 ? '每 ' + h + ' 小时' : h === 24 ? '每天一次' : h === 168 ? '每周一次' : '每 ' + (h / 24) + ' 天';
    sel.appendChild(o);
  });

  function fillForm() {
    $('label').value = state.label;
    $('today').value = state.today;
    sel.value = String(state.intervalHours);
    NUM_FIELDS.concat(DEC_FIELDS).forEach(function (k) { $(k).value = state[k]; });
    $('budgetGB').value = state.budgetGB == null ? '' : state.budgetGB;
  }
  function readForm() {
    state.label = $('label').value;
    state.today = $('today').value.trim();
    state.intervalHours = Number(sel.value);
    NUM_FIELDS.concat(DEC_FIELDS).forEach(function (k) { state[k] = parseNum($(k).value); });
    var b = $('budgetGB').value.trim();
    state.budgetGB = b === '' ? null : parseNum(b);
  }

  // ---------- 渲染 ----------
  function renderErrors(errors) {
    var box = $('errBox');
    document.querySelectorAll('input.bad').forEach(function (el) { el.classList.remove('bad'); });
    document.querySelectorAll('[data-check]').forEach(function (el) { el.classList.remove('bad'); });
    if (!errors) { box.innerHTML = ''; return; }
    errors.forEach(function (e) {
      var m = /^checks\.(\d+)\.(delay|maxLoss)$/.exec(e.field);
      var el = m ? document.querySelector('[data-check="' + m[1] + '"][data-k="' + m[2] + '"]') : $(e.field);
      if (el) el.classList.add('bad');
    });
    box.innerHTML = '<div class="banner err"><b>有 ' + errors.length + ' 处要改一下，改好前结果和导出暂停：</b><ul>' +
      errors.map(function (e) { return '<li>' + esc(e.msg) + '</li>'; }).join('') + '</ul></div>';
  }

  function kpi(l, v, n) { return '<div class="kpi"><div class="kpi-l">' + esc(l) + '</div><div class="kpi-v">' + esc(v) + '</div><div class="kpi-n">' + esc(n) + '</div></div>'; }
  function ageText(h) { return C.fmtSpan(h) + '前'; }

  function renderResult(r) {
    var v = $('verdict');
    v.className = 'verdict' + (r.verdict.level === 'bad' ? ' bad' : r.verdict.level === 'warn' ? ' warn' : '');
    $('vTitle').textContent = r.verdict.title;
    $('vSub').textContent = r.verdict.sub;
    $('kpis').innerHTML =
      kpi('留下几份', r.keptCount + ' / ' + r.snapshotCount, '共拍 ' + r.snapshotCount + ' 份，其余按规则删掉') +
      kpi('最老能退到', r.oldest ? r.oldest.time : '—', r.oldest ? ageText(r.oldest.ageH) : '') +
      kpi('留存间最长空档', r.maxGap ? r.maxGap.text : '—', r.maxGap ? r.maxGap.from + ' → ' + r.maxGap.to : '只留了一份') +
      kpi('估算占用', r.storageGB + ' GB', (state.budgetGB != null ? '上限 ' + state.budgetGB + ' GB · ' : '') + '全不删要 ' + r.storageAllGB + ' GB');
    $('cal').innerHTML = r.calendar.map(function (m) {
      return '<div class="cal-row"><div class="cal-l">' + esc(m.label) + '</div><div class="cal-days">' +
        m.days.map(function (d) { return '<div class="d' + (d === 2 ? ' k' : d === 1 ? ' s' : d === -1 ? ' f' : '') + '"></div>'; }).join('') + '</div></div>';
    }).join('');
    var older = r.kept.filter(function (k) { return k.ageH > 400 * 24; }).length;
    $('keptList').innerHTML = (older ? '<span class="hint">日历只画最近 13 个月；更早还有 ' + older + ' 份留着。</span>' : '') +
      r.kept.slice().reverse().map(function (k) {
        return '<span class="kept-chip" title="' + esc(k.reasons.map(function (z) { return C.RULE_LABEL[z]; }).join(' / ')) + '">' + esc(k.time) + '</span>';
      }).join('');
  }

  function renderRows(r) {
    var rows = state.checks.map(function (c, i) {
      var x = r && r.rows[i];
      var res = !x ? '<td>—</td><td>—</td><td>—</td><td>—</td>' :
        '<td>' + esc(x.eventTime) + '</td><td>' + (x.snapTime ? esc(x.snapTime) : '<b style="color:var(--err)">没有更早的版本</b>') + '</td>' +
        '<td>' + (x.lossText ? esc(x.lossText) : '找不回') + '</td><td><span class="tag ' + (x.pass ? 'ok' : 'bad') + '">' + (x.pass ? '达标' : '不达标') + '</span></td>';
      return '<tr><td><input data-check="' + i + '" data-k="delay" inputmode="numeric" value="' + esc(c.delay) + '" style="width:72px"> 天</td>' +
        '<td><input data-check="' + i + '" data-k="maxLoss" inputmode="decimal" placeholder="不限" value="' + esc(c.maxLoss == null ? '' : c.maxLoss) + '" style="width:72px"> 天</td>' +
        res + '<td><button class="btn btn-x" data-del="' + i + '"' + (state.checks.length <= 1 ? ' disabled' : '') + '>删</button></td></tr>';
    });
    $('tbody').innerHTML = rows.join('');
    $('btnAddRow').disabled = state.checks.length >= C.MAX_ROWS;
  }

  function renderSugs(r) {
    var box = $('sugs');
    if (!r) { box.innerHTML = '<p class="empty">先把上面的错误改掉。</p>'; return; }
    var html = '';
    if (r.hopeless.length) {
      html += '<p class="empty">晚 ' + r.hopeless.map(function (h) { return h.delay; }).join('、') + ' 天那几行出事时还没开始备份（第一份是 ' + esc(r.firstSnapshot) + '），改留存规则也救不回，只能把这几行删掉或接受。</p>';
    }
    if (r.budgetNote) html += '<p class="empty">' + esc(r.budgetNote) + '</p>';
    if (!r.suggestions.length && !html) html = '<p class="empty">' + (r.failingCount ? '单改一条规则修不好剩下的行。' : '现在的规则已经满足全部回查行，没有需要改的。') + '</p>';
    html += r.suggestions.map(function (g, i) {
      return '<div class="sug' + (g.kind === 'budget' ? ' budget' : '') + '"><div class="sug-b"><div class="sug-t">' + esc(g.title) + '</div><div class="sug-d">' + esc(g.detail) + '</div></div>' +
        '<button class="btn btn-p" data-sug="' + i + '">采用</button></div>';
    }).join('');
    box.innerHTML = html;
  }

  function setExports(on) { ['btnCsv', 'btnMd', 'btnJson', 'btnPng'].forEach(function (id) { $(id).disabled = !on; }); }

  function recompute() {
    var r = C.compute(state);
    if (!r.ok) {
      lastResult = null;
      renderErrors(r.errors);
      $('resultPanel').style.opacity = '.45';
      renderRows(null); renderSugs(null); setExports(false);
      return;
    }
    lastResult = r;
    renderErrors(null);
    $('resultPanel').style.opacity = '';
    renderResult(r); renderRows(r); renderSugs(r); setExports(true);
  }

  // ---------- 事件 ----------
  ['label', 'today', 'intervalHours', 'budgetGB'].concat(NUM_FIELDS, DEC_FIELDS).forEach(function (id) {
    $(id).addEventListener('input', function () { readForm(); recompute(); });
    $(id).addEventListener('change', function () { readForm(); recompute(); });
  });
  $('tbody').addEventListener('change', function (ev) {
    var t = ev.target; if (!t.dataset || t.dataset.check == null) return;
    var i = Number(t.dataset.check), k = t.dataset.k, v = t.value.trim();
    state.checks[i][k] = k === 'maxLoss' && v === '' ? null : parseNum(v);
    recompute();
    var again = document.querySelector('[data-check="' + i + '"][data-k="' + k + '"]'); if (again) again.focus();
  });
  $('tbody').addEventListener('click', function (ev) {
    var d = ev.target.dataset && ev.target.dataset.del; if (d == null) return;
    state.checks.splice(Number(d), 1); recompute();
  });
  $('btnAddRow').addEventListener('click', function () {
    var last = state.checks[state.checks.length - 1];
    state.checks.push({ delay: last ? Math.min(3650, last.delay * 2 || 1) : 1, maxLoss: last ? last.maxLoss : 1 });
    recompute();
  });
  $('sugs').addEventListener('click', function (ev) {
    var i = ev.target.dataset && ev.target.dataset.sug; if (i == null || !lastResult) return;
    var g = lastResult.suggestions[Number(i)]; if (!g) return;
    undoStack.push(clone(state));
    Object.keys(g.patch).forEach(function (k) { state[k] = g.patch[k]; });
    fillForm(); recompute();
    $('btnUndo').disabled = false;
    note('已采用：' + g.title);
  });
  $('btnUndo').addEventListener('click', function () {
    if (!undoStack.length) return;
    state = undoStack.pop(); fillForm(); recompute();
    $('btnUndo').disabled = !undoStack.length;
    note('已撤销上一次采用');
  });
  $('btnSave').addEventListener('click', function () {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); note('已保存到本机浏览器，刷新后会自动恢复'); }
    catch (e) { note('浏览器不允许保存：' + e.message, true); }
  });
  $('btnReset').addEventListener('click', function () {
    undoStack.push(clone(state)); $('btnUndo').disabled = false;
    state = C.defaultState(); fillForm(); recompute();
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
    note('已恢复默认示例，并清除本机保存');
  });
  $('btnImport').addEventListener('click', function () { $('fileImport').value = ''; $('fileImport').click(); });
  $('fileImport').addEventListener('change', function () {
    var f = this.files && this.files[0]; if (!f) return;
    if (f.size > 1024 * 1024) { note('文件超过 1 MB，不像是本工具导出的备份', true); return; }
    var rd = new FileReader();
    rd.onload = function () {
      var res = C.fromJSON(String(rd.result));
      if (!res.ok) { note('没导入：' + res.error + '（当前内容没变）', true); return; }
      undoStack.push(clone(state)); $('btnUndo').disabled = false;
      state = res.state; fillForm(); recompute(); note('已导入 ' + f.name);
    };
    rd.onerror = function () { note('读取文件失败', true); };
    rd.readAsText(f);
  });

  function download(blob, name) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500);
  }
  $('btnCsv').addEventListener('click', function () { if (lastResult) download(new Blob([C.toCSV(state, lastResult)], { type: 'text/csv;charset=utf-8' }), 'keep-old-versions.csv'); });
  $('btnMd').addEventListener('click', function () { if (lastResult) download(new Blob([C.toMarkdown(state, lastResult)], { type: 'text/markdown;charset=utf-8' }), 'keep-old-versions.md'); });
  $('btnJson').addEventListener('click', function () { if (lastResult) download(new Blob([C.toJSON(state, lastResult)], { type: 'application/json' }), 'keep-old-versions.json'); });

  // ---------- 结果卡 PNG 1080×1350 ----------
  function wrapText(ctx, text, maxW) {
    var lines = [], cur = '';
    for (var i = 0; i < text.length; i++) {
      var t = cur + text[i];
      if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = text[i]; } else cur = t;
    }
    if (cur) lines.push(cur);
    return lines;
  }
  function drawCard(r) {
    var W = 1080, H = 1350, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var x = cv.getContext('2d'), F = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif', M = 'Menlo,Consolas,monospace';
    x.fillStyle = '#f6f7f4'; x.fillRect(0, 0, W, H);
    x.fillStyle = '#1f2420'; x.font = '700 58px ' + F; x.fillText('留旧版本', 64, 118);
    x.fillStyle = '#59615b'; x.font = '28px ' + F;
    var lab = wrapText(x, state.label, W - 128); x.fillText(lab[0] + (lab.length > 1 ? '…' : ''), 64, 166);
    var bad = r.verdict.level === 'bad', warn = r.verdict.level === 'warn';
    x.fillStyle = bad ? '#fef2f2' : warn ? '#fffbeb' : '#ecfdf5'; x.fillRect(64, 200, W - 128, 170);
    x.fillStyle = bad ? '#b91c1c' : warn ? '#b45309' : '#047857'; x.font = '700 38px ' + F;
    var tl = wrapText(x, r.verdict.title, W - 176).slice(0, 2); tl.forEach(function (l, i) { x.fillText(l, 88, 258 + i * 48); });
    x.fillStyle = '#59615b'; x.font = '24px ' + F; x.fillText(wrapText(x, r.verdict.sub, W - 176)[0], 88, 348);
    // 规则行
    x.fillStyle = '#1f2420'; x.font = '26px ' + F;
    x.fillText('规则：最近 ' + state.keepLast + ' · 每天 ' + state.keepDaily + ' · 每周 ' + state.keepWeekly + ' · 每月 ' + state.keepMonthly + ' · 每年 ' + state.keepYearly, 64, 424);
    x.fillText('留 ' + r.keptCount + ' / ' + r.snapshotCount + ' 份 · 最老 ' + (r.oldest ? r.oldest.time : '—') + ' · 占用约 ' + r.storageGB + ' GB', 64, 464);
    // 日历
    var cy = 500, cell = 24, gap = 4;
    r.calendar.forEach(function (m, mi) {
      x.fillStyle = '#59615b'; x.font = '18px ' + M; x.fillText(m.label, 64, cy + mi * (cell + gap) + 18);
      m.days.forEach(function (d, di) {
        if (d === -1) return;
        x.fillStyle = d === 2 ? '#166534' : d === 1 ? '#d6d3d1' : '#e9e9e6';
        x.fillRect(170 + di * (cell + gap), cy + mi * (cell + gap), cell, cell);
      });
    });
    // 回查表
    var ty = cy + r.calendar.length * (cell + gap) + 46;
    x.fillStyle = '#1f2420'; x.font = '700 26px ' + F; x.fillText('晚几天发现 → 能退回的版本 · 丢掉的改动', 64, ty);
    var shown = r.rows.slice(0, 8);
    shown.forEach(function (row, i) {
      var y = ty + 44 + i * 44;
      x.font = '24px ' + M; x.fillStyle = '#1f2420'; x.fillText('晚 ' + row.delay + ' 天', 64, y);
      x.fillText(row.snapTime || '没有更早的版本', 240, y);
      x.fillText(row.lossText || '找不回', 560, y);
      x.fillStyle = row.pass ? '#047857' : '#b91c1c'; x.font = '700 24px ' + F; x.fillText(row.pass ? '达标' : '不达标', 900, y);
    });
    if (r.rows.length > shown.length) { x.fillStyle = '#59615b'; x.font = '22px ' + F; x.fillText('另有 ' + (r.rows.length - shown.length) + ' 行见 CSV', 64, ty + 44 + shown.length * 44); }
    x.fillStyle = '#59615b'; x.font = '22px ' + F;
    x.fillText('默认数据为虚构示例 · 只按填写的规则推算 · 不代表任何备份软件的实际行为', 64, H - 56);
    return cv;
  }
  $('btnPng').addEventListener('click', function () {
    if (!lastResult) return;
    var cv = drawCard(lastResult);
    cv.toBlob(function (b) { if (b) download(b, 'keep-old-versions-card.png'); else note('浏览器没能生成图片', true); }, 'image/png');
  });
  window.__drawCard = function () { return lastResult ? drawCard(lastResult).toDataURL('image/png') : null; };

  // ---------- 启动 ----------
  try {
    var saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      var obj = Object.assign(C.defaultState(), JSON.parse(saved));
      if (!C.validate(obj).length) { state = obj; note('已从本机恢复上次保存的内容'); }
    }
  } catch (e) { /* 保存内容损坏：用默认 */ }
  fillForm(); recompute();
})();

'use strict';

const state = {
  categories: [],
  months: [],
  month: null,
  currency: 'EGP',
  page: 1,
  filters: { type: '', category: '', q: '' },
  editingId: null,
};

const $ = sel => document.querySelector(sel);
const api = async (path, opts) => {
  const res = await fetch(path, opts ? {
    method: opts.method || 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
};

const CURRENCY_SYMBOLS = { EGP: 'EGP ', USD: '$', EUR: '€', SAR: 'SAR ' };
const fmt = cents => {
  const sym = CURRENCY_SYMBOLS[state.currency] || state.currency + ' ';
  return sym + (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const signed = (cents, type) => (type === 'expense' ? '−' : '+') + fmt(cents);

function toast(msg, isError) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = isError ? 'error' : '';
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.hidden = true; }, 3200);
}

// ---------- theme ----------
const savedTheme = localStorage.getItem('sw-theme');
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
else if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.dataset.theme = 'dark';
const syncThemeBtn = () => { $('#themeToggle').textContent = document.documentElement.dataset.theme === 'dark' ? '☀️' : '🌙'; };
syncThemeBtn();
$('#themeToggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? '' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('sw-theme', next);
  syncThemeBtn();
  renderDashboard(); // repaint charts with new colors
});

const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---------- bootstrap ----------
async function boot() {
  const data = await api('/api/bootstrap');
  state.categories = data.categories;
  state.months = [...new Set([data.currentMonth, ...data.months])];
  state.month = data.currentMonth;
  state.currency = data.currency;
  $('#currencyPicker').value = data.currency;

  const mp = $('#monthPicker');
  mp.innerHTML = state.months.map(m => `<option value="${m}">${monthLabel(m)}</option>`).join('');
  mp.value = state.month;

  renderCategoryOptions();
  await Promise.all([renderDashboard(), renderTransactions(), renderBudgets()]);
}

const monthLabel = m => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
};
const shortMonth = m => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'short' });
};

function renderCategoryOptions() {
  const opts = kind => state.categories.filter(c => c.kind === kind)
    .map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  $('#txCategory').innerHTML = opts(currentType());
  $('#filterCategory').innerHTML = '<option value="">All categories</option>' +
    state.categories.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
}
const escapeHtml = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const currentType = () => document.querySelector('input[name="type"]:checked').value;

// ---------- dashboard ----------
async function renderDashboard() {
  const [summary, trends] = await Promise.all([
    api(`/api/summary?month=${state.month}`),
    api('/api/trends'),
  ]);

  const incN = summary.byCategory.filter(c => c.kind === 'income').reduce((a, c) => a + c.n, 0);
  const expN = summary.byCategory.filter(c => c.kind === 'expense').reduce((a, c) => a + c.n, 0);
  $('#statIncome').textContent = fmt(summary.income_cents);
  $('#statIncomeCount').textContent = `${incN} entr${incN === 1 ? 'y' : 'ies'}`;
  $('#statExpense').textContent = fmt(summary.expense_cents);
  $('#statExpenseCount').textContent = `${expN} transaction${expN === 1 ? '' : 's'}`;
  const net = summary.net_cents;
  const netEl = $('#statNet');
  netEl.textContent = (net < 0 ? '−' : '') + fmt(net);
  netEl.style.color = net >= 0 ? 'var(--income)' : 'var(--expense)';
  $('#statNetSub').textContent = net >= 0 ? 'saved this month' : 'overspent this month';
  const rate = summary.income_cents > 0 ? Math.round((net / summary.income_cents) * 100) : 0;
  $('#statRate').textContent = rate + '%';
  $('#statRate').style.color = rate >= 20 ? 'var(--income)' : rate >= 0 ? 'var(--text)' : 'var(--expense)';

  drawDonut($('#donutChart'), summary.byCategory.filter(c => c.kind === 'expense'));
  drawBars($('#barsChart'), trends.months);
  drawLine($('#lineChart'), summary.daily, summary.month);
  renderBudgetAlerts(summary.budgets);
  $('#exportBtn').href = `/api/export.xlsx?month=${state.month}`;
}

function drawDonut(canvas, rows) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height, cx = W / 2, cy = H / 2;
  const R = Math.min(W, H) / 2 - 8, r = R * 0.62;
  ctx.clearRect(0, 0, W, H);
  const total = rows.reduce((a, c) => a + c.total, 0);
  const legend = $('#donutLegend');
  if (!total) {
    ctx.fillStyle = cssVar('--muted');
    ctx.font = '14px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('No expenses yet', cx, cy);
    legend.innerHTML = '';
    return;
  }
  let angle = -Math.PI / 2;
  const top = rows.slice(0, 7);
  const restTotal = rows.slice(7).reduce((a, c) => a + c.total, 0);
  const slices = top.map(c => ({ name: c.name, color: c.color, total: c.total }));
  if (restTotal > 0) slices.push({ name: 'Everything else', color: '#94a3b8', total: restTotal });
  for (const s of slices) {
    const sweep = (s.total / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, R, angle, angle + sweep);
    ctx.arc(cx, cy, r, angle + sweep, angle, true);
    ctx.closePath();
    ctx.fillStyle = s.color;
    ctx.fill();
    angle += sweep;
  }
  ctx.fillStyle = cssVar('--text');
  ctx.font = '800 20px sans-serif'; ctx.textAlign = 'center';
  ctx.fillText(fmt(total), cx, cy - 2);
  ctx.font = '12px sans-serif';
  ctx.fillStyle = cssVar('--muted');
  ctx.fillText('spent this month', cx, cy + 18);
  legend.innerHTML = slices.map(s =>
    `<li><span class="name"><i style="background:${s.color}"></i>${escapeHtml(s.name)}</span><span class="val">${Math.round(s.total / total * 100)}%</span></li>`
  ).join('');
}

function drawBars(canvas, months) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const padL = 64, padB = 28, padT = 14, padR = 8;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const max = Math.max(1, ...months.map(m => Math.max(m.inc, m.exp)));
  const niceMax = niceCeil(max);
  // gridlines
  ctx.strokeStyle = cssVar('--border'); ctx.fillStyle = cssVar('--muted');
  ctx.font = '11px sans-serif'; ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const y = padT + plotH - (plotH * i / 4);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillText(compact(niceMax * i / 4), padL - 8, y + 4);
  }
  const groupW = plotW / Math.max(1, months.length);
  const barW = Math.min(26, groupW / 3);
  months.forEach((m, i) => {
    const gx = padL + i * groupW + groupW / 2;
    const hInc = plotH * m.inc / niceMax, hExp = plotH * m.exp / niceMax;
    roundBar(ctx, gx - barW - 3, padT + plotH - hInc, barW, hInc, cssVar('--income'));
    roundBar(ctx, gx + 3, padT + plotH - hExp, barW, hExp, cssVar('--expense'));
    ctx.fillStyle = cssVar('--muted'); ctx.textAlign = 'center';
    ctx.fillText(shortMonth(m.m), gx, H - 8);
  });
}

function drawLine(canvas, daily, month) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const padL = 64, padB = 28, padT = 14, padR = 8;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const days = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const cum = new Array(days + 1).fill(0);
  let run = 0;
  const byDay = {};
  for (const d of daily) if (d.type === 'expense') byDay[Number(d.date.slice(8, 10))] = d.total;
  for (let i = 1; i <= days; i++) { run += byDay[i] || 0; cum[i] = run; }
  const max = niceCeil(Math.max(1, run));
  ctx.strokeStyle = cssVar('--border'); ctx.fillStyle = cssVar('--muted');
  ctx.font = '11px sans-serif'; ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const y = padT + plotH - (plotH * i / 4);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillText(compact(max * i / 4), padL - 8, y + 4);
  }
  ctx.textAlign = 'center';
  for (let d = 1; d <= days; d += Math.ceil(days / 10)) {
    const x = padL + plotW * (d - 1) / Math.max(1, days - 1);
    ctx.fillText(String(d), x, H - 8);
  }
  // area + line
  const px = i => padL + plotW * (i - 1) / Math.max(1, days - 1);
  const py = v => padT + plotH - plotH * v / max;
  const accent = cssVar('--accent-strong');
  ctx.beginPath();
  ctx.moveTo(px(1), py(cum[1]));
  for (let i = 2; i <= days; i++) ctx.lineTo(px(i), py(cum[i]));
  ctx.strokeStyle = accent; ctx.lineWidth = 2.5; ctx.stroke();
  ctx.lineTo(px(days), padT + plotH); ctx.lineTo(px(1), padT + plotH); ctx.closePath();
  const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
  grad.addColorStop(0, accent + '44'); grad.addColorStop(1, accent + '05');
  ctx.fillStyle = grad; ctx.fill();
  ctx.lineWidth = 1;
}

function roundBar(ctx, x, y, w, h, color) {
  if (h <= 0) return;
  const r = Math.min(5, w / 2, h);
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
  ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
  ctx.fillStyle = color; ctx.fill();
}

const niceCeil = v => {
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
};
const compact = cents => {
  const v = cents / 100;
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'k';
  return v.toFixed(0);
};

function renderBudgetAlerts(budgets) {
  const card = $('#budgetAlertsCard');
  const list = $('#budgetAlerts');
  if (!budgets.length) { card.hidden = true; return; }
  card.hidden = false;
  list.innerHTML = budgets.map(b => {
    const pct = b.budget > 0 ? Math.round(b.spent / b.budget * 100) : 0;
    const over = b.spent > b.budget;
    return `<div class="budget-alert ${over ? 'over' : ''}">
      <span><i class="sw" style="background:${b.color}"></i> ${escapeHtml(b.name)} — ${fmt(b.spent)} of ${fmt(b.budget)}</span>
      <span class="pct" style="color:${over ? 'var(--expense)' : pct > 80 ? '#d97706' : 'var(--income)'}">${pct}%${over ? ' over!' : ''}</span>
    </div>`;
  }).join('');
}

// ---------- transactions ----------
async function renderTransactions() {
  const f = state.filters;
  const params = new URLSearchParams({ month: state.month, page: state.page });
  if (f.type) params.set('type', f.type);
  if (f.category) params.set('category', f.category);
  if (f.q) params.set('q', f.q);
  const data = await api('/api/transactions?' + params);
  const body = $('#txBody');
  if (!data.rows.length) {
    body.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center;padding:28px">No transactions match.</td></tr>';
  } else {
    body.innerHTML = data.rows.map(t => `<tr>
      <td class="muted">${t.date}</td>
      <td><span class="cat-chip"><i style="background:${t.category_color}"></i>${escapeHtml(t.category_name)}</span></td>
      <td>${escapeHtml(t.note)}</td>
      <td class="muted">${methodLabel(t.method)}</td>
      <td class="num ${t.type}">${signed(t.amount_cents, t.type)}</td>
      <td><div class="row-actions">
        <button class="icon-btn" title="Edit" onclick="editTx(${t.id})">✏️</button>
        <button class="icon-btn" title="Delete" onclick="deleteTx(${t.id})">🗑️</button>
      </div></td>
    </tr>`).join('');
  }
  const pages = Math.max(1, Math.ceil(data.total / data.per));
  $('#pageInfo').textContent = `Page ${data.page} of ${pages} · ${data.total} total`;
  $('#prevPage').disabled = data.page <= 1;
  $('#nextPage').disabled = data.page >= pages;
  state._txCache = data.rows;
}

const methodLabel = m => ({ cash: 'Cash', card: 'Card', wallet: 'Wallet', bank: 'Bank' }[m] || m);

window.editTx = id => {
  const t = state._txCache.find(r => r.id === id);
  if (!t) return;
  state.editingId = id;
  $('#txDialogTitle').textContent = 'Edit transaction';
  document.querySelector(`input[name="type"][value="${t.type}"]`).checked = true;
  renderTxCategories(t.type);
  $('#txCategory').value = t.category_id;
  $('#txAmount').value = (t.amount_cents / 100).toFixed(2);
  $('#txDate').value = t.date;
  $('#txMethod').value = t.method;
  $('#txNote').value = t.note;
  $('#txDialog').showModal();
};

window.deleteTx = async id => {
  if (!confirm('Delete this transaction?')) return;
  await api(`/api/transactions/${id}`, { method: 'DELETE' });
  toast('Deleted');
  refreshAll();
};

function renderTxCategories(kind) {
  $('#txCategory').innerHTML = state.categories.filter(c => c.kind === kind)
    .map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
}

// ---------- budgets ----------
async function renderBudgets() {
  const summary = await api(`/api/summary?month=${state.month}`);
  $('#budgetMonthLabel').textContent = '· ' + monthLabel(state.month);
  const byId = Object.fromEntries(summary.budgets.map(b => [b.category_id, b]));
  const expenseCats = state.categories.filter(c => c.kind === 'expense');
  $('#budgetList').innerHTML = expenseCats.map(c => {
    const b = byId[c.id];
    const budget = b ? b.budget : 0;
    const spent = b ? b.spent : 0;
    const pct = budget > 0 ? Math.min(100, Math.round(spent / budget * 100)) : 0;
    const over = budget > 0 && spent > budget;
    return `<div class="budget-row">
      <span class="budget-name"><i class="sw" style="background:${c.color}"></i>${escapeHtml(c.name)}</span>
      <div>
        <div class="budget-bar"><div class="budget-fill ${over ? 'over' : ''}" style="width:${over ? 100 : pct}%;background:${c.color}"></div></div>
        <div class="budget-meta">${budget ? `${fmt(spent)} of ${fmt(budget)} (${Math.round(spent / budget * 100)}%)` : 'No budget set'}</div>
      </div>
      <input class="budget-input" type="number" min="0" step="50" placeholder="0.00"
        value="${budget ? (budget / 100).toFixed(0) : ''}" data-cat="${c.id}" title="Monthly budget">
    </div>`;
  }).join('');

  document.querySelectorAll('.budget-input').forEach(inp => {
    inp.addEventListener('change', async () => {
      await api('/api/budgets', { method: 'PUT', body: { month: state.month, category_id: Number(inp.dataset.cat), amount: Number(inp.value || 0) } });
      toast('Budget saved');
      renderDashboard();
    });
  });

  $('#categoryList').innerHTML = state.categories.map(c =>
    `<span class="cat-pill"><i class="sw" style="background:${c.color}"></i>${escapeHtml(c.name)}
     <span class="muted">${c.kind}</span>
     <button title="Delete" onclick="deleteCategory(${c.id})">✕</button></span>`).join('');
}

window.deleteCategory = async id => {
  try {
    await api(`/api/categories/${id}`, { method: 'DELETE' });
    toast('Category removed');
    await boot();
  } catch (e) { toast(e.message, true); }
};

// ---------- events ----------
$('#monthPicker').addEventListener('change', e => { state.month = e.target.value; state.page = 1; refreshAll(); });
$('#currencyPicker').addEventListener('change', async e => {
  state.currency = e.target.value;
  await api('/api/settings', { method: 'PUT', body: { currency: state.currency } });
  refreshAll();
});
document.querySelectorAll('.tab').forEach(tab => tab.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t === tab));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + tab.dataset.view));
}));

['filterType', 'filterCategory'].forEach(id => $('#' + id).addEventListener('change', e => {
  state.filters[id === 'filterType' ? 'type' : 'category'] = e.target.value;
  state.page = 1; renderTransactions();
}));
let qTimer;
$('#filterQ').addEventListener('input', e => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { state.filters.q = e.target.value.trim(); state.page = 1; renderTransactions(); }, 300);
});
$('#prevPage').addEventListener('click', () => { state.page--; renderTransactions(); });
$('#nextPage').addEventListener('click', () => { state.page++; renderTransactions(); });

$('#addTxBtn').addEventListener('click', () => {
  state.editingId = null;
  $('#txDialogTitle').textContent = 'Add transaction';
  $('#txForm').reset();
  document.querySelector('input[name="type"][value="expense"]').checked = true;
  renderTxCategories('expense');
  $('#txDate').value = new Date().toISOString().slice(0, 10);
  $('#txDialog').showModal();
});
$('#txCancel').addEventListener('click', () => $('#txDialog').close());
document.querySelectorAll('input[name="type"]').forEach(r =>
  r.addEventListener('change', () => renderTxCategories(currentType())));

$('#txForm').addEventListener('submit', async e => {
  e.preventDefault();
  const body = {
    type: currentType(),
    amount: Number($('#txAmount').value),
    category_id: Number($('#txCategory').value),
    date: $('#txDate').value,
    method: $('#txMethod').value,
    note: $('#txNote').value,
  };
  try {
    if (state.editingId) await api(`/api/transactions/${state.editingId}`, { method: 'PUT', body });
    else await api('/api/transactions', { method: 'POST', body });
    $('#txDialog').close();
    toast(state.editingId ? 'Updated' : 'Saved');
    const txMonth = body.date.slice(0, 7);
    if (!state.months.includes(txMonth)) await boot();
    refreshAll();
  } catch (err) { toast(err.message, true); }
});

$('#addCategoryForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    await api('/api/categories', { method: 'POST', body: {
      name: $('#newCatName').value, kind: $('#newCatKind').value, color: $('#newCatColor').value,
    }});
    $('#newCatName').value = '';
    toast('Category added');
    await boot();
  } catch (err) { toast(err.message, true); }
});

$('#resetDemo').addEventListener('click', async () => {
  if (!confirm('Reset all data back to the demo dataset?')) return;
  await api('/api/demo/reset', { method: 'POST' });
  toast('Demo data restored');
  await boot();
});

async function refreshAll() {
  await Promise.all([renderDashboard(), renderTransactions(), renderBudgets()]);
}

boot().catch(e => {
  document.body.insertAdjacentHTML('beforeend', `<div id="toast" class="error">Failed to load: ${escapeHtml(e.message)}</div>`);
});

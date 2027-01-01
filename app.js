/*!
 * 심동섭 가계부 — 앱 로직 (바닐라 JS · 외부 CDN 없음)
 * ------------------------------------------------------------
 * 구성
 *   1) 유틸 · 날짜/금액 포맷
 *   2) 상태(localStorage) · 거래 정규화
 *   3) 계산(월 합계 · 카테고리 집계)
 *   4) Google Apps Script 동기화(아웃박스 큐 + 양방향 동기화)
 *   5) 화면 렌더링(홈 / 달력 / 통계 / 설정 / 시트·모달)
 *   6) 동작(추가 · 수정 · 삭제 · 붙여넣기 · CSV · 초기화)
 *   7) 초기화 · 이벤트 연결
 */
(function () {
  'use strict';

  const G = (typeof globalThis !== 'undefined') ? globalThis : this;
  const P = G.TossParser;
  if (!P) throw new Error('parser.js를 먼저 불러와 주세요.');
  const HAS_DOM = (typeof document !== 'undefined' && document !== null && typeof window !== 'undefined');

  const APP_NAME = '심동섭 가계부';
  const APP_VERSION = '1.0.1';
  const STORAGE_KEY = 'sim-ledger-v1';
  const DEDUPE_WINDOW_MS = 2 * 60 * 1000;

  const TYPES = P.TYPE_META;
  const CATS = P.CATEGORIES;
  const CAT_MAP = P.CATEGORY_META;
  const TYPE_ORDER = ['expense', 'income', 'refund', 'transfer_out', 'transfer_in'];
  const IGNORE_REASON_LABEL = {
    promo: '광고·혜택·안내 문구',
    no_amount: '금액 없음',
    unrelated: '거래 내역 아님',
    empty: '빈 문구'
  };
  const GUIDE_JSON_SAMPLE = '{\n  "token": "setupSheet 실행 로그의 보안 토큰",\n  "text": "알림 내용 변수",\n  "date": "현재 날짜 변수"\n}';

  /* ================================================================
   * 1. 유틸
   * ================================================================ */
  function pad2(n) { n = Number(n); return (n < 10 ? '0' : '') + n; }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
    });
  }

  function fmtNum(n) {
    const v = Math.round(Number(n) || 0);
    const neg = v < 0;
    const s = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + s;
  }

  function fmtWon(n) { return fmtNum(n) + '원'; }

  function trimZero(s) { return String(s).replace(/\.0$/, ''); }

  // 달력 셀용 짧은 금액 표기: 12,500 → 1.3만, 8,900 → 8,900
  function shortWon(n) {
    const v = Math.round(Number(n) || 0);
    const abs = Math.abs(v);
    if (abs >= 100000000) return trimZero((v / 100000000).toFixed(1)) + '억';
    if (abs >= 10000) return trimZero((v / 10000).toFixed(abs >= 100000 ? 0 : 1)) + '만';
    return fmtNum(v);
  }

  // 도넛 가운데용 금액 표기: 125000 → 12.5만원
  function compactWon(n) {
    const v = Math.round(Number(n) || 0);
    const abs = Math.abs(v);
    if (abs >= 100000000) return trimZero((v / 100000000).toFixed(1)) + '억원';
    if (abs >= 10000) return trimZero((v / 10000).toFixed(abs >= 1000000 ? 0 : 1)) + '만원';
    return fmtNum(v) + '원';
  }

  function signedWon(item) {
    const meta = TYPES[item.type] || TYPES.expense;
    return (meta.sign > 0 ? '+' : '-') + fmtNum(Math.abs(Number(item.amount) || 0)) + '원';
  }

  function ymd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function hm(d) { return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function todayStr() { return ymd(new Date()); }
  function currentYm() { return todayStr().slice(0, 7); }
  function monthOf(dateStr) { return String(dateStr || '').slice(0, 7); }

  function shiftYm(ym, delta) {
    const parts = String(ym).split('-');
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1 + delta, 1);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  }

  function ymLabel(ym) {
    const parts = String(ym).split('-');
    return parts[0] + '년 ' + Number(parts[1]) + '월';
  }

  function dateLabel(dateStr) {
    const parts = String(dateStr).split('-');
    if (parts.length < 3) return String(dateStr);
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    const week = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
    return Number(parts[1]) + '월 ' + Number(parts[2]) + '일 (' + week + ')';
  }

  function uid() {
    return 'tx_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function amountClass(type) {
    if (type === 'income') return 'plus';
    if (type === 'refund') return 'refund';
    if (type === 'transfer_in' || type === 'transfer_out') return 'transfer';
    return 'minus';
  }

  /* ================================================================
   * 2. 상태 · 저장
   * ================================================================ */
  function defaultState() {
    return {
      version: 1,
      transactions: [],
      settings: { webhookUrl: '', token: '', budget: 0 },
      outbox: [],
      lastSyncAt: 0
    };
  }

  function normalizeTx(t) {
    if (!t || typeof t !== 'object') return null;
    const type = TYPES[t.type] ? t.type : 'expense';
    const amount = Math.abs(Math.round(Number(String(t.amount == null ? '' : t.amount).replace(/[^\d.\-]/g, '')) || 0));
    if (!amount) return null;
    const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(t.date || '')) ? String(t.date) : todayStr();
    const timeMatch = String(t.time || '').match(/^(\d{1,2}):(\d{2})/);
    const timeStr = timeMatch ? pad2(timeMatch[1]) + ':' + timeMatch[2] : '00:00';
    let createdAt = 0;
    if (typeof t.createdAt === 'number' && !isNaN(t.createdAt)) createdAt = t.createdAt;
    else if (typeof t.createdAt === 'string' && /^\d+$/.test(t.createdAt)) createdAt = Number(t.createdAt);
    else createdAt = Date.parse(t.createdAt || '') || Date.now();
    return {
      id: String(t.id || uid()),
      date: dateStr,
      time: timeStr,
      type: type,
      amount: amount,
      merchant: String(t.merchant || '').slice(0, 60),
      category: CAT_MAP[t.category] ? t.category : '기타',
      memo: String(t.memo || '').slice(0, 200),
      raw: String(t.raw || '').slice(0, 500),
      createdAt: createdAt,
      excludeBudget: t.excludeBudget === true || String(t.excludeBudget).toUpperCase() === 'TRUE',
      synced: t.synced === true,
      source: String(t.source || 'local')
    };
  }

  function normalizeState(obj) {
    const fresh = defaultState();
    if (!obj || typeof obj !== 'object') return fresh;
    if (Array.isArray(obj.transactions)) {
      fresh.transactions = obj.transactions.map(normalizeTx).filter(Boolean);
    }
    if (obj.settings && typeof obj.settings === 'object') {
      fresh.settings.webhookUrl = String(obj.settings.webhookUrl || '');
      fresh.settings.token = String(obj.settings.token || '');
      fresh.settings.budget = Math.max(0, Math.round(Number(obj.settings.budget) || 0));
    }
    if (Array.isArray(obj.outbox)) {
      fresh.outbox = obj.outbox.filter(function (o) {
        return o && o.id && (o.op === 'add' || o.op === 'update' || o.op === 'delete');
      });
    }
    fresh.lastSyncAt = Number(obj.lastSyncAt) || 0;
    return fresh;
  }

  function loadState() {
    let raw = null;
    try {
      if (typeof localStorage !== 'undefined') raw = localStorage.getItem(STORAGE_KEY);
    } catch (ignore) {}
    let obj = null;
    if (raw) { try { obj = JSON.parse(raw); } catch (ignore) {} }
    state = normalizeState(obj);
  }

  function saveState() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          version: 1,
          transactions: state.transactions,
          settings: state.settings,
          outbox: state.outbox,
          lastSyncAt: state.lastSyncAt
        }));
      }
    } catch (ignore) {}
  }

  function byId(id) {
    for (let i = 0; i < state.transactions.length; i++) {
      if (state.transactions[i].id === id) return state.transactions[i];
    }
    return null;
  }

  function sortTxDesc(list) {
    return list.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      if (a.time !== b.time) return a.time < b.time ? 1 : -1;
      return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    });
  }

  // 시트/서버로 보낼 때 쓰는 순수 데이터 (synced·source 같은 로컬 전용 필드는 뺀다)
  function serializeTx(t) {
    return {
      id: t.id,
      date: t.date,
      time: t.time,
      type: t.type,
      amount: t.amount,
      merchant: t.merchant || '',
      category: t.category || '기타',
      memo: t.memo || '',
      raw: t.raw || '',
      createdAt: Number(t.createdAt) || Date.now(),
      excludeBudget: !!t.excludeBudget
    };
  }

  /* ================================================================
   * 3. 계산
   * ================================================================ */
  function monthTx(ym) {
    return state.transactions.filter(function (t) { return monthOf(t.date) === ym; });
  }

  // 월 합계
  //  spend       = 지출 − 결제 취소  (모든 지출)
  //  budgetSpend = 예산 제외 항목을 뺀 지출 − 취소  (예산 진행률용)
  //  income      = 수입
  //  net         = spend − income  (순지출)
  function computeTotals(list) {
    const r = { spend: 0, budgetSpend: 0, income: 0, refund: 0, transferOut: 0, transferIn: 0, count: 0 };
    (list || []).forEach(function (t) {
      const a = Number(t.amount) || 0;
      r.count += 1;
      if (t.type === 'expense') {
        r.spend += a;
        if (!t.excludeBudget) r.budgetSpend += a;
      } else if (t.type === 'refund') {
        r.spend -= a;
        if (!t.excludeBudget) r.budgetSpend -= a;
        r.refund += a;
      } else if (t.type === 'income') {
        r.income += a;
      } else if (t.type === 'transfer_out') {
        r.transferOut += a;
      } else if (t.type === 'transfer_in') {
        r.transferIn += a;
      }
    });
    r.net = r.spend - r.income;
    return r;
  }

  // 카테고리별 지출 집계 (도넛/막대 차트용)
  //  excludeTransfer: 이체(보냄/받음) 제외 여부 (기본 true)
  //  excludeBudget:   '예산에서 제외' 표시된 내역 제외 여부 (기본 true)
  function categoryBreakdown(list, opts) {
    opts = opts || {};
    const excludeTransfer = opts.excludeTransfer !== false;
    const excludeBudget = opts.excludeBudget !== false;
    const map = {};
    (list || []).forEach(function (t) {
      const isTransfer = (t.type === 'transfer_out' || t.type === 'transfer_in');
      if (excludeTransfer && isTransfer) return;
      if (excludeBudget && t.excludeBudget) return;
      let signed = 0;
      if (t.type === 'expense') signed = t.amount;
      else if (t.type === 'refund') signed = -t.amount;
      else if (t.type === 'transfer_out') signed = t.amount;
      else if (t.type === 'transfer_in') signed = -t.amount;
      else return; // 수입은 지출 차트에서 제외
      const cat = CAT_MAP[t.category] ? t.category : '기타';
      if (!map[cat]) map[cat] = { category: cat, amount: 0, count: 0 };
      map[cat].amount += signed;
      map[cat].count += 1;
    });
    const items = Object.keys(map).map(function (k) { return map[k]; })
      .filter(function (x) { return x.amount > 0; });
    items.sort(function (a, b) { return b.amount - a.amount; });
    const total = items.reduce(function (s, x) { return s + x.amount; }, 0);
    items.forEach(function (x) { x.pct = total > 0 ? (x.amount / total) * 100 : 0; });
    return { items: items, total: total };
  }

  function buildCsv(list) {
    const header = ['날짜', '시간', '유형', '금액', '가맹점', '카테고리', '메모', '예산제외', '원문', '생성시각'];
    const q = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
    const rows = sortTxDesc(list || state.transactions).map(function (t) {
      return [
        t.date, t.time, (TYPES[t.type] || TYPES.expense).label, t.type === 'expense' || t.type === 'refund' ? t.amount : t.amount,
        t.merchant, t.category, t.memo, t.excludeBudget ? 'Y' : '', t.raw,
        new Date(Number(t.createdAt) || Date.now()).toISOString()
      ].map(q).join(',');
    });
    return '\uFEFF' + [header.map(q).join(',')].concat(rows).join('\r\n');
  }

  /* ================================================================
   * 4. 동기화 (Google Apps Script 웹 앱)
   * ================================================================ */
  function hasWebhook() {
    return !!(state && state.settings && String(state.settings.webhookUrl || '').trim());
  }

  function userMessage(err) {
    if (!err) return '알 수 없는 오류가 났어요.';
    return String(err.message || err);
  }

  function serverError(data) {
    const code = data && data.error;
    let msg = (data && (data.message || data.error)) || '서버가 오류를 돌려줬어요.';
    if (code === 'unauthorized') msg = '보안 토큰이 올바르지 않아요. 설정의 토큰과 Apps Script의 토큰을 확인해 주세요.';
    const e = new Error(msg);
    e.code = code || 'server_error';
    return e;
  }

  async function apiFetch(url, options) {
    const res = await fetch(url, Object.assign({ redirect: 'follow', cache: 'no-store' }, options || {}));
    if (!res.ok) throw new Error('서버 응답 오류 (' + res.status + ')');
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (ignore) {
      throw new Error('서버가 JSON으로 답하지 않았어요. 웹 앱 배포 주소와 액세스 권한(모든 사용자)을 확인해 주세요.');
    }
    return data;
  }

  async function apiGet(params) {
    const url = String(state.settings.webhookUrl || '').trim();
    const token = String(state.settings.token || '').trim();
    const queryParams = Object.assign({}, params || {});
    if (!Object.prototype.hasOwnProperty.call(queryParams, 'token')) queryParams.token = token;
    const query = Object.keys(queryParams).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(queryParams[k] == null ? '' : queryParams[k]);
    }).join('&');
    const data = await apiFetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + query, { method: 'GET' });
    if (!data || data.ok !== true) throw serverError(data);
    return data;
  }

  async function apiPost(payload) {
    const url = String(state.settings.webhookUrl || '').trim();
    const body = Object.assign({ token: String(state.settings.token || '').trim() }, payload || {});
    // Content-Type 헤더를 붙이지 않아 '단순 요청'으로 나가고, Apps Script에서 CORS 사전 요청 없이 받는다.
    const data = await apiFetch(url, { method: 'POST', body: JSON.stringify(body) });
    if (!data || data.ok !== true) throw serverError(data);
    return data;
  }

  function markSynced(id) {
    const tx = byId(id);
    if (tx) { tx.synced = true; saveState(); }
  }

  async function flushOutboxCore() {
    while (state.outbox.length) {
      const o = state.outbox[0];
      if (o.op === 'delete') {
        await apiPost({ action: 'delete', id: o.id });
      } else if (o.op === 'update') {
        const r = await apiPost({ action: 'update', item: o.item });
        if (r && (r.notFound || r.updated === false)) {
          await apiPost({ action: 'add', item: o.item });
        }
        markSynced(o.id);
      } else {
        await apiPost({ action: 'add', item: o.item });
        markSynced(o.id);
      }
      state.outbox.shift();
      saveState();
    }
  }

  function mergeServer(serverList) {
    const map = {};
    state.transactions.forEach(function (t) { map[t.id] = t; });
    serverList.forEach(function (st) {
      const merged = normalizeTx(st);
      if (!merged) return;
      merged.synced = true;
      const local = map[merged.id];
      if (local) {
        merged.source = local.source || merged.source;
        const idx = state.transactions.indexOf(local);
        if (idx >= 0) state.transactions[idx] = merged;
      } else {
        merged.source = 'webhook';
        state.transactions.push(merged);
      }
      map[merged.id] = merged;
    });
  }

  let syncChain = Promise.resolve();
  function runExclusive(task) {
    const next = syncChain.then(function () { return task(); }, function () { return task(); });
    syncChain = next.catch(function () {});
    return next;
  }

  // 아웃박스(로컬에서 바뀐 add/update/delete)만 서버로 밀어 올린다.
  function scheduleFlush() {
    if (!hasWebhook() || !HAS_DOM && typeof fetch === 'undefined') {
      if (HAS_DOM) updateSyncBadge();
      return Promise.resolve({ ok: true });
    }
    return runExclusive(async function () {
      if (!hasWebhook() || !state.outbox.length) {
        if (HAS_DOM) updateSyncBadge();
        return { ok: true, flushed: 0 };
      }
      ui.syncBusy = true;
      if (HAS_DOM) updateSyncBadge();
      let result = { ok: true, flushed: 0 };
      try {
        await flushOutboxCore();
        state.lastSyncAt = Date.now();
        ui.syncError = '';
        saveState();
        result = { ok: true };
      } catch (err) {
        ui.syncError = userMessage(err);
        result = { ok: false, error: ui.syncError };
      } finally {
        ui.syncBusy = false;
        if (HAS_DOM) updateSyncBadge();
      }
      return result;
    });
  }

  // 양방향 동기화: ① 아웃박스 밀기 → ② 시트에서 전체 내역 받기 → ③ 아직 시트에 없는 로컬 내역 올리기
  function syncNow(opts) {
    opts = opts || {};
    if (!hasWebhook()) return Promise.resolve({ ok: false, reason: 'no_url', error: '웹 앱 URL을 먼저 입력해 주세요.' });
    return runExclusive(async function () {
      ui.syncBusy = true;
      ui.syncError = '';
      if (HAS_DOM) updateSyncBadge();
      let result = { ok: false };
      try {
        await flushOutboxCore();
        const data = await apiGet({ action: 'list' });
        const rawList = Array.isArray(data.transactions) ? data.transactions : [];
        const serverList = rawList.map(normalizeTx).filter(Boolean);
        mergeServer(serverList);
        const serverIds = {};
        serverList.forEach(function (t) { serverIds[t.id] = true; });
        const localOnly = state.transactions.filter(function (t) { return !t.synced && !serverIds[t.id]; });
        let pushed = 0;
        for (let i = 0; i < localOnly.length; i++) {
          const t = localOnly[i];
          await apiPost({ action: 'add', item: serializeTx(t) });
          t.synced = true;
          saveState();
          pushed += 1;
        }
        state.lastSyncAt = Date.now();
        ui.syncError = '';
        saveState();
        result = { ok: true, pulled: serverList.length, pushed: pushed };
      } catch (err) {
        ui.syncError = userMessage(err);
        result = { ok: false, error: ui.syncError };
      } finally {
        ui.syncBusy = false;
        if (HAS_DOM) {
          updateSyncBadge();
          if (opts.refresh !== false) refreshAfterSync();
        }
      }
      return result;
    });
  }

  function refreshAfterSync() {
    if (!HAS_DOM) return;
    updateSyncBadge();
    if (ui.tab === 'settings' || ui.sheet) return;
    const qi = document.getElementById('quickInput');
    if (qi && (qi.value || document.activeElement === qi)) return; // 입력 중이면 화면을 유지
    renderCurrentView();
  }

  /* ================================================================
   * 5. UI 상태
   * ================================================================ */
  let state = null;
  const ui = {
    tab: 'home',
    ym: currentYm(),
    selectedDate: todayStr(),
    homeExpanded: false,
    statsExcludeTransfer: true,
    statsExcludeBudget: true,
    pasteText: '',
    parserTestText: '',
    modal: null,      // { mode:'new'|'edit', txId, draft:{...}, confirmDelete, error }
    sheet: null,      // 'paste' | 'edit' | null
    resetConfirm: false,
    conn: { kind: '', message: '' },
    syncBusy: false,
    syncError: ''
  };

  /* ================================================================
   * 6. 화면 — 공통 조각
   * ================================================================ */
  function monthNavHtml() {
    return '<div class="month-nav">' +
      '<button type="button" class="icon-btn" data-action="month-prev" aria-label="이전 달">‹</button>' +
      '<div class="month-title">' + esc(ymLabel(ui.ym)) +
        (ui.ym !== currentYm() ? '<button type="button" class="month-today" data-action="month-today">이번 달</button>' : '') +
      '</div>' +
      '<button type="button" class="icon-btn" data-action="month-next" aria-label="다음 달">›</button>' +
      '</div>';
  }

  function txItemHtml(t) {
    const cat = CAT_MAP[t.category] || CAT_MAP['기타'];
    const meta = TYPES[t.type] || TYPES.expense;
    const subParts = [t.category];
    if (t.type === 'refund') subParts.push('결제 취소');
    if (t.memo) subParts.push(t.memo);
    if (t.excludeBudget) subParts.push('예산 제외');
    subParts.push(t.time || '');
    return '<li><button type="button" class="tx-item" data-action="open-edit" data-id="' + esc(t.id) + '">' +
      '<span class="tx-emoji" style="background:' + cat.color + '1f">' + cat.emoji + '</span>' +
      '<span class="tx-main"><span class="tx-merchant">' + esc(t.merchant || meta.label) + '</span>' +
      '<span class="tx-sub">' + esc(subParts.join(' · ')) + '</span></span>' +
      '<span class="tx-amount ' + amountClass(t.type) + '">' + signedWon(t) + '</span>' +
      '</button></li>';
  }

  /* ================================================================
   * 7. 화면 — 홈
   * ================================================================ */
  function homeHtml() {
    const ym = ui.ym;
    const list = monthTx(ym);
    const tot = computeTotals(list);
    const budget = state.settings.budget;

    let budgetHtml;
    if (budget > 0) {
      const spent = Math.max(0, tot.budgetSpend);
      const pct = budget > 0 ? (spent / budget) * 100 : 0;
      const over = spent > budget;
      const cls = pct >= 100 ? 'over' : (pct >= 70 ? 'warn' : 'ok');
      const width = Math.min(100, Math.max(0, pct));
      budgetHtml = '<section class="card budget-card">' +
        '<div class="budget-head"><span class="budget-title">이번 달 예산</span><button type="button" class="link-btn" data-action="goto-budget">변경</button></div>' +
        '<div class="budget-amounts"><strong>' + fmtWon(spent) + '</strong><span> / ' + fmtWon(budget) + '</span></div>' +
        '<div class="progress ' + cls + '"><div class="progress-bar" style="width:' + width.toFixed(1) + '%"></div></div>' +
        '<div class="budget-foot"><span>' + (pct > 999 ? '999%+' : pct.toFixed(0) + '%') + ' 사용</span>' +
        '<span class="' + (over ? 'neg' : '') + '">' + (over ? fmtWon(spent - budget) + ' 초과' : fmtWon(budget - spent) + ' 남음') + '</span></div>' +
        '<div class="budget-note">‘예산에서 제외’한 내역은 빼고 계산했어요</div>' +
        '</section>';
    } else {
      budgetHtml = '<button type="button" class="card budget-empty" data-action="goto-budget">' +
        '<span>이번 달 예산을 정하면 사용률을 보여드려요</span><span class="link-text">예산 설정 →</span></button>';
    }

    let transferNote = '';
    if (tot.transferOut || tot.transferIn) {
      transferNote = '<div class="transfer-note">이체 제외 · 보냄 ' + fmtWon(tot.transferOut) + ' · 받음 ' + fmtWon(tot.transferIn) + '</div>';
    }

    const allSorted = sortTxDesc(list);
    const recent = ui.homeExpanded ? allSorted : allSorted.slice(0, 7);
    const moreHtml = allSorted.length > 7
      ? (ui.homeExpanded
        ? '<button type="button" class="btn text-btn" data-action="home-less">접기</button>'
        : '<button type="button" class="btn text-btn" data-action="home-more">' + (allSorted.length - 7) + '건 더 보기</button>')
      : '';

    const recentHtml = recent.length
      ? '<ul class="tx-list card-list">' + recent.map(txItemHtml).join('') + '</ul>'
      : '<div class="card empty"><span class="empty-emoji">🧾</span><p>아직 이번 달 기록이 없어요.<br>아래에 <b>커피 4500</b>처럼 한 줄로 적거나<br><b>토스 알림 붙여넣기</b>를 눌러 보세요.</p></div>';

    return '<div class="view-pad">' +
      monthNavHtml() +
      '<section class="card summary-card">' +
        '<div class="summary-label">이번 달 지출</div>' +
        '<div class="summary-spend">' + fmtWon(tot.spend) + '</div>' +
        '<div class="summary-grid">' +
          '<div><span>수입</span><b class="plus">' + fmtWon(tot.income) + '</b></div>' +
          '<div><span>순지출</span><b>' + fmtWon(tot.net) + '</b></div>' +
        '</div>' +
        transferNote +
      '</section>' +
      budgetHtml +
      '<section class="card quick-card">' +
        '<form id="quickForm" autocomplete="off">' +
          '<input id="quickInput" class="quick-input" type="text" inputmode="text" enterkeyhint="done" placeholder="커피 4500 · 월급 +250000" aria-label="한 줄 빠른 입력">' +
          '<button type="submit" class="btn primary quick-btn">기록</button>' +
        '</form>' +
        '<div class="quick-hint">한 줄로 쓰면 금액·카테고리를 자동으로 나눠요 · 예: 점심 12,000</div>' +
        '<div id="quickError" class="inline-error" hidden></div>' +
        '<div class="quick-actions">' +
          '<button type="button" class="btn ghost" data-action="open-paste">📋 토스 알림 붙여넣기</button>' +
          '<button type="button" class="btn ghost" data-action="open-new">＋ 직접 입력</button>' +
        '</div>' +
      '</section>' +
      '<section class="recent">' +
        '<div class="section-head"><h2>최근 내역</h2><span class="section-count">' + tot.count + '건</span></div>' +
        recentHtml +
        moreHtml +
      '</section>' +
      '</div>';
  }

  /* ================================================================
   * 8. 화면 — 달력
   * ================================================================ */
  function calendarHtml() {
    const ym = ui.ym;
    const parts = ym.split('-');
    const y = Number(parts[0]);
    const m = Number(parts[1]);
    const firstDow = new Date(y, m - 1, 1).getDay();
    const daysInMonth = new Date(y, m, 0).getDate();
    const list = monthTx(ym);
    const dayMap = {};
    list.forEach(function (t) {
      const d = Number(t.date.slice(8, 10));
      if (!dayMap[d]) dayMap[d] = { expense: 0, income: 0, count: 0 };
      if (t.type === 'expense') { dayMap[d].expense += t.amount; dayMap[d].count += 1; }
      else if (t.type === 'refund') { dayMap[d].expense -= t.amount; dayMap[d].count += 1; }
      else if (t.type === 'income') { dayMap[d].income += t.amount; dayMap[d].count += 1; }
      else if (t.type === 'transfer_out' || t.type === 'transfer_in') { dayMap[d].count += 1; }
    });

    const today = todayStr();
    let cells = '';
    for (let i = 0; i < firstDow; i++) cells += '<div class="cal-day empty" aria-hidden="true"></div>';
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = ym + '-' + pad2(d);
      const info = dayMap[d];
      const dow = new Date(y, m - 1, d).getDay();
      const cls = ['cal-day',
        dow === 0 ? 'sun' : '',
        dow === 6 ? 'sat' : '',
        dateStr === today ? 'today' : '',
        dateStr === ui.selectedDate ? 'selected' : ''
      ].filter(Boolean).join(' ');
      let amt = '';
      if (info) {
        if (info.expense) amt += '<span class="cal-exp">' + esc(shortWon(info.expense)) + '</span>';
        if (info.income) amt += '<span class="cal-inc">+' + esc(shortWon(info.income)) + '</span>';
        if (info.expense && info.income) amt = '<span class="cal-both">' + esc(shortWon(info.expense)) + ' / +' + esc(shortWon(info.income)) + '</span>';
      }
      cells += '<button type="button" class="' + cls + '" data-action="select-day" data-date="' + dateStr + '" aria-label="' + esc(dateLabel(dateStr)) + '">' +
        '<span class="cal-num">' + d + '</span>' +
        '<span class="cal-amounts">' + amt + '</span>' +
        (info && info.count ? '<span class="cal-dot"></span>' : '') +
        '</button>';
    }

    const dowHeader = ['일', '월', '화', '수', '목', '금', '토'].map(function (w, i) {
      return '<div class="cal-dow' + (i === 0 ? ' sun' : (i === 6 ? ' sat' : '')) + '">' + w + '</div>';
    }).join('');

    const dayList = sortTxDesc(state.transactions.filter(function (t) { return t.date === ui.selectedDate; }));
    const dayTot = computeTotals(dayList);
    const dayTotals = [];
    if (dayTot.spend) dayTotals.push('지출 ' + fmtWon(dayTot.spend));
    if (dayTot.income) dayTotals.push('수입 ' + fmtWon(dayTot.income));

    const dayPanel = '<section class="card day-panel">' +
      '<div class="section-head"><h2>' + esc(dateLabel(ui.selectedDate)) + '</h2>' +
      '<span class="day-total">' + esc(dayTotals.join(' · ')) + '</span></div>' +
      (dayList.length
        ? '<ul class="tx-list">' + dayList.map(txItemHtml).join('') + '</ul>'
        : '<div class="empty small-empty"><span class="empty-emoji">🗓️</span><p>이 날 기록이 없어요.</p></div>') +
      '<button type="button" class="btn ghost small add-day-btn" data-action="open-new-day">＋ 이 날 내역 추가</button>' +
      '</section>';

    return '<div class="view-pad">' +
      monthNavHtml() +
      '<section class="card cal-card">' +
        '<div class="cal-grid cal-head">' + dowHeader + '</div>' +
        '<div class="cal-grid">' + cells + '</div>' +
        '<div class="cal-legend"><span><i class="dot exp"></i>지출</span><span><i class="dot inc"></i>수입</span></div>' +
      '</section>' +
      dayPanel +
      '</div>';
  }

  /* ================================================================
   * 9. 화면 — 통계
   * ================================================================ */
  function statsHtml() {
    const ym = ui.ym;
    const list = monthTx(ym);
    const tot = computeTotals(list);
    const br = categoryBreakdown(list, {
      excludeTransfer: ui.statsExcludeTransfer,
      excludeBudget: ui.statsExcludeBudget
    });

    const R = 70;
    const C = 2 * Math.PI * R;
    let offset = 0;
    let segs = '';
    br.items.forEach(function (it) {
      const meta = CAT_MAP[it.category] || CAT_MAP['기타'];
      const frac = br.total > 0 ? it.amount / br.total : 0;
      const len = frac * C;
      const vis = Math.max(0, len - (br.items.length > 1 ? 1.6 : 0));
      segs += '<circle cx="100" cy="100" r="' + R + '" fill="none" stroke="' + meta.color + '" stroke-width="26" ' +
        'stroke-dasharray="' + vis.toFixed(2) + ' ' + (C - vis).toFixed(2) + '" ' +
        'stroke-dashoffset="' + (-offset).toFixed(2) + '" transform="rotate(-90 100 100)"></circle>';
      offset += len;
    });
    if (!br.items.length) {
      segs = '<circle cx="100" cy="100" r="' + R + '" fill="none" stroke="var(--line)" stroke-width="26"></circle>';
    }
    const donut = '<div class="donut-wrap"><svg class="donut" viewBox="0 0 200 200" role="img" aria-label="카테고리별 지출 도넛 차트">' +
      segs +
      '<text x="100" y="95" text-anchor="middle" class="donut-label">지출</text>' +
      '<text x="100" y="122" text-anchor="middle" class="donut-total">' + esc(br.total ? compactWon(br.total) : '0원') + '</text>' +
      '</svg></div>';

    let legend;
    if (br.items.length) {
      legend = '<ul class="cat-list">' + br.items.map(function (it) {
        const meta = CAT_MAP[it.category] || CAT_MAP['기타'];
        const barW = Math.max(2, Math.min(100, it.pct));
        return '<li class="cat-row">' +
          '<span class="cat-dot" style="background:' + meta.color + '"></span>' +
          '<div class="cat-info">' +
            '<div class="cat-top"><span class="cat-name">' + meta.emoji + ' ' + esc(it.category) + '</span>' +
            '<span class="cat-amt">' + fmtWon(it.amount) + ' <small>' + it.pct.toFixed(0) + '%</small></span></div>' +
            '<div class="cat-bar"><span style="width:' + barW.toFixed(1) + '%;background:' + meta.color + '"></span></div>' +
          '</div></li>';
      }).join('') + '</ul>';
    } else {
      legend = '<div class="empty small-empty"><span class="empty-emoji">📊</span><p>이 달에는 차트에 표시할 지출이 없어요.</p></div>';
    }

    let note = '';
    if (!ui.statsExcludeTransfer && (tot.transferOut || tot.transferIn)) {
      note = '<p class="help">이체까지 포함한 금액이에요 (보냄 ' + fmtWon(tot.transferOut) + ' · 받음 ' + fmtWon(tot.transferIn) + ').</p>';
    }
    if (!ui.statsExcludeBudget) {
      note += '<p class="help">‘예산에서 제외’한 내역도 포함했어요.</p>';
    }

    return '<div class="view-pad">' +
      monthNavHtml() +
      '<section class="card stats-card">' +
        '<div class="chip-row">' +
          '<button type="button" class="chip' + (ui.statsExcludeTransfer ? ' on' : '') + '" data-action="toggle-transfer" aria-pressed="' + ui.statsExcludeTransfer + '">' + (ui.statsExcludeTransfer ? '✓ ' : '') + '이체 제외</button>' +
          '<button type="button" class="chip' + (ui.statsExcludeBudget ? ' on' : '') + '" data-action="toggle-budget" aria-pressed="' + ui.statsExcludeBudget + '">' + (ui.statsExcludeBudget ? '✓ ' : '') + '예산 제외 항목 빼기</button>' +
        '</div>' +
        '<div class="stat-grid">' +
          '<div><span>지출 합계</span><b>' + fmtWon(br.total) + '</b></div>' +
          '<div><span>수입</span><b class="plus">' + fmtWon(tot.income) + '</b></div>' +
          '<div><span>순지출</span><b>' + fmtWon(br.total - tot.income) + '</b></div>' +
        '</div>' +
        note +
      '</section>' +
      '<section class="card chart-card">' +
        '<h2 class="card-title">카테고리별 지출</h2>' +
        donut +
        legend +
      '</section>' +
      '</div>';
  }

  /* ================================================================
   * 10. 화면 — 설정
   * ================================================================ */
  function parserResultHtml(text) {
    const s = String(text || '').trim();
    if (!s) return '<p class="muted small">문구를 입력하면 유형·금액·가맹점·카테고리를 바로 보여드려요.</p>';
    const r = P.parseNotification(s, { quick: true });
    if (r.ignored) {
      return '<div class="parse-result ignored">' +
        '<span class="badge gray">무시됨</span>' +
        '<div class="parse-main"><b>' + esc(IGNORE_REASON_LABEL[r.reason] || '가계부 내역이 아니에요') + '</b>' +
        '<span class="muted small">이유: ' + esc(r.reason) + '</span></div></div>';
    }
    const meta = CAT_MAP[r.category] || CAT_MAP['기타'];
    const typeMeta = TYPES[r.type] || TYPES.expense;
    return '<div class="parse-result">' +
      '<span class="tx-emoji" style="background:' + meta.color + '1f">' + meta.emoji + '</span>' +
      '<div class="parse-main">' +
        '<b>' + esc(r.merchant || typeMeta.label) + ' · ' + (typeMeta.sign > 0 ? '+' : '-') + fmtNum(r.amount) + '원</b>' +
        '<span class="muted small">' + esc(typeMeta.label + ' · ' + r.category + (r.origin === 'quick' ? ' · 한 줄 입력' : ' · 알림')) + '</span>' +
        '<span class="muted small">원문: ' + esc(r.raw) + '</span>' +
      '</div></div>';
  }

  function settingsHtml() {
    const s = state.settings;
    const conn = ui.conn;
    const examples = [
      '[토스뱅크] 12,500원 결제 · 스타벅스',
      '토스페이 8,900원 결제 (배달의민족)',
      '홍길동님에게 30,000원 보냈어요',
      '정기결제 9,900원 · 넷플릭스',
      '토스페이 5% 할인 이벤트'
    ];
    const exampleChips = examples.map(function (e) {
      const short = e.length > 20 ? e.slice(0, 19) + '…' : e;
      return '<button type="button" class="chip small-chip" data-action="fill-example" data-text="' + esc(e) + '">' + esc(short) + '</button>';
    }).join('');

    const resetHtml = ui.resetConfirm
      ? '<div class="reset-confirm">' +
          '<p><b>정말 모두 지울까요?</b> 이 기기에 저장된 내역·설정이 사라져요. Google 스프레드시트에 저장된 내역은 그대로 남아요.</p>' +
          '<div class="btn-row"><button type="button" class="btn ghost" data-action="cancel-reset">취소</button>' +
          '<button type="button" class="btn danger" data-action="do-reset">모두 지우기</button></div>' +
        '</div>'
      : '<button type="button" class="btn ghost danger-text" data-action="ask-reset">전체 초기화</button>';

    return '<div class="view-pad">' +
      '<section class="card settings-card">' +
        '<h2 class="card-title">Google 스프레드시트 연결</h2>' +
        '<p class="help">Apps Script 웹 앱 URL을 넣으면 기록이 내 Google 스프레드시트에 저장되고 다른 기기와도 이어져요. 비워 두면 이 폰에만 저장돼요.</p>' +
        '<label class="field"><span class="field-label">웹 앱 URL</span>' +
          '<input id="setUrl" class="input" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://script.google.com/macros/s/…/exec" value="' + esc(s.webhookUrl) + '">' +
        '</label>' +
        '<label class="field"><span class="field-label">보안 토큰 <small>setupSheet 실행 로그의 값</small></span>' +
          '<div class="pw-wrap">' +
            '<input id="setToken" class="input" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="sim_…" value="' + esc(s.token) + '">' +
            '<button type="button" class="pw-toggle" data-action="toggle-token" aria-label="토큰 보기 전환">보기</button>' +
          '</div>' +
        '</label>' +
        '<div class="btn-row">' +
          '<button type="button" class="btn primary" data-action="test-conn">연결 테스트</button>' +
          '<button type="button" class="btn ghost" data-action="sync-now">지금 동기화</button>' +
        '</div>' +
        '<div id="connStatus" class="conn-status' + (conn.kind ? ' ' + conn.kind : '') + '">' + esc(conn.message || '아직 연결을 확인하지 않았어요.') + '</div>' +
      '</section>' +

      '<section class="card settings-card">' +
        '<h2 class="card-title">월 예산</h2>' +
        '<p class="help">이번 달 지출(수정 화면에서 ‘예산에서 제외’한 내역은 빼고)과 비교해 사용률을 보여드려요.</p>' +
        '<div class="budget-input-row">' +
          '<input id="setBudget" class="input" type="number" inputmode="numeric" min="0" step="10000" placeholder="예: 500000" value="' + (s.budget ? String(s.budget) : '') + '">' +
          '<span>원</span>' +
        '</div>' +
      '</section>' +

      '<section class="card settings-card">' +
        '<h2 class="card-title">토스 알림 파서 테스트</h2>' +
        '<p class="help">알림 문구를 넣으면 어떻게 기록될지 바로 보여드려요. 광고·이벤트·포인트 안내는 ‘무시됨’으로 걸러져요.</p>' +
        '<textarea id="parserTest" class="input test-input" rows="2" placeholder="[토스뱅크] 12,500원 결제 · 스타벅스">' + esc(ui.parserTestText) + '</textarea>' +
        '<div class="example-chips">' + exampleChips + '</div>' +
        '<div id="parserResult" class="parser-result">' + parserResultHtml(ui.parserTestText) + '</div>' +
      '</section>' +

      '<section class="card settings-card guide-card">' +
        '<details class="guide">' +
          '<summary><span class="guide-emoji">⚡️</span><span class="guide-summary"><b>아이폰 단축어 자동화 설정</b><small>토스 알림이 오면 자동으로 기록되게 하기</small></span><span class="chev">›</span></summary>' +
          '<div class="guide-body">' +
            '<ol class="guide-steps">' +
              '<li><b>단축어 앱 → 자동화 탭 → ＋</b>를 눌러 새 자동화를 만들어요.</li>' +
              '<li>트리거로 <b>토스·토스뱅크 알림이 올 때</b>를 골라요. <span class="muted">(iOS 버전에 따라 ‘알림’ 트리거가 보이면 알림 → 토스/토스뱅크를 선택하고, 없다면 ‘메시지’ 트리거에서 토스뱅크 알림 문자를 고르세요. ‘자동 실행’은 꼭 켜 주세요.)</span></li>' +
              '<li>동작 추가 → <b>“URL 콘텐츠 가져오기”</b>를 추가하고 아래처럼 채워요.' +
                '<div class="guide-table">' +
                  '<div><span>URL</span><code>' + (s.webhookUrl ? esc(s.webhookUrl) : '위에서 입력한 웹 앱 URL') + '</code></div>' +
                  '<div><span>방법</span><code>POST</code></div>' +
                  '<div><span>요청 본문</span><code>JSON</code></div>' +
                  '<div><span>text</span><code>알림 내용 (트리거에서 받은 변수)</code></div>' +
                  '<div><span>token</span><code>' + (s.token ? '설정에 입력한 보안 토큰' : 'setupSheet 실행 로그의 보안 토큰') + '</code></div>' +
                  '<div><span>date</span><code>현재 날짜 (변수)</code></div>' +
                '</div>' +
              '</li>' +
              '<li>토스로 결제해 보세요. 잠시 뒤 앱을 열거나 <b>[설정 → 지금 동기화]</b>를 누르면 내역이 나타나요.</li>' +
            '</ol>' +
            '<p class="help">요청 본문을 직접 입력할 때 쓰는 JSON 예시예요. text 값에는 알림 내용 변수를 넣어 주세요.</p>' +
            '<pre class="code-sample" id="guideSample">' + esc(GUIDE_JSON_SAMPLE) + '</pre>' +
            '<div class="btn-row">' +
              '<button type="button" class="btn ghost small" data-action="copy-guide">JSON 예시 복사</button>' +
              (s.webhookUrl ? '<button type="button" class="btn ghost small" data-action="copy-url">웹 앱 URL 복사</button>' : '') +
            '</div>' +
            '<p class="help">💡 단축어 자동화 없이도 토스 알림을 길게 눌러 복사한 뒤 홈의 <b>토스 알림 붙여넣기</b>에 붙여넣으면 똑같이 기록돼요.</p>' +
          '</div>' +
        '</details>' +
      '</section>' +

      '<section class="card settings-card">' +
        '<h2 class="card-title">데이터</h2>' +
        '<div class="btn-row"><button type="button" class="btn ghost" data-action="export-csv">CSV 내보내기</button></div>' +
        '<p class="help">이 기기에 저장된 내역을 CSV 파일로 내려받아요. (엑셀·구글 스프레드시트에서 열 수 있어요)</p>' +
        resetHtml +
      '</section>' +

      '<p class="app-foot">' + esc(APP_NAME) + ' v' + APP_VERSION + ' · 토스 알림 전용 · 인터넷이 없어도 열려요</p>' +
      '</div>';
  }

  /* ================================================================
   * 11. 시트 · 모달
   * ================================================================ */
  function pasteValidCount(text) {
    return P.parseMany(text || '', { quick: false }).filter(function (r) { return !r.ignored; }).length;
  }

  function previewItemHtml(r) {
    if (r.ignored) {
      return '<div class="preview-item ignored">' +
        '<span class="pi-emoji">🚫</span>' +
        '<div class="pi-body"><div class="pi-top"><span class="pi-name">무시됨 · ' + esc(IGNORE_REASON_LABEL[r.reason] || '가계부 내역 아님') + '</span></div>' +
        '<div class="pi-sub">' + esc(r.raw) + '</div></div></div>';
    }
    const meta = CAT_MAP[r.category] || CAT_MAP['기타'];
    const typeMeta = TYPES[r.type] || TYPES.expense;
    const dup = P.isDuplicate(state.transactions, r, Date.now(), DEDUPE_WINDOW_MS);
    return '<div class="preview-item">' +
      '<span class="tx-emoji" style="background:' + meta.color + '1f">' + meta.emoji + '</span>' +
      '<div class="pi-body">' +
        '<div class="pi-top"><span class="pi-name">' + esc(r.merchant || typeMeta.label) + '</span>' +
        '<span class="pi-amt">' + (typeMeta.sign > 0 ? '+' : '-') + fmtNum(r.amount) + '원</span></div>' +
        '<div class="pi-sub">' + esc(typeMeta.label + ' · ' + r.category) + (dup ? ' · <span class="dup-tag">방금 기록돼 건너뜀</span>' : '') + '</div>' +
      '</div></div>';
  }

  function pastePreviewHtml(text) {
    const s = String(text || '').trim();
    if (!s) return '<p class="muted small">알림 문구를 붙여넣으면 여기에 분석 결과가 나타나요.</p>';
    const results = P.parseMany(s, { quick: false });
    if (!results.length) return '<p class="muted small">알림 문구를 붙여넣으면 여기에 분석 결과가 나타나요.</p>';
    return results.map(previewItemHtml).join('');
  }

  function updatePastePreview() {
    if (!HAS_DOM) return;
    const prev = document.getElementById('pastePreview');
    if (prev) prev.innerHTML = pastePreviewHtml(ui.pasteText || '');
    const btn = document.getElementById('pasteAddBtn');
    if (btn) {
      const valid = pasteValidCount(ui.pasteText || '');
      btn.textContent = valid > 0 ? valid + '건 기록하기' : '기록할 내역 없음';
      btn.disabled = valid === 0;
    }
  }

  function pasteSheetHtml() {
    const valid = pasteValidCount(ui.pasteText || '');
    return '<div class="sheet-backdrop" data-action="close-sheet"></div>' +
      '<section class="sheet" role="dialog" aria-modal="true" aria-label="토스 알림 붙여넣기">' +
        '<div class="sheet-handle"></div>' +
        '<div class="sheet-head"><h2>토스 알림 붙여넣기</h2><button type="button" class="icon-btn" data-action="close-sheet" aria-label="닫기">✕</button></div>' +
        '<p class="help">토스 앱 알림을 길게 눌러 복사한 뒤 아래에 붙여넣으세요. 여러 줄도 한 번에 정리돼요. 광고·이벤트·포인트 안내는 자동으로 걸러져요.</p>' +
        '<textarea id="pasteText" class="input paste-textarea" rows="4" placeholder="[토스뱅크] 12,500원 결제 · 스타벅스&#10;홍길동님에게 30,000원 보냈어요">' + esc(ui.pasteText || '') + '</textarea>' +
        '<div id="pastePreview" class="paste-preview">' + pastePreviewHtml(ui.pasteText || '') + '</div>' +
        '<div class="sheet-actions">' +
          '<button type="button" class="btn ghost" data-action="paste-clear">지우기</button>' +
          '<button type="button" class="btn primary" id="pasteAddBtn" data-action="paste-add"' + (valid === 0 ? ' disabled' : '') + '>' + (valid > 0 ? valid + '건 기록하기' : '기록할 내역 없음') + '</button>' +
        '</div>' +
      '</section>';
  }

  function buildDraft(tx, opts) {
    if (tx) {
      return {
        id: tx.id, date: tx.date, time: tx.time || '', type: tx.type, amount: String(tx.amount),
        merchant: tx.merchant || '', category: tx.category || '기타', memo: tx.memo || '',
        excludeBudget: !!tx.excludeBudget
      };
    }
    opts = opts || {};
    return {
      id: null, date: opts.date || todayStr(), time: hm(new Date()), type: opts.type || 'expense',
      amount: opts.amount ? String(opts.amount) : '', merchant: opts.merchant || '',
      category: opts.category || '기타', memo: '', excludeBudget: false
    };
  }

  function editSheetHtml() {
    const m = ui.modal;
    const d = m.draft;
    const editing = m.mode === 'edit';
    const tx = editing ? byId(m.txId) : null;

    const typeSeg = TYPE_ORDER.map(function (t) {
      return '<label class="seg-item"><input type="radio" name="editType" data-field="type" value="' + t + '"' + (d.type === t ? ' checked' : '') + '><span>' + esc(TYPES[t].label) + '</span></label>';
    }).join('');

    const catOptions = CATS.map(function (c) {
      return '<option value="' + esc(c.id) + '"' + (d.category === c.id ? ' selected' : '') + '>' + c.emoji + ' ' + esc(c.id) + '</option>';
    }).join('');

    let deleteHtml = '';
    if (editing) {
      if (m.confirmDelete) {
        deleteHtml = '<div class="del-confirm"><span>정말 삭제할까요?</span>' +
          '<button type="button" class="btn ghost small" data-action="cancel-delete">취소</button>' +
          '<button type="button" class="btn danger small" data-action="do-delete">삭제</button></div>';
      } else {
        deleteHtml = '<button type="button" class="btn ghost danger-text small" data-action="ask-delete">삭제</button>';
      }
    }

    return '<div class="sheet-backdrop" data-action="close-sheet"></div>' +
      '<section class="sheet" role="dialog" aria-modal="true" aria-label="' + (editing ? '내역 수정' : '새 내역 추가') + '">' +
        '<div class="sheet-handle"></div>' +
        '<div class="sheet-head"><h2>' + (editing ? '내역 수정' : '새 내역 추가') + '</h2>' +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="닫기">✕</button></div>' +
        '<form id="editForm" class="edit-form" novalidate autocomplete="off">' +
          '<div class="type-seg" role="radiogroup" aria-label="유형">' + typeSeg + '</div>' +
          '<label class="field"><span class="field-label">금액</span>' +
            '<div class="amount-row"><input class="input amount-input" type="text" inputmode="numeric" data-field="amount" value="' + esc(d.amount) + '" placeholder="0"><span>원</span></div>' +
          '</label>' +
          '<label class="field"><span class="field-label">가맹점 · 내용</span>' +
            '<input class="input" type="text" data-field="merchant" value="' + esc(d.merchant) + '" placeholder="예: 스타벅스">' +
          '</label>' +
          '<label class="field"><span class="field-label">카테고리</span>' +
            '<select class="input select" data-field="category">' + catOptions + '</select>' +
          '</label>' +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">날짜</span>' +
              '<input class="input" type="date" data-field="date" value="' + esc(d.date) + '"></label>' +
            '<label class="field"><span class="field-label">시간</span>' +
              '<input class="input" type="time" data-field="time" value="' + esc(d.time) + '"></label>' +
          '</div>' +
          '<label class="field"><span class="field-label">메모 <small>선택</small></span>' +
            '<input class="input" type="text" data-field="memo" value="' + esc(d.memo) + '" placeholder="메모를 남겨 보세요">' +
          '</label>' +
          '<label class="check"><input type="checkbox" data-field="excludeBudget"' + (d.excludeBudget ? ' checked' : '') + '><span>월 예산 계산에서 빼기</span></label>' +
          (tx && tx.raw ? '<p class="raw-hint">원문 · ' + esc(tx.raw) + '</p>' : '') +
          '<div class="inline-error" id="editError"' + (m.error ? '' : ' hidden') + '>' + esc(m.error || '') + '</div>' +
          '<div class="sheet-actions edit-actions">' +
            '<div class="edit-left">' + deleteHtml + '</div>' +
            '<button type="submit" class="btn primary">저장</button>' +
          '</div>' +
        '</form>' +
      '</section>';
  }

  function renderSheet() {
    if (!HAS_DOM) return;
    const root = document.getElementById('sheetRoot');
    if (!root) return;
    if (!ui.sheet) {
      root.innerHTML = '';
      document.body.classList.remove('sheet-open');
      return;
    }
    document.body.classList.add('sheet-open');
    root.innerHTML = (ui.sheet === 'paste') ? pasteSheetHtml() : editSheetHtml();
  }

  /* ================================================================
   * 12. 화면 — 렌더링 공통
   * ================================================================ */
  function updateTabbar() {
    if (!HAS_DOM) return;
    const btns = document.querySelectorAll('.tab-btn');
    for (let i = 0; i < btns.length; i++) {
      const on = btns[i].getAttribute('data-tab') === ui.tab;
      btns[i].classList.toggle('active', on);
      if (on) btns[i].setAttribute('aria-current', 'page');
      else btns[i].removeAttribute('aria-current');
    }
  }

  function updateSyncBadge() {
    if (!HAS_DOM) return;
    const el = document.getElementById('syncBadge');
    if (!el) return;
    el.classList.remove('local', 'ok', 'err', 'busy', 'pending');
    if (!hasWebhook()) {
      el.textContent = '로컬 모드 · 이 기기에만 저장';
      el.classList.add('local');
      return;
    }
    if (ui.syncBusy) { el.textContent = '동기화 중…'; el.classList.add('busy'); return; }
    if (ui.syncError) { el.textContent = '동기화 오류 · 눌러서 다시 시도'; el.classList.add('err'); return; }
    if (state.outbox.length) { el.textContent = '동기화 대기 ' + state.outbox.length + '건'; el.classList.add('pending'); return; }
    if (state.lastSyncAt) { el.textContent = '동기화됨 · ' + hm(new Date(state.lastSyncAt)); el.classList.add('ok'); return; }
    el.textContent = '연결됨 · 아직 동기화 전';
    el.classList.add('pending');
  }

  function updateConnDom() {
    if (!HAS_DOM) return;
    const el = document.getElementById('connStatus');
    if (!el) return;
    el.className = 'conn-status' + (ui.conn.kind ? ' ' + ui.conn.kind : '');
    el.textContent = ui.conn.message || '아직 연결을 확인하지 않았어요.';
  }

  function setConn(kind, message) {
    ui.conn = { kind: kind || '', message: message || '' };
    updateConnDom();
  }

  function renderCurrentView() {
    if (!HAS_DOM) return;
    const map = { home: 'view-home', calendar: 'view-calendar', stats: 'view-stats', settings: 'view-settings' };
    Object.keys(map).forEach(function (tab) {
      const el = document.getElementById(map[tab]);
      if (!el) return;
      if (tab === ui.tab) {
        el.hidden = false;
        if (tab === 'home') el.innerHTML = homeHtml();
        else if (tab === 'calendar') el.innerHTML = calendarHtml();
        else if (tab === 'stats') el.innerHTML = statsHtml();
        else el.innerHTML = settingsHtml();
      } else {
        el.hidden = true;
      }
    });
    updateTabbar();
    updateSyncBadge();
  }

  let toastTimer = null;
  function toast(msg) {
    if (!HAS_DOM) return;
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2300);
  }

  /* ================================================================
   * 13. 동작 — 거래 추가/수정/삭제 · 아웃박스
   * ================================================================ */
  function queueAdd(tx) {
    if (!hasWebhook()) return;
    state.outbox = state.outbox.filter(function (o) { return o.id !== tx.id; });
    state.outbox.push({ op: 'add', id: tx.id, item: serializeTx(tx), at: Date.now() });
    saveState();
    scheduleFlush();
  }

  function queueUpdate(tx) {
    if (!hasWebhook()) return;
    let hadAdd = false;
    const rest = [];
    state.outbox.forEach(function (o) {
      if (o.id === tx.id) { if (o.op === 'add') hadAdd = true; }
      else rest.push(o);
    });
    state.outbox = rest;
    if (hadAdd) {
      state.outbox.push({ op: 'add', id: tx.id, item: serializeTx(tx), at: Date.now() });
    } else if (tx.synced) {
      state.outbox.push({ op: 'update', id: tx.id, item: serializeTx(tx), at: Date.now() });
    }
    // synced=false 이고 대기 중인 add 도 없으면 → 다음 전체 동기화 때 로컬 내역으로 올라간다.
    saveState();
    if (state.outbox.length) scheduleFlush();
  }

  function queueDelete(tx) {
    if (!hasWebhook()) return;
    state.outbox = state.outbox.filter(function (o) { return o.id !== tx.id; });
    if (tx.synced) state.outbox.push({ op: 'delete', id: tx.id, item: null, at: Date.now() });
    saveState();
    if (state.outbox.length) scheduleFlush();
  }

  function addTransaction(parsed, opts) {
    opts = opts || {};
    const now = new Date();
    const tx = {
      id: uid(),
      date: opts.date || todayStr(),
      time: opts.time || hm(now),
      type: parsed.type,
      amount: Math.abs(Math.round(Number(parsed.amount) || 0)),
      merchant: String(parsed.merchant || '').slice(0, 60),
      category: CAT_MAP[parsed.category] ? parsed.category : '기타',
      memo: String(parsed.memo || '').slice(0, 200),
      raw: String(parsed.raw || '').slice(0, 500),
      createdAt: Date.now(),
      excludeBudget: !!opts.excludeBudget,
      synced: false,
      source: opts.source || 'quick'
    };
    state.transactions.push(tx);
    saveState();
    queueAdd(tx);
    return tx;
  }

  function saveEditFromForm() {
    const m = ui.modal;
    if (!m) return;
    syncDraftFromDom();
    const d = m.draft;
    const amountDigits = String(d.amount == null ? '' : d.amount).replace(/[^\d]/g, '');
    const amount = amountDigits ? parseInt(amountDigits, 10) : 0;
    if (!amount || amount <= 0) {
      m.error = '금액을 1원 이상 입력해 주세요.';
      renderSheet();
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.date || ''))) {
      m.error = '날짜를 선택해 주세요.';
      renderSheet();
      return;
    }
    const type = TYPES[d.type] ? d.type : 'expense';
    let category = CAT_MAP[d.category] ? d.category : '기타';
    if (type === 'transfer_out' || type === 'transfer_in') category = '이체';
    if (type === 'income') category = '수입';
    const time = /^\d{2}:\d{2}/.test(String(d.time || '')) ? String(d.time).slice(0, 5) : hm(new Date());
    const merchant = String(d.merchant || '').trim().slice(0, 60);
    const memo = String(d.memo || '').trim().slice(0, 200);

    if (m.mode === 'edit') {
      const tx = byId(m.txId);
      if (!tx) { closeSheet(); return; }
      tx.date = d.date;
      tx.time = time;
      tx.type = type;
      tx.amount = amount;
      tx.merchant = merchant;
      tx.category = category;
      tx.memo = memo;
      tx.excludeBudget = !!d.excludeBudget;
      saveState();
      queueUpdate(tx);
      toast('내역을 수정했어요');
    } else {
      const tx = {
        id: uid(), date: d.date, time: time, type: type, amount: amount,
        merchant: merchant, category: category, memo: memo, raw: '',
        createdAt: Date.now(), excludeBudget: !!d.excludeBudget, synced: false, source: 'manual'
      };
      state.transactions.push(tx);
      saveState();
      queueAdd(tx);
      toast('내역을 추가했어요');
    }
    ui.sheet = null;
    ui.modal = null;
    renderSheet();
    renderCurrentView();
  }

  function doDelete() {
    const m = ui.modal;
    if (!m || m.mode !== 'edit') return;
    const tx = byId(m.txId);
    if (!tx) { closeSheet(); return; }
    const idx = state.transactions.indexOf(tx);
    if (idx >= 0) state.transactions.splice(idx, 1);
    queueDelete(tx);
    saveState();
    ui.sheet = null;
    ui.modal = null;
    renderSheet();
    renderCurrentView();
    toast('내역을 삭제했어요');
  }

  function syncDraftFromDom() {
    if (!HAS_DOM || !ui.modal) return;
    const form = document.getElementById('editForm');
    if (!form) return;
    const fields = form.querySelectorAll('[data-field]');
    for (let i = 0; i < fields.length; i++) {
      const el = fields[i];
      const key = el.getAttribute('data-field');
      if (!key) continue;
      if (el.type === 'radio') { if (el.checked) ui.modal.draft[key] = el.value; }
      else if (el.type === 'checkbox') ui.modal.draft[key] = el.checked;
      else ui.modal.draft[key] = el.value;
    }
  }

  /* ================================================================
   * 14. 동작 — 시트 열기/닫기 · 붙여넣기 · 한 줄 입력
   * ================================================================ */
  function openPasteSheet() {
    ui.sheet = 'paste';
    ui.pasteText = '';
    ui.modal = null;
    renderSheet();
    setTimeout(function () {
      const ta = document.getElementById('pasteText');
      if (ta) ta.focus();
    }, 60);
  }

  function openEditModal(id, opts) {
    opts = opts || {};
    const tx = id ? byId(id) : null;
    if (id && !tx) { toast('내역을 찾을 수 없어요'); return; }
    ui.sheet = 'edit';
    ui.modal = {
      mode: tx ? 'edit' : 'new',
      txId: id || null,
      draft: buildDraft(tx, opts),
      confirmDelete: false,
      error: ''
    };
    renderSheet();
  }

  function closeSheet() {
    ui.sheet = null;
    ui.modal = null;
    renderSheet();
  }

  function hideQuickError() {
    if (!HAS_DOM) return;
    const err = document.getElementById('quickError');
    if (err) { err.hidden = true; err.textContent = ''; }
  }

  function showQuickError(msg) {
    if (!HAS_DOM) return;
    const err = document.getElementById('quickError');
    if (err) { err.textContent = msg; err.hidden = false; }
  }

  function handleQuickSubmit() {
    if (!HAS_DOM) return;
    const input = document.getElementById('quickInput');
    if (!input) return;
    const text = String(input.value || '').trim();
    if (!text) { showQuickError('내용을 입력해 주세요. 예: 커피 4500'); return; }
    const res = P.parseNotification(text, { quick: true });
    if (res.ignored) {
      showQuickError('내역을 알아볼 수 없어요. 예: 커피 4500 · 점심 12,000 · 월급 +250000');
      return;
    }
    if (P.isDuplicate(state.transactions, res, Date.now(), DEDUPE_WINDOW_MS)) {
      showQuickError('방금 같은 내역을 이미 기록했어요.');
      return;
    }
    addTransaction(res, { source: 'quick' });
    renderCurrentView();
    const label = res.merchant ? res.merchant + ' ' : '';
    toast((res.category || '기타') + ' · ' + label + signedWon(res));
    // 연달아 입력할 수 있게 입력칸으로 다시 포커스
    setTimeout(function () {
      const qi = document.getElementById('quickInput');
      if (qi) qi.focus();
    }, 40);
  }

  function addPasted() {
    const results = P.parseMany(ui.pasteText || '', { quick: false });
    if (!results.length) { toast('붙여넣은 문구가 없어요'); return; }
    const now = Date.now();
    let added = 0;
    let skipped = 0;
    let ignored = 0;
    results.forEach(function (r) {
      if (r.ignored) { ignored += 1; return; }
      if (P.isDuplicate(state.transactions, r, now, DEDUPE_WINDOW_MS)) { skipped += 1; return; }
      addTransaction(r, { source: 'paste' });
      added += 1;
    });
    ui.sheet = null;
    ui.modal = null;
    ui.pasteText = '';
    renderSheet();
    renderCurrentView();
    if (added) toast(added + '건을 기록했어요' + (skipped ? ' · 중복 ' + skipped + '건 건너뜀' : '') + (ignored ? ' · 무시 ' + ignored + '건' : ''));
    else if (skipped) toast('이미 방금 기록한 내역이에요 (' + skipped + '건 건너뜀)');
    else toast('기록할 내역이 없어요 (무시 ' + ignored + '건)');
  }

  function fillParserExample(text) {
    ui.parserTestText = text;
    if (!HAS_DOM) return;
    const ta = document.getElementById('parserTest');
    if (ta) ta.value = text;
    const box = document.getElementById('parserResult');
    if (box) box.innerHTML = parserResultHtml(text);
  }

  /* ================================================================
   * 15. 동작 — 설정 · 연결 테스트 · CSV · 초기화
   * ================================================================ */
  function readSettingsInputs() {
    if (!HAS_DOM) return;
    const urlEl = document.getElementById('setUrl');
    if (urlEl) state.settings.webhookUrl = String(urlEl.value || '').trim();
    const tokEl = document.getElementById('setToken');
    if (tokEl) state.settings.token = String(tokEl.value || '').trim();
    const budEl = document.getElementById('setBudget');
    if (budEl) state.settings.budget = Math.max(0, Math.round(Number(budEl.value) || 0));
    saveState();
  }

  function toggleTokenVisibility() {
    if (!HAS_DOM) return;
    const tok = document.getElementById('setToken');
    if (!tok) return;
    const showing = tok.type === 'text';
    tok.type = showing ? 'password' : 'text';
    const btns = document.querySelectorAll('[data-action="toggle-token"]');
    for (let i = 0; i < btns.length; i++) btns[i].textContent = showing ? '보기' : '숨기기';
  }

  function focusUrlField() {
    if (!HAS_DOM) return;
    const el = document.getElementById('setUrl');
    if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.focus(); }
  }

  function gotoBudget() {
    readSettingsInputs();
    ui.tab = 'settings';
    renderCurrentView();
    setTimeout(function () {
      const el = document.getElementById('setBudget');
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.focus(); }
    }, 60);
  }

  async function testConnection() {
    readSettingsInputs();
    if (!hasWebhook()) { setConn('err', '웹 앱 URL을 먼저 입력해 주세요.'); return; }
    setConn('busy', '연결을 확인하고 있어요…');
    try {
      const data = await apiGet({ action: 'ping' });
      if (data && data.ok && data.pong) {
        setConn('ok', '연결 성공! ' + (data.app || APP_NAME) + ' 서버가 응답했어요. 이제 [지금 동기화]를 눌러 보세요.');
        updateSyncBadge();
      } else {
        throw serverError(data);
      }
    } catch (err) {
      setConn('err', '연결 실패 · ' + userMessage(err));
      updateSyncBadge();
    }
  }

  async function onSyncNowClick() {
    readSettingsInputs();
    if (!hasWebhook()) { setConn('err', '웹 앱 URL을 먼저 입력해 주세요.'); return; }
    if (ui.syncBusy) { setConn('busy', '이미 동기화하고 있어요…'); return; }
    setConn('busy', '동기화하고 있어요…');
    const res = await syncNow({ after: false });
    if (res.ok) {
      setConn('ok', '동기화 완료 · 시트에서 ' + res.pulled + '건 확인' + (res.pushed ? ' · 이 기기에서 ' + res.pushed + '건 올림' : ''));
      toast('동기화 완료!');
    } else {
      setConn('err', '동기화 실패 · ' + (res.error || '다시 시도해 주세요.'));
    }
  }

  function onSyncBadgeClick() {
    if (!hasWebhook()) {
      ui.tab = 'settings';
      renderCurrentView();
      setTimeout(focusUrlField, 60);
      toast('웹 앱 URL을 넣으면 자동으로 동기화돼요');
      return;
    }
    if (ui.syncBusy) { toast('지금 동기화하고 있어요…'); return; }
    toast('동기화하고 있어요…');
    syncNow({}).then(function (res) {
      if (res.ok) toast('동기화 완료 · 시트에서 ' + res.pulled + '건 확인');
      else toast('동기화 실패 · ' + (res.error || '다시 시도해 주세요'));
    });
  }

  function copyText(text) {
    const value = String(text == null ? '' : text);
    if (!value) { toast('복사할 내용이 없어요'); return; }
    const fallback = function () {
      try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, value.length);
        const ok = document.execCommand('copy');
        ta.remove();
        toast(ok ? '복사했어요' : '복사에 실패했어요. 길게 눌러 직접 복사해 주세요.');
      } catch (ignore) {
        toast('복사에 실패했어요. 길게 눌러 직접 복사해 주세요.');
      }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(function () { toast('복사했어요'); }, fallback);
    } else {
      fallback();
    }
  }

  function exportCsv() {
    if (!HAS_DOM) return;
    const csv = buildCsv(state.transactions);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = APP_NAME + '_' + todayStr() + '.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      if (a.parentNode) a.parentNode.removeChild(a);
    }, 800);
    toast('CSV 파일을 내려받았어요');
  }

  function doReset() {
    const hadUrl = hasWebhook();
    state = normalizeState(null);
    saveState();
    ui.resetConfirm = false;
    ui.sheet = null;
    ui.modal = null;
    ui.pasteText = '';
    ui.parserTestText = '';
    ui.ym = currentYm();
    ui.selectedDate = todayStr();
    ui.homeExpanded = false;
    ui.conn = { kind: '', message: '' };
    ui.syncBusy = false;
    ui.syncError = '';
    renderSheet();
    renderCurrentView();
    toast(hadUrl ? '이 기기의 내역과 설정을 모두 지웠어요' : '모든 내역을 지웠어요');
  }

  function changeMonth(delta) {
    ui.ym = shiftYm(ui.ym, delta);
    ui.selectedDate = (ui.ym === currentYm()) ? todayStr() : (ui.ym + '-01');
    renderCurrentView();
  }

  function switchTab(tab) {
    if (!tab) return;
    if (ui.tab === 'settings' && tab !== 'settings') readSettingsInputs();
    ui.tab = tab;
    renderCurrentView();
    if (HAS_DOM && typeof window !== 'undefined' && window.scrollTo) window.scrollTo(0, 0);
  }

  /* ================================================================
   * 16. 이벤트 연결 · 초기화
   * ================================================================ */
  function handleAction(action, el) {
    switch (action) {
      case 'tab': switchTab(el.getAttribute('data-tab')); break;
      case 'sync-badge': onSyncBadgeClick(); break;
      case 'month-prev': changeMonth(-1); break;
      case 'month-next': changeMonth(1); break;
      case 'month-today': ui.ym = currentYm(); ui.selectedDate = todayStr(); renderCurrentView(); break;
      case 'goto-budget': gotoBudget(); break;
      case 'open-paste': openPasteSheet(); break;
      case 'close-sheet': closeSheet(); break;
      case 'open-new': openEditModal(null, { date: todayStr() }); break;
      case 'open-new-day': openEditModal(null, { date: ui.selectedDate }); break;
      case 'open-edit': openEditModal(el.getAttribute('data-id')); break;
      case 'home-more': ui.homeExpanded = true; renderCurrentView(); break;
      case 'home-less': ui.homeExpanded = false; renderCurrentView(); break;
      case 'select-day': ui.selectedDate = el.getAttribute('data-date'); renderCurrentView(); break;
      case 'toggle-transfer': ui.statsExcludeTransfer = !ui.statsExcludeTransfer; renderCurrentView(); break;
      case 'toggle-budget': ui.statsExcludeBudget = !ui.statsExcludeBudget; renderCurrentView(); break;
      case 'toggle-token': toggleTokenVisibility(); break;
      case 'test-conn': testConnection(); break;
      case 'sync-now': onSyncNowClick(); break;
      case 'fill-example': fillParserExample(el.getAttribute('data-text') || ''); break;
      case 'copy-guide': copyText(GUIDE_JSON_SAMPLE); break;
      case 'copy-url': copyText(state.settings.webhookUrl || ''); break;
      case 'export-csv': exportCsv(); break;
      case 'ask-reset': readSettingsInputs(); ui.resetConfirm = true; renderCurrentView(); break;
      case 'cancel-reset': ui.resetConfirm = false; renderCurrentView(); break;
      case 'do-reset': doReset(); break;
      case 'paste-clear': {
        ui.pasteText = '';
        const ta = document.getElementById('pasteText');
        if (ta) { ta.value = ''; ta.focus(); }
        updatePastePreview();
        break;
      }
      case 'paste-add': addPasted(); break;
      case 'ask-delete': syncDraftFromDom(); if (ui.modal) { ui.modal.confirmDelete = true; ui.modal.error = ''; renderSheet(); } break;
      case 'cancel-delete': syncDraftFromDom(); if (ui.modal) { ui.modal.confirmDelete = false; renderSheet(); } break;
      case 'do-delete': doDelete(); break;
      default: break;
    }
  }

  function onClick(ev) {
    const target = ev.target;
    const el = (target && target.closest) ? target.closest('[data-action]') : null;
    if (!el) return;
    const action = el.getAttribute('data-action');
    if (!action) return;
    handleAction(action, el, ev);
  }

  function onSubmit(ev) {
    const form = ev.target;
    if (!form || !form.id) return;
    if (form.id === 'quickForm') {
      ev.preventDefault();
      handleQuickSubmit();
    } else if (form.id === 'editForm') {
      ev.preventDefault();
      saveEditFromForm();
    }
  }

  function onInput(ev) {
    const t = ev.target;
    if (!t) return;
    const id = t.id || '';
    if (id === 'quickInput') { hideQuickError(); return; }
    if (id === 'parserTest') {
      ui.parserTestText = t.value;
      const box = document.getElementById('parserResult');
      if (box) box.innerHTML = parserResultHtml(t.value);
      return;
    }
    if (id === 'setUrl') { state.settings.webhookUrl = t.value; saveState(); return; }
    if (id === 'setToken') { state.settings.token = t.value; saveState(); return; }
    if (id === 'pasteText') { ui.pasteText = t.value; updatePastePreview(); return; }
    if (t.getAttribute && t.getAttribute('data-field') && ui.modal) {
      const key = t.getAttribute('data-field');
      if (t.type === 'radio') { if (t.checked) ui.modal.draft[key] = t.value; }
      else if (t.type === 'checkbox') ui.modal.draft[key] = t.checked;
      else ui.modal.draft[key] = t.value;
    }
  }

  function onChange(ev) {
    const t = ev.target;
    if (!t) return;
    const id = t.id || '';
    if (id === 'setBudget') {
      const v = Math.max(0, Math.round(Number(t.value) || 0));
      state.settings.budget = v;
      saveState();
      renderCurrentView();
      toast(v ? '월 예산을 ' + fmtWon(v) + '로 저장했어요' : '월 예산을 비웠어요');
      return;
    }
    if (id === 'setUrl') { state.settings.webhookUrl = t.value; saveState(); updateSyncBadge(); return; }
    if (id === 'setToken') { state.settings.token = t.value; saveState(); return; }
    if (t.getAttribute && t.getAttribute('data-field') && ui.modal) {
      const key = t.getAttribute('data-field');
      if (t.type === 'radio') { if (t.checked) ui.modal.draft[key] = t.value; }
      else if (t.type === 'checkbox') ui.modal.draft[key] = t.checked;
      else ui.modal.draft[key] = t.value;
    }
  }

  function registerServiceWorker() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    if (!/^https?:$/.test(location.protocol)) return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () { /* 오프라인 캐시는 없어도 앱은 동작 */ });
    });
  }

  function init() {
    if (!HAS_DOM) return;
    document.addEventListener('click', onClick);
    document.addEventListener('submit', onSubmit);
    document.addEventListener('input', onInput);
    document.addEventListener('change', onChange);

    renderCurrentView();
    registerServiceWorker();

    // 앱을 열면 시트와 조용히 동기화 (URL이 설정된 경우)
    if (hasWebhook()) {
      setTimeout(function () { syncNow({}); }, 350);
    }
    // 다른 앱에 갔다가 돌아오면 60초 이상 지난 경우 다시 동기화
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (!hasWebhook() || ui.sheet || ui.syncBusy) return;
      if (Date.now() - (Number(state.lastSyncAt) || 0) > 60000) syncNow({});
    });
  }

  /* ================================================================
   * 시작
   * ================================================================ */
  loadState();

  if (typeof window !== 'undefined') {
    window.__simLedger = {
      getState: function () { return state; },
      setStateForTest: function (obj) { state = normalizeState(obj); },
      computeTotals: computeTotals,
      categoryBreakdown: categoryBreakdown,
      monthTx: monthTx,
      shiftYm: shiftYm,
      shortWon: shortWon,
      compactWon: compactWon,
      buildCsv: buildCsv,
      normalizeTx: normalizeTx,
      serializeTx: serializeTx,
      sortTxDesc: sortTxDesc,
      addTransaction: addTransaction,
      addPasted: addPasted,
      openEditModal: openEditModal,
      saveEditFromForm: saveEditFromForm,
      doDelete: doDelete,
      doReset: doReset,
      closeSheet: closeSheet,
      fillParserExample: fillParserExample,
      parserResultHtml: parserResultHtml,
      pastePreviewHtml: pastePreviewHtml,
      homeHtml: homeHtml,
      calendarHtml: calendarHtml,
      statsHtml: statsHtml,
      settingsHtml: settingsHtml,
      pasteSheetHtml: pasteSheetHtml,
      editSheetHtml: editSheetHtml,
      ui: ui
    };
  }

  if (HAS_DOM) init();
})();

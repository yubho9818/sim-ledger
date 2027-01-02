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
  const APP_VERSION = '2.0.1';
  const STORAGE_KEY = 'sim-ledger-v1';
  const DEDUPE_WINDOW_MS = 2 * 60 * 1000;
  const WALLET_IDS = ['toss', 'savings'];
  const WALLET_DEFAULTS = { toss: '토스', savings: '청약' };

  const TYPES = P.TYPE_META;
  const CATS = P.CATEGORIES;
  const CAT_MAP = P.CATEGORY_META;
  // 이체·수입으로 들어와도 카테고리가 유지되는 특별 카테고리 (저축·헌금)
  const SPECIAL_SPEND_CATS = ['저축', '헌금'];
  function isSpecialSpendCat(cat) { return SPECIAL_SPEND_CATS.indexOf(cat) !== -1; }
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
  function defaultWallets() {
    return {
      toss: { id: 'toss', name: WALLET_DEFAULTS.toss, initialBalance: 0 },
      savings: { id: 'savings', name: WALLET_DEFAULTS.savings, initialBalance: 0 }
    };
  }

  function normalizeWalletId(w) {
    return String(w == null ? '' : w).trim().toLowerCase() === 'savings' ? 'savings' : 'toss';
  }

  function parseWonNumber(v) {
    const n = Number(String(v == null ? '' : v).replace(/[^\d.\-]/g, ''));
    return isFinite(n) ? Math.round(n) : 0;
  }

  function normalizeWallets(obj) {
    const out = defaultWallets();
    const src = (obj && typeof obj === 'object') ? obj : {};
    WALLET_IDS.forEach(function (id) {
      const w = (src[id] && typeof src[id] === 'object') ? src[id] : {};
      const name = String(w.name == null ? '' : w.name).trim().slice(0, 20);
      out[id].name = name || WALLET_DEFAULTS[id];
      let init = parseWonNumber(w.initialBalance);
      if (Math.abs(init) > 1000000000000) init = 0;
      out[id].initialBalance = init;
    });
    return out;
  }

  function fid() {
    return 'fx_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function normalizeFixed(f) {
    if (!f || typeof f !== 'object') return null;
    const name = String(f.name == null ? '' : f.name).trim().slice(0, 30);
    const amount = Math.abs(parseWonNumber(f.amount));
    if (!name || !amount) return null;
    let day = Math.round(Number(f.day) || 0);
    if (day < 1) day = 1;
    if (day > 31) day = 31;
    let createdAt = 0;
    if (typeof f.createdAt === 'number' && !isNaN(f.createdAt)) createdAt = f.createdAt;
    else createdAt = Date.parse(f.createdAt || '') || Date.now();
    return {
      id: String(f.id || fid()).slice(0, 60),
      name: name,
      amount: amount,
      day: day,
      category: CAT_MAP[f.category] ? f.category : '기타',
      wallet: normalizeWalletId(f.wallet),
      memo: String(f.memo == null ? '' : f.memo).trim().slice(0, 100),
      createdAt: createdAt
    };
  }

  function defaultState() {
    return {
      version: 2,
      transactions: [],
      settings: { webhookUrl: '', token: '', budget: 0 },
      wallets: defaultWallets(),
      fixedExpenses: [],
      metaUpdatedAt: 0,
      metaDirty: false,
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
      wallet: normalizeWalletId(t.wallet),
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
    fresh.wallets = normalizeWallets(obj.wallets);
    if (Array.isArray(obj.fixedExpenses)) {
      fresh.fixedExpenses = obj.fixedExpenses.map(normalizeFixed).filter(Boolean).slice(0, 80);
    }
    fresh.metaUpdatedAt = Math.max(0, Number(obj.metaUpdatedAt) || 0);
    fresh.metaDirty = obj.metaDirty === true;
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
          version: 2,
          transactions: state.transactions,
          settings: state.settings,
          wallets: state.wallets,
          fixedExpenses: state.fixedExpenses,
          metaUpdatedAt: state.metaUpdatedAt,
          metaDirty: state.metaDirty,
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
      excludeBudget: !!t.excludeBudget,
      wallet: normalizeWalletId(t.wallet)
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

  // 지갑별 순증감 (수입·환불·입금성 이체 − 지출·출금성 이체)
  function walletDelta(list, walletId) {
    const wid = normalizeWalletId(walletId);
    let sum = 0;
    (list || []).forEach(function (t) {
      if (normalizeWalletId(t.wallet) !== wid) return;
      const a = Number(t.amount) || 0;
      if (t.type === 'income' || t.type === 'refund' || t.type === 'transfer_in') sum += a;
      else if (t.type === 'expense' || t.type === 'transfer_out') sum -= a;
    });
    return sum;
  }

  // 현재 잔액 = 기준 잔액 + 지갑별 순증감, 총 자산 = 두 지갑의 합
  function walletBalances() {
    const w = state.wallets || defaultWallets();
    const toss = (Number(w.toss.initialBalance) || 0) + walletDelta(state.transactions, 'toss');
    const savings = (Number(w.savings.initialBalance) || 0) + walletDelta(state.transactions, 'savings');
    return { toss: toss, savings: savings, total: toss + savings };
  }

  function walletName(id) {
    const wid = normalizeWalletId(id);
    const w = state && state.wallets ? state.wallets[wid] : null;
    return (w && w.name) ? w.name : WALLET_DEFAULTS[wid];
  }

  function updateWallet(id, fields) {
    const wid = normalizeWalletId(id);
    const w = state.wallets[wid];
    if (!w) return null;
    fields = fields || {};
    if (Object.prototype.hasOwnProperty.call(fields, 'name')) {
      const name = String(fields.name == null ? '' : fields.name).trim().slice(0, 20);
      w.name = name || WALLET_DEFAULTS[wid];
    }
    if (Object.prototype.hasOwnProperty.call(fields, 'initialBalance')) {
      let init = parseWonNumber(fields.initialBalance);
      if (Math.abs(init) > 1000000000000) init = 0;
      w.initialBalance = init;
    }
    touchMeta();
    return w;
  }

  /* ---------- 고정 지출 ---------- */
  function daysInMonth(ym) {
    const parts = String(ym).split('-');
    return new Date(Number(parts[0]), Number(parts[1]), 0).getDate();
  }

  function fixedDateInMonth(fixed, ym) {
    const day = Math.min(Math.max(1, Number(fixed.day) || 1), daysInMonth(ym));
    return ym + '-' + pad2(day);
  }

  // 고정 지출이 반영된 거래의 결정적 id — 같은 달에 두 번 반영되지 않게 중복 체크에 쓴다.
  function fixedTxId(fixedId, ym) { return 'fxref-' + fixedId + '-' + ym; }

  function fixedKeyOf(tx) {
    if (!tx) return '';
    const m = String(tx.id || '').match(/^fxref-([A-Za-z0-9_]+)-(\d{4}-\d{2})$/);
    return m ? (m[1] + ':' + m[2]) : '';
  }

  function isFixedReflected(fixedId, ym, list) {
    const id = fixedTxId(fixedId, ym);
    const key = fixedId + ':' + ym;
    const arr = list || state.transactions;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i].id === id || fixedKeyOf(arr[i]) === key) return true;
    }
    return false;
  }

  function fixedSummary(ym) {
    const list = state.fixedExpenses || [];
    let total = 0, reflected = 0, pending = 0, pendingAmount = 0;
    list.forEach(function (f) {
      total += f.amount;
      if (isFixedReflected(f.id, ym)) reflected += 1;
      else { pending += 1; pendingAmount += f.amount; }
    });
    return { count: list.length, total: total, reflected: reflected, pending: pending, pendingAmount: pendingAmount };
  }

  // ym(기본: 이번 달)의 고정 지출을 내역에 반영한다. 이미 반영된 건은 건너뛴다.
  function reflectFixedExpenses(ym, fixedId) {
    ym = /^\d{4}-\d{2}$/.test(String(ym || '')) ? String(ym) : currentYm();
    const targets = state.fixedExpenses.filter(function (f) { return !fixedId || f.id === fixedId; });
    const added = [];
    let skipped = 0;
    targets.forEach(function (f) {
      if (isFixedReflected(f.id, ym)) { skipped += 1; return; }
      const tx = {
        id: fixedTxId(f.id, ym),
        date: fixedDateInMonth(f, ym),
        time: '09:00',
        type: 'expense',
        amount: f.amount,
        merchant: f.name,
        category: CAT_MAP[f.category] ? f.category : '기타',
        memo: f.memo || '',
        raw: '고정지출 ' + ym + ' · ' + f.name,
        createdAt: Date.now() + added.length,
        excludeBudget: false,
        wallet: normalizeWalletId(f.wallet),
        synced: false,
        source: 'fixed'
      };
      const pair = savingsPairFor(tx, state.transactions);
      if (pair) {
        const saved = pushSavingsPair(pair, 'fixed');
        added.push(saved.out);
        return;
      }
      state.transactions.push(tx);
      added.push(tx);
    });
    if (added.length) {
      saveState();
      added.forEach(function (tx) { queueAdd(tx); });
    }
    return { added: added.length, skipped: skipped };
  }

  // 출금성 거래에 '청약' 문구가 있으면 토스 출금 + 청약 입금 짝으로 바꿀 수 있는지 확인한다.
  // 이미 같은 청약 이동 짝이 있으면 null을 돌려 중복 생성을 막는다.
  function savingsPairFor(tx, list) {
    if (!P.isSavingsMoveSource(tx)) return null;
    if (P.hasSavingsPair(list || state.transactions, tx, tx.createdAt, DEDUPE_WINDOW_MS)) return null;
    return P.buildSavingsPair(tx);
  }

  // 청약 이동 짝 두 건을 저장하고 서버로 올린다. (토스 출금 → 청약 입금)
  function pushSavingsPair(pair, source) {
    const src = source || 'savings-auto';
    const out = normalizeTx(pair.out);
    const inn = normalizeTx(pair.inn);
    out.source = src; inn.source = src;
    out.synced = false; inn.synced = false;
    state.transactions.push(out, inn);
    saveState();
    queueAdd(out);
    queueAdd(inn);
    return { out: out, inn: inn };
  }

  // 지갑 간 이동: 출금성 이체(보내는 지갑) + 입금성 이체(받는 지갑) 두 건으로 기록
  function addWalletTransfer(opts) {
    opts = opts || {};
    const from = normalizeWalletId(opts.from);
    const to = normalizeWalletId(opts.to);
    const amount = Math.abs(Math.round(Number(String(opts.amount == null ? '' : opts.amount).replace(/[^\d]/g, '')) || 0));
    if (from === to || amount <= 0) return null;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.date || '')) ? String(opts.date) : todayStr();
    const time = /^\d{2}:\d{2}/.test(String(opts.time || '')) ? String(opts.time).slice(0, 5) : hm(new Date());
    const memo = String(opts.memo || '').trim().slice(0, 100) || '지갑 이동';
    const createdAt = Date.now();
    const fromName = walletName(from);
    const toName = walletName(to);
    const raw = '지갑 이동 · ' + fromName + ' → ' + toName + ' ' + fmtWon(amount);
    const out = {
      id: uid(), date: date, time: time, type: 'transfer_out', amount: amount,
      merchant: toName + '으로 이동', category: '이체', memo: memo, raw: raw,
      createdAt: createdAt, excludeBudget: false, wallet: from, synced: false, source: 'transfer'
    };
    const inn = {
      id: uid(), date: date, time: time, type: 'transfer_in', amount: amount,
      merchant: fromName + '에서 이동', category: '이체', memo: memo, raw: raw,
      createdAt: createdAt, excludeBudget: false, wallet: to, synced: false, source: 'transfer'
    };
    state.transactions.push(out, inn);
    saveState();
    queueAdd(out);
    queueAdd(inn);
    return { out: out, inn: inn };
  }

  // 지갑 이동 짝 거래 찾기 (같은 시각·금액·원문의 반대 유형)
  function findTransferPair(tx) {
    if (!tx || !/^지갑 이동/.test(String(tx.raw || ''))) return null;
    for (let i = 0; i < state.transactions.length; i++) {
      const o = state.transactions[i];
      if (o.id === tx.id) continue;
      if (o.createdAt !== tx.createdAt || o.amount !== tx.amount || o.raw !== tx.raw) continue;
      if (o.type === 'transfer_out' && tx.type === 'transfer_in') return o;
      if (o.type === 'transfer_in' && tx.type === 'transfer_out') return o;
    }
    return null;
  }

  function serializeMeta() {
    const w = state.wallets;
    return {
      wallets: {
        toss: { name: w.toss.name, initialBalance: w.toss.initialBalance },
        savings: { name: w.savings.name, initialBalance: w.savings.initialBalance }
      },
      fixedExpenses: (state.fixedExpenses || []).map(function (f) {
        return { id: f.id, name: f.name, amount: f.amount, day: f.day, category: f.category, wallet: f.wallet, memo: f.memo, createdAt: f.createdAt };
      }),
      updatedAt: Number(state.metaUpdatedAt) || 0
    };
  }

  function normalizeMeta(obj) {
    const src = (obj && typeof obj === 'object') ? obj : {};
    return {
      wallets: normalizeWallets(src.wallets),
      fixedExpenses: Array.isArray(src.fixedExpenses) ? src.fixedExpenses.map(normalizeFixed).filter(Boolean).slice(0, 80) : [],
      updatedAt: Math.max(0, Number(src.updatedAt) || 0)
    };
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
      const special = isSpecialSpendCat(t.category);
      if (excludeTransfer && isTransfer && !special) return;
      if (excludeBudget && t.excludeBudget) return;
      // 청약 자동 저축의 청약 쪽 입금 짝은 토스 출금의 반대편이라 지출 차트에 중복 계상하지 않는다.
      if (t.type === 'transfer_in' && P.isSavingsPairRow(t)) return;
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
        if (data && data.meta) await syncMetaWithServer(data.meta);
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

  /* ---------- 지갑 이름·기준 잔액 · 고정 지출 설정(Meta) 동기화 ---------- */
  function touchMeta() {
    state.metaUpdatedAt = Date.now();
    state.metaDirty = true;
    saveState();
    if (hasWebhook()) scheduleMetaPush();
  }

  async function pushMetaCore(force) {
    if (!state.metaDirty && !force) return false;
    await apiPost({ action: 'saveMeta', meta: serializeMeta() });
    state.metaDirty = false;
    saveState();
    return true;
  }

  function scheduleMetaPush() {
    if (!hasWebhook()) return Promise.resolve({ ok: true });
    return runExclusive(async function () {
      try {
        await pushMetaCore();
        ui.syncError = '';
        state.lastSyncAt = Date.now();
        saveState();
        return { ok: true };
      } catch (err) {
        ui.syncError = userMessage(err);
        return { ok: false, error: ui.syncError };
      } finally {
        if (HAS_DOM) updateSyncBadge();
      }
    });
  }

  // 시트의 Meta와 비교해 더 최신 것으로 맞춘다. (로컬 변경이 있으면 올리고, 시트가 더 최신이면 받는다)
  async function syncMetaWithServer(serverMetaRaw) {
    const sm = normalizeMeta(serverMetaRaw);
    if (sm.updatedAt > 0) {
      if (!state.metaDirty && sm.updatedAt > state.metaUpdatedAt) {
        state.wallets = sm.wallets;
        state.fixedExpenses = sm.fixedExpenses;
        state.metaUpdatedAt = sm.updatedAt;
        state.metaDirty = false;
        saveState();
        return 'pulled';
      }
      if (state.metaDirty || state.metaUpdatedAt > sm.updatedAt) {
        await pushMetaCore(true);
        return 'pushed';
      }
      return 'same';
    }
    if (state.metaUpdatedAt > 0 || state.metaDirty) {
      await pushMetaCore(true);
      return 'pushed';
    }
    return 'none';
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
    statsMode: 'category', // 'category' | 'report'
    quickWallet: 'toss',
    pasteText: '',
    parserTestText: '',
    modal: null,      // { mode:'new'|'edit', txId, draft:{...}, confirmDelete, error }
    fixedModal: null, // { mode:'new'|'edit', id, draft:{...}, confirmDelete, error }
    transfer: null,   // { from, to, amount, date, memo, error }
    sheet: null,      // 'paste' | 'edit' | 'fixed' | 'transfer' | null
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
    const subParts = [walletName(t.wallet), t.category];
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
  function assetCardHtml() {
    const b = walletBalances();
    const w = state.wallets;
    const tile = function (id) {
      const bal = b[id];
      return '<div class="wallet-tile"><span class="wallet-name"><i class="w-dot ' + id + '"></i>' + esc(w[id].name) + '</span>' +
        '<b class="wallet-bal' + (bal < 0 ? ' neg' : '') + '">' + fmtWon(bal) + '</b></div>';
    };
    return '<section class="card asset-card" data-action="goto-wallets">' +
      '<div class="asset-head"><span class="asset-label">총 자산</span>' +
      '<button type="button" class="link-btn" data-action="goto-wallets">지갑 설정</button></div>' +
      '<div class="asset-total' + (b.total < 0 ? ' neg' : '') + '">' + fmtWon(b.total) + '</div>' +
      '<div class="wallet-grid">' + tile('toss') + tile('savings') + '</div>' +
      '<button type="button" class="btn ghost small asset-transfer-btn" data-action="open-transfer">⇄ ' + esc(w.toss.name) + ' ↔ ' + esc(w.savings.name) + ' 지갑 간 이동</button>' +
      '</section>';
  }

  function fixedCardHtml(ym) {
    const fs = fixedSummary(ym);
    const isCur = ym === currentYm();
    const label = isCur ? '이번 달 고정 지출' : ymLabel(ym) + ' 고정 지출';
    if (!state.fixedExpenses.length) {
      return '<section class="card fixed-card" data-action="goto-fixed">' +
        '<div class="asset-head"><span class="asset-label">' + label + '</span>' +
        '<button type="button" class="link-btn" data-action="goto-fixed">＋ 등록</button></div>' +
        '<p class="fixed-empty">월세·통신비·구독처럼 매달 나가는 돈을 등록해 두면 한 번에 내역에 반영할 수 있어요.</p>' +
        '</section>';
    }
    const monthWord = isCur ? '이번 달' : (Number(ym.slice(5, 7)) + '월');
    const actionBtn = fs.pending
      ? '<button type="button" class="btn primary small fixed-reflect-btn" data-action="reflect-fixed" data-ym="' + esc(ym) + '">' + monthWord + ' 내역에 반영' + (fs.pending > 1 ? ' (' + fs.pending + '건)' : '') + '</button>'
      : '<div class="fixed-all-done">' + monthWord + ' 고정 지출 ' + fs.count + '건을 모두 반영했어요</div>';
    return '<section class="card fixed-card" data-action="goto-fixed">' +
      '<div class="asset-head"><span class="asset-label">' + label + '</span>' +
      '<button type="button" class="link-btn" data-action="goto-fixed">관리</button></div>' +
      '<div class="fixed-total">' + fmtWon(fs.total) + '</div>' +
      '<div class="fixed-meta"><span>' + fs.count + '건 · 반영 ' + fs.reflected + '건</span>' +
        (fs.pending ? '<span class="pending-pill">미반영 ' + fs.pending + '건</span>' : '<span class="done-pill">반영 완료</span>') + '</div>' +
      actionBtn +
      '</section>';
  }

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

    const quickWalletChips = WALLET_IDS.map(function (id) {
      const on = normalizeWalletId(ui.quickWallet) === id;
      return '<button type="button" class="chip small-chip qw-chip' + (on ? ' on' : '') + '" data-action="quick-wallet" data-wallet="' + id + '" aria-pressed="' + on + '">' + esc(state.wallets[id].name) + '</button>';
    }).join('');

    return '<div class="view-pad">' +
      monthNavHtml() +
      assetCardHtml() +
      fixedCardHtml(ym) +
      '<section class="card summary-card">' +
        '<div class="summary-top"><div class="summary-label">' + (ym === currentYm() ? '이번 달 지출' : esc(ymLabel(ym)) + ' 지출') + '</div>' +
        '<button type="button" class="link-btn" data-action="open-report">리포트 보기 ›</button></div>' +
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
        '<div class="quick-wallet-row"><span class="qw-label">기록 지갑</span>' + quickWalletChips + '</div>' +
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
   * 8-2. 리포트 (통계 탭의 ‘리포트’ 세그먼트)
   * ================================================================ */
  function buildReport(ym, opts) {
    opts = opts || {};
    const excludeTransfer = opts.excludeTransfer !== false;
    const excludeBudget = opts.excludeBudget !== false;
    const now = (opts.now instanceof Date) ? opts.now : new Date();
    const curYm = now.getFullYear() + '-' + pad2(now.getMonth() + 1);
    const todayDay = now.getDate();
    const catOpts = { excludeTransfer: excludeTransfer, excludeBudget: excludeBudget };
    const list = monthTx(ym);
    const prevYm = shiftYm(ym, -1);
    const prevList = state.transactions.filter(function (t) { return monthOf(t.date) === prevYm; });

    const br = categoryBreakdown(list, catOpts);
    const brPrev = categoryBreakdown(prevList, catOpts);
    const tot = computeTotals(list);
    const totPrev = computeTotals(prevList);
    const spend = br.total;
    const prevSpend = brPrev.total;
    const income = tot.income;
    const prevIncome = totPrev.income;
    const net = spend - income;
    const prevNet = prevSpend - prevIncome;
    const diff = spend - prevSpend;
    const diffPct = prevSpend > 0 ? (diff / prevSpend) * 100 : null;

    const dim = daysInMonth(ym);
    let elapsedDays = 0;
    let monthState = 'past';
    if (ym === curYm) { monthState = 'current'; elapsedDays = Math.min(todayDay, dim); }
    else if (ym > curYm) { monthState = 'future'; elapsedDays = 0; }
    else { monthState = 'past'; elapsedDays = dim; }
    const dayAvg = elapsedDays > 0 ? Math.round(spend / elapsedDays) : 0;
    let projected = null;
    if (monthState === 'current' && elapsedDays > 0) projected = Math.round((spend / elapsedDays) * dim);
    else if (monthState === 'past') projected = spend;

    let largest = null;
    list.forEach(function (t) {
      if (t.type !== 'expense') return;
      if (excludeBudget && t.excludeBudget) return;
      if (!largest || t.amount > largest.amount) {
        largest = { amount: t.amount, merchant: t.merchant || t.category || '지출', category: t.category, date: t.date, wallet: normalizeWalletId(t.wallet) };
      }
    });

    let fixedSpend = 0, variableSpend = 0;
    list.forEach(function (t) {
      if (t.type !== 'expense') return;
      if (excludeBudget && t.excludeBudget) return;
      if (fixedKeyOf(t)) fixedSpend += t.amount;
      else variableSpend += t.amount;
    });
    const classified = fixedSpend + variableSpend;
    const fixedPct = classified > 0 ? (fixedSpend / classified) * 100 : 0;
    const fixedPlan = fixedSummary(ym);

    const merchMap = {};
    list.forEach(function (t) {
      if (t.type !== 'expense' && t.type !== 'refund') return;
      if (excludeBudget && t.excludeBudget) return;
      const name = String(t.merchant || '').trim() || '이름 없음';
      if (!merchMap[name]) merchMap[name] = { merchant: name, amount: 0, count: 0 };
      if (t.type === 'expense') { merchMap[name].amount += t.amount; merchMap[name].count += 1; }
      else merchMap[name].amount -= t.amount;
    });
    const merchants = Object.keys(merchMap).map(function (k) { return merchMap[k]; })
      .filter(function (m) { return m.amount > 0 || m.count > 0; });
    const topByAmount = merchants.slice().sort(function (a, b) { return b.amount - a.amount || b.count - a.count; }).slice(0, 3);
    const topByCount = merchants.slice().sort(function (a, b) { return b.count - a.count || b.amount - a.amount; }).slice(0, 3);

    const curCat = {}; br.items.forEach(function (it) { curCat[it.category] = it.amount; });
    const prevCat = {}; brPrev.items.forEach(function (it) { prevCat[it.category] = it.amount; });
    const catKeys = {};
    Object.keys(curCat).forEach(function (k) { catKeys[k] = true; });
    Object.keys(prevCat).forEach(function (k) { catKeys[k] = true; });
    const deltas = Object.keys(catKeys).map(function (k) {
      const cur = curCat[k] || 0;
      const prev = prevCat[k] || 0;
      return { category: k, cur: cur, prev: prev, delta: cur - prev };
    });
    const increased = deltas.filter(function (d) { return d.delta > 0; }).sort(function (a, b) { return b.delta - a.delta; }).slice(0, 3);
    const decreased = deltas.filter(function (d) { return d.delta < 0; }).sort(function (a, b) { return a.delta - b.delta; }).slice(0, 3);

    const trend = [];
    for (let i = 5; i >= 0; i--) {
      const m = shiftYm(ym, -i);
      const ml = state.transactions.filter(function (t) { return monthOf(t.date) === m; });
      trend.push({
        ym: m,
        label: Number(m.slice(5, 7)) + '월',
        spend: categoryBreakdown(ml, catOpts).total,
        income: computeTotals(ml).income
      });
    }
    let trendMax = 0;
    trend.forEach(function (p) { trendMax = Math.max(trendMax, p.spend, p.income); });

    const savingsDelta = walletDelta(list, 'savings');
    const balances = walletBalances();
    const budget = state.settings.budget;
    const budgetSpent = Math.max(0, tot.budgetSpend);

    // 자동 한 줄 총평
    const insights = [];
    if (!list.length) {
      insights.push('아직 ' + ymLabel(ym) + '에는 기록이 없어요. 내역을 기록하면 리포트가 채워져요.');
    }
    if (budget > 0) {
      const pctUse = (budgetSpent / budget) * 100;
      if (budgetSpent > budget) insights.push('예산 ' + fmtWon(budget) + '을 ' + fmtWon(budgetSpent - budget) + ' 넘었어요 (' + pctUse.toFixed(0) + '% 사용).');
      else insights.push('예산 ' + fmtWon(budget) + '의 ' + pctUse.toFixed(0) + '%를 썼어요. ' + fmtWon(budget - budgetSpent) + ' 남았어요.');
    } else if (list.length) {
      insights.push('월 예산을 정하면 사용률을 함께 짚어드려요.');
    }
    if (prevSpend > 0) {
      if (diff > 0) insights.push('지난달보다 ' + fmtWon(diff) + ' (' + Math.abs(diffPct).toFixed(0) + '%) 더 썼어요.');
      else if (diff < 0) insights.push('지난달보다 ' + fmtWon(-diff) + ' (' + Math.abs(diffPct).toFixed(0) + '%) 덜 썼어요.');
      else insights.push('지난달과 같은 금액을 썼어요.');
    } else if (spend > 0) {
      insights.push('지난달에는 지출이 없었어요. 이번 달 지출은 ' + fmtWon(spend) + '이에요.');
    }
    if (br.items.length) {
      const top = br.items[0];
      insights.push('가장 많이 쓴 카테고리는 ' + top.category + ' · ' + fmtWon(top.amount) + ' (' + top.pct.toFixed(0) + '%)예요.');
    }
    if (spend > 0) {
      if (fixedSpend > 0) insights.push('고정 지출이 전체 지출의 ' + fixedPct.toFixed(0) + '% (' + fmtWon(fixedSpend) + ')를 차지해요.');
      else if (fixedPlan.count > 0) insights.push('고정 지출 ' + fixedPlan.count + '건(' + fmtWon(fixedPlan.total) + ')이 등록돼 있지만 이 달엔 아직 반영되지 않았어요.');
      else insights.push('고정 지출을 등록하면 고정비 비중을 함께 보여드려요.');
    }
    if (savingsDelta > 0) insights.push(walletName('savings') + ' 지갑은 이 달 +' + fmtWon(savingsDelta) + ' 늘었어요 (현재 ' + fmtWon(balances.savings) + ').');
    else if (savingsDelta < 0) insights.push(walletName('savings') + ' 지갑은 이 달 ' + fmtWon(savingsDelta) + ' 줄었어요 (현재 ' + fmtWon(balances.savings) + ').');
    else if (list.length) insights.push(walletName('savings') + ' 지갑은 이 달 변동이 없어요' + (balances.savings ? ' (현재 ' + fmtWon(balances.savings) + ')' : '') + '.');

    return {
      ym: ym, label: ymLabel(ym), prevYm: prevYm, prevLabel: ymLabel(prevYm),
      monthState: monthState, elapsedDays: elapsedDays, daysInMonth: dim,
      spend: spend, prevSpend: prevSpend, diff: diff, diffPct: diffPct,
      income: income, prevIncome: prevIncome, net: net, prevNet: prevNet,
      budget: budget, budgetSpent: budgetSpent,
      dayAvg: dayAvg, projected: projected,
      largest: largest,
      fixedSpend: fixedSpend, variableSpend: variableSpend, fixedPct: fixedPct, fixedPlan: fixedPlan,
      topCategory: br.items.length ? br.items[0] : null,
      topByAmount: topByAmount, topByCount: topByCount,
      increased: increased, decreased: decreased,
      trend: trend, trendMax: trendMax,
      savingsDelta: savingsDelta, savingsBalance: balances.savings,
      insights: insights
    };
  }

  function projectedNote(r) {
    if (r.monthState === 'current') return '이번 달 ' + r.elapsedDays + '일 지출 기준 추정';
    if (r.monthState === 'past') return '이미 끝난 달 · 실제 지출';
    return '아직 오지 않은 달이에요';
  }

  function reportHtml(r) {
    if (!r) r = buildReport(ui.ym, { excludeTransfer: ui.statsExcludeTransfer, excludeBudget: ui.statsExcludeBudget, now: new Date() });

    const insightHtml = '<section class="card report-card insight-card">' +
      '<div class="card-title-row"><h2 class="card-title">한눈에 리포트</h2><button type="button" class="btn ghost small" data-action="copy-report">요약 복사</button></div>' +
      '<ul class="insight-list">' + r.insights.map(function (line) { return '<li>' + esc(line) + '</li>'; }).join('') + '</ul>' +
      '<p class="help insight-foot">' + esc(r.label) + ' · 이체 제외와 예산 제외 항목 설정이 반영됐어요.</p>' +
      '</section>';

    let compareDelta;
    let compareCls = 'flat';
    if (r.prevSpend > 0) {
      if (r.diff > 0) { compareCls = 'up'; compareDelta = '▲ ' + fmtWon(Math.abs(r.diff)) + ' (' + Math.abs(r.diffPct).toFixed(1) + '% 증가)'; }
      else if (r.diff < 0) { compareCls = 'down'; compareDelta = '▼ ' + fmtWon(Math.abs(r.diff)) + ' (' + Math.abs(r.diffPct).toFixed(1) + '% 감소)'; }
      else { compareCls = 'flat'; compareDelta = '지난달과 같은 금액을 썼어요'; }
    } else if (r.prevSpend === 0 && r.spend === 0) {
      compareDelta = '두 달 모두 지출 기록이 없어요';
    } else {
      compareDelta = '지난달 지출이 없어 증감률을 계산할 수 없어요';
    }
    const compareHtml = '<section class="card report-card">' +
      '<h2 class="card-title">전월 대비</h2>' +
      '<div class="compare-row">' +
        '<div class="compare-col"><span>' + esc(r.prevLabel) + '</span><b>' + fmtWon(r.prevSpend) + '</b></div>' +
        '<span class="compare-arrow">→</span>' +
        '<div class="compare-col cur"><span>' + esc(r.label) + '</span><b>' + fmtWon(r.spend) + '</b></div>' +
      '</div>' +
      '<div class="compare-delta ' + compareCls + '">' + esc(compareDelta) + '</div>' +
      '<div class="compare-grid">' +
        '<div><span>수입</span><b class="plus">' + fmtWon(r.income) + '</b><small>전월 ' + fmtWon(r.prevIncome) + '</small></div>' +
        '<div><span>순지출</span><b>' + fmtWon(r.net) + '</b><small>전월 ' + fmtWon(r.prevNet) + '</small></div>' +
      '</div>' +
      '</section>';

    const largestHtml = r.largest
      ? '<div class="largest-box"><span class="largest-label">최대 지출 1건</span>' +
          '<b class="largest-name">' + esc(r.largest.merchant) + '</b>' +
          '<span class="largest-amt">' + fmtWon(r.largest.amount) + '</span>' +
          '<span class="largest-sub">' + esc(dateLabel(r.largest.date) + ' · ' + r.largest.category + ' · ' + walletName(r.largest.wallet)) + '</span></div>'
      : '<div class="largest-box empty-box"><span class="muted small">이 달에는 지출 기록이 없어 최대 지출을 찾을 수 없어요.</span></div>';

    const ratioFixedW = Math.min(100, Math.max(0, r.fixedPct));
    const ratioVarW = 100 - ratioFixedW;
    const ratioBar = (r.fixedSpend + r.variableSpend) > 0
      ? '<div class="ratio-bar"><span class="ratio-fixed" style="width:' + ratioFixedW.toFixed(1) + '%"></span><span class="ratio-var" style="width:' + ratioVarW.toFixed(1) + '%"></span></div>'
      : '<div class="ratio-bar empty"></div>';
    const ratioHint = (r.fixedSpend === 0 && r.fixedPlan.count > 0)
      ? '<p class="help ratio-hint">고정 지출 ' + r.fixedPlan.count + '건(' + fmtWon(r.fixedPlan.total) + ')이 등록돼 있어요. 홈의 [이번 달 내역에 반영]을 누르면 비율에 잡힙니다.</p>'
      : '';
    const metricsHtml = '<section class="card report-card">' +
      '<h2 class="card-title">핵심 소비 지표</h2>' +
      '<div class="metric-grid">' +
        '<div class="metric"><span>일평균 지출</span><b>' + fmtWon(r.dayAvg) + '</b><small>' + (r.elapsedDays > 0 ? r.elapsedDays + '일 기준' : '아직 기준 일수가 없어요') + '</small></div>' +
        '<div class="metric"><span>월말 예상 지출</span><b>' + (r.projected != null ? fmtWon(r.projected) : '—') + '</b><small>' + esc(projectedNote(r)) + '</small></div>' +
      '</div>' +
      largestHtml +
      '<div class="ratio-block">' +
        '<div class="ratio-head"><span>고정 지출 vs 변동 지출</span><b>' + r.fixedPct.toFixed(0) + '% <small>고정 ' + fmtWon(r.fixedSpend) + '</small></b></div>' +
        ratioBar +
        '<div class="ratio-legend"><span><i class="dot fixed"></i>고정 ' + fmtWon(r.fixedSpend) + '</span><span><i class="dot var"></i>변동 ' + fmtWon(r.variableSpend) + '</span></div>' +
        ratioHint +
      '</div>' +
      '</section>';

    const topList = function (arr, kind) {
      if (!arr.length) return '<div class="empty small-empty"><p>아직 ' + (kind === 'amount' ? '지출한 가맹점이' : '방문한 가맹점이') + ' 없어요.</p></div>';
      return '<ol class="top-list">' + arr.map(function (m, i) {
        return '<li><span class="top-rank">' + (i + 1) + '</span>' +
          '<span class="top-main"><b>' + esc(m.merchant) + '</b><small>' + m.count + '회 · ' + fmtWon(m.amount) + '</small></span></li>';
      }).join('') + '</ol>';
    };
    const merchantsHtml = '<section class="card report-card">' +
      '<h2 class="card-title">가맹점 TOP 3</h2>' +
      '<div class="top-cols">' +
        '<div class="top-col"><h3>많이 쓴 곳</h3>' + topList(r.topByAmount, 'amount') + '</div>' +
        '<div class="top-col"><h3>자주 간 곳</h3>' + topList(r.topByCount, 'count') + '</div>' +
      '</div>' +
      '</section>';

    const deltaList = function (arr, sign) {
      if (!arr.length) return '<p class="muted small delta-empty">' + (sign > 0 ? '지난달보다 늘어난 카테고리가 없어요.' : '지난달보다 줄어든 카테고리가 없어요.') + '</p>';
      return '<ul class="delta-list">' + arr.map(function (d) {
        const meta = CAT_MAP[d.category] || CAT_MAP['기타'];
        return '<li><span class="delta-cat">' + meta.emoji + ' ' + esc(d.category) + '</span>' +
          '<span class="delta-amt ' + (sign > 0 ? 'up' : 'down') + '">' + (d.delta > 0 ? '+' : '-') + fmtWon(Math.abs(d.delta)) + '</span>' +
          '<small class="delta-sub">' + fmtWon(d.prev) + ' → ' + fmtWon(d.cur) + '</small></li>';
      }).join('') + '</ul>';
    };
    const deltaHtml = '<section class="card report-card">' +
      '<h2 class="card-title">카테고리 전월 대비 변동</h2>' +
      '<div class="delta-group"><h3>늘어난 항목 TOP 3</h3>' + deltaList(r.increased, 1) + '</div>' +
      '<div class="delta-group"><h3>줄어든 항목 TOP 3</h3>' + deltaList(r.decreased, -1) + '</div>' +
      '</section>';

    const trendCols = r.trend.map(function (p) {
      const hs = r.trendMax > 0 ? Math.max(p.spend > 0 ? 5 : 1, Math.round((p.spend / r.trendMax) * 100)) : 1;
      const hi = r.trendMax > 0 ? Math.max(p.income > 0 ? 5 : 1, Math.round((p.income / r.trendMax) * 100)) : 1;
      return '<div class="trend-col' + (p.ym === r.ym ? ' cur' : '') + '">' +
        '<span class="trend-val">' + (p.spend ? esc(shortWon(p.spend)) : '0') + '</span>' +
        '<div class="trend-bars">' +
          '<span class="tbar spend" style="height:' + hs + '%"></span>' +
          '<span class="tbar income" style="height:' + hi + '%"></span>' +
        '</div>' +
        '<span class="trend-label">' + esc(p.label) + '</span>' +
        '</div>';
    }).join('');
    const trendHtml = '<section class="card report-card">' +
      '<h2 class="card-title">최근 6개월 지출·수입 추이</h2>' +
      '<div class="trend-legend"><span><i class="dot spend"></i>지출</span><span><i class="dot income"></i>수입</span><span class="muted">막대 위 숫자는 지출 금액</span></div>' +
      '<div class="trend-chart" role="img" aria-label="최근 6개월 지출과 수입 막대 그래프">' + trendCols + '</div>' +
      '</section>';

    return insightHtml + compareHtml + metricsHtml + merchantsHtml + deltaHtml + trendHtml;
  }

  function reportText(ym) {
    const r = buildReport(ym || ui.ym, { excludeTransfer: ui.statsExcludeTransfer, excludeBudget: ui.statsExcludeBudget, now: new Date() });
    const lines = [];
    lines.push('📊 ' + r.label + ' 가계부 리포트');
    lines.push('• 지출 ' + fmtWon(r.spend) + (r.prevSpend > 0
      ? ' (전월 대비 ' + (r.diff >= 0 ? '+' : '-') + fmtWon(Math.abs(r.diff)) + ', ' + (r.diff >= 0 ? '+' : '-') + Math.abs(r.diffPct).toFixed(0) + '%)'
      : ' (전월 지출 없음)'));
    lines.push('• 수입 ' + fmtWon(r.income) + ' · 순지출 ' + fmtWon(r.net));
    if (r.budget > 0) lines.push('• 예산 ' + fmtWon(r.budget) + ' 중 ' + fmtWon(r.budgetSpent) + ' 사용 (' + ((r.budgetSpent / r.budget) * 100).toFixed(0) + '%)');
    if (r.topCategory) lines.push('• 최다 카테고리: ' + r.topCategory.category + ' ' + fmtWon(r.topCategory.amount) + ' (' + r.topCategory.pct.toFixed(0) + '%)');
    lines.push('• 일평균 ' + fmtWon(r.dayAvg) + ' · 월말 예상 ' + (r.projected != null ? fmtWon(r.projected) : '-'));
    if (r.largest) lines.push('• 최대 지출: ' + r.largest.merchant + ' ' + fmtWon(r.largest.amount) + ' (' + dateLabel(r.largest.date) + ')');
    lines.push('• 고정 지출 비중: ' + r.fixedPct.toFixed(0) + '% (고정 ' + fmtWon(r.fixedSpend) + ' / 변동 ' + fmtWon(r.variableSpend) + ')');
    if (r.topByAmount.length) lines.push('• 많이 쓴 곳: ' + r.topByAmount.map(function (m) { return m.merchant + ' ' + fmtWon(m.amount); }).join(', '));
    if (r.topByCount.length) lines.push('• 자주 간 곳: ' + r.topByCount.map(function (m) { return m.merchant + ' ' + m.count + '회'; }).join(', '));
    if (r.increased.length) lines.push('• 늘어난 카테고리: ' + r.increased.map(function (d) { return d.category + ' +' + fmtWon(d.delta); }).join(', '));
    if (r.decreased.length) lines.push('• 줄어든 카테고리: ' + r.decreased.map(function (d) { return d.category + ' ' + fmtWon(d.delta); }).join(', '));
    lines.push('• 최근 6개월 지출: ' + r.trend.map(function (p) { return p.label + ' ' + fmtWon(p.spend); }).join(' · '));
    lines.push('• ' + walletName('savings') + ' 지갑 현재 ' + fmtWon(r.savingsBalance) + ' (이 달 ' + (r.savingsDelta >= 0 ? '+' : '') + fmtWon(r.savingsDelta) + ')');
    return lines.join('\n');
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

    const segHtml = '<div class="seg-tabs" role="tablist" aria-label="통계 보기">' +
      '<button type="button" role="tab" aria-selected="' + (ui.statsMode !== 'report') + '" class="seg-tab' + (ui.statsMode !== 'report' ? ' on' : '') + '" data-action="stats-mode" data-mode="category">카테고리</button>' +
      '<button type="button" role="tab" aria-selected="' + (ui.statsMode === 'report') + '" class="seg-tab' + (ui.statsMode === 'report' ? ' on' : '') + '" data-action="stats-mode" data-mode="report">리포트</button>' +
      '</div>';
    const chipsHtml = '<div class="chip-row">' +
      '<button type="button" class="chip' + (ui.statsExcludeTransfer ? ' on' : '') + '" data-action="toggle-transfer" aria-pressed="' + ui.statsExcludeTransfer + '">' + (ui.statsExcludeTransfer ? '✓ ' : '') + '이체 제외</button>' +
      '<button type="button" class="chip' + (ui.statsExcludeBudget ? ' on' : '') + '" data-action="toggle-budget" aria-pressed="' + ui.statsExcludeBudget + '">' + (ui.statsExcludeBudget ? '✓ ' : '') + '예산 제외 항목 빼기</button>' +
      '</div>';

    if (ui.statsMode === 'report') {
      const rep = buildReport(ym, { excludeTransfer: ui.statsExcludeTransfer, excludeBudget: ui.statsExcludeBudget, now: new Date() });
      return '<div class="view-pad">' +
        monthNavHtml() + segHtml +
        '<section class="card stats-card filter-card">' + chipsHtml +
          '<p class="help filter-note">위 토글은 리포트의 지출·카테고리 계산에도 그대로 적용돼요.</p>' +
        '</section>' +
        reportHtml(rep) +
        '</div>';
    }

    return '<div class="view-pad">' +
      monthNavHtml() + segHtml +
      '<section class="card stats-card">' +
        chipsHtml +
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

  function walletSettingsHtml() {
    const b = walletBalances();
    const rows = WALLET_IDS.map(function (id) {
      const w = state.wallets[id];
      const cur = b[id];
      return '<div class="wallet-edit-row">' +
        '<div class="wallet-edit-head"><span class="wallet-name"><i class="w-dot ' + id + '"></i>' + esc(w.name) + '</span>' +
        '<span class="wallet-cur">현재 <b class="' + (cur < 0 ? 'neg' : '') + '">' + fmtWon(cur) + '</b></span></div>' +
        '<div class="field-row">' +
          '<label class="field"><span class="field-label">지갑 이름</span>' +
            '<input id="walletName-' + id + '" class="input" type="text" maxlength="20" autocomplete="off" data-wallet-field="name" data-wallet="' + id + '" value="' + esc(w.name) + '"></label>' +
          '<label class="field"><span class="field-label">기준 잔액 <small>시작 시점</small></span>' +
            '<input id="walletInit-' + id + '" class="input wallet-num" type="text" inputmode="numeric" autocomplete="off" data-wallet-field="initialBalance" data-wallet="' + id + '" value="' + esc(String(w.initialBalance)) + '"></label>' +
        '</div>' +
      '</div>';
    }).join('');
    return '<section class="card settings-card" id="walletSection">' +
      '<h2 class="card-title">자산 지갑</h2>' +
      '<p class="help">두 지갑의 이름과 기준 잔액을 정하면 거래·이체에 따라 현재 잔액을 자동으로 계산해요. 기준 잔액은 가계부를 시작한 시점의 잔액이에요.</p>' +
      rows +
      '<button type="button" class="btn ghost small full-btn" data-action="open-transfer">⇄ ' + esc(state.wallets.toss.name) + ' ↔ ' + esc(state.wallets.savings.name) + ' 지갑 간 이동</button>' +
      '</section>';
  }

  function fixedSettingsHtml() {
    const ym = currentYm();
    const fs = fixedSummary(ym);
    const items = state.fixedExpenses.map(function (f) {
      const cat = CAT_MAP[f.category] || CAT_MAP['기타'];
      const done = isFixedReflected(f.id, ym);
      return '<li><button type="button" class="fixed-row" data-action="open-fixed-edit" data-id="' + esc(f.id) + '">' +
        '<span class="tx-emoji" style="background:' + cat.color + '1f">' + cat.emoji + '</span>' +
        '<span class="fixed-main"><span class="fixed-name">' + esc(f.name) + '</span>' +
        '<span class="fixed-sub">매달 ' + f.day + '일 · ' + esc(walletName(f.wallet)) + ' · ' + esc(f.category) + (f.memo ? ' · ' + esc(f.memo) : '') + '</span></span>' +
        '<span class="fixed-amt">' + fmtWon(f.amount) + (done ? '<small class="fixed-done">반영됨</small>' : '') + '</span>' +
        '</button></li>';
    }).join('');
    let foot = '';
    if (state.fixedExpenses.length) {
      foot = '<div class="fixed-sum"><span>매달 합계</span><b>' + fmtWon(fs.total) + '</b></div>' +
        (fs.pending
          ? '<button type="button" class="btn primary small full-btn" data-action="reflect-fixed" data-ym="' + ym + '">이번 달 내역에 반영 (' + fs.pending + '건)</button>'
          : '<div class="fixed-all-done">이번 달 고정 지출 ' + fs.count + '건을 모두 반영했어요</div>');
    }
    return '<section class="card settings-card" id="fixedSection">' +
      '<div class="card-title-row"><h2 class="card-title">고정 지출</h2><button type="button" class="btn ghost small" data-action="open-fixed-new">＋ 추가</button></div>' +
      '<p class="help">월세·통신비·구독처럼 매달 나가는 지출을 등록해 두고 [이번 달 내역에 반영]으로 한 번에 기록하세요. 이미 반영한 달은 다시 반영되지 않아요.</p>' +
      (items ? '<ul class="fixed-list">' + items + '</ul>' : '<div class="empty small-empty"><span class="empty-emoji">📅</span><p>등록된 고정 지출이 없어요.</p></div>') +
      foot +
      '</section>';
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

      walletSettingsHtml() +
      fixedSettingsHtml() +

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
        excludeBudget: !!tx.excludeBudget, wallet: normalizeWalletId(tx.wallet)
      };
    }
    opts = opts || {};
    return {
      id: null, date: opts.date || todayStr(), time: hm(new Date()), type: opts.type || 'expense',
      amount: opts.amount ? String(opts.amount) : '', merchant: opts.merchant || '',
      category: opts.category || '기타', memo: '', excludeBudget: false,
      wallet: normalizeWalletId(opts.wallet || 'toss')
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

    const walletSeg = WALLET_IDS.map(function (id) {
      return '<label class="seg-item"><input type="radio" name="editWallet" data-field="wallet" value="' + id + '"' + (normalizeWalletId(d.wallet) === id ? ' checked' : '') + '><span>' + esc(walletName(id)) + '</span></label>';
    }).join('');

    const catOptions = CATS.map(function (c) {
      return '<option value="' + esc(c.id) + '"' + (d.category === c.id ? ' selected' : '') + '>' + c.emoji + ' ' + esc(c.id) + '</option>';
    }).join('');

    const pairTx = tx ? findTransferPair(tx) : null;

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
          '<div class="field"><span class="field-label">지갑</span>' +
            '<div class="type-seg wallet-seg" role="radiogroup" aria-label="지갑">' + walletSeg + '</div></div>' +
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
          (pairTx ? '<p class="raw-hint">지갑 이동은 짝과 함께 기록돼요. 삭제하면 양쪽이 함께 지워져요.</p>' : '') +
          (tx && tx.raw ? '<p class="raw-hint">원문 · ' + esc(tx.raw) + '</p>' : '') +
          '<div class="inline-error" id="editError"' + (m.error ? '' : ' hidden') + '>' + esc(m.error || '') + '</div>' +
          '<div class="sheet-actions edit-actions">' +
            '<div class="edit-left">' + deleteHtml + '</div>' +
            '<button type="submit" class="btn primary">저장</button>' +
          '</div>' +
        '</form>' +
      '</section>';
  }

  function fixedModalHtml() {
    const fm = ui.fixedModal;
    if (!fm) return '';
    const d = fm.draft;
    const editing = fm.mode === 'edit';
    const catOptions = CATS.map(function (c) {
      return '<option value="' + esc(c.id) + '"' + (d.category === c.id ? ' selected' : '') + '>' + c.emoji + ' ' + esc(c.id) + '</option>';
    }).join('');
    const walletSeg = WALLET_IDS.map(function (id) {
      return '<label class="seg-item"><input type="radio" name="fixedWallet" data-fixed-field="wallet" value="' + id + '"' + (normalizeWalletId(d.wallet) === id ? ' checked' : '') + '><span>' + esc(walletName(id)) + '</span></label>';
    }).join('');
    const dayOptions = [];
    for (let dd = 1; dd <= 31; dd++) dayOptions.push('<option value="' + dd + '"' + (Number(d.day) === dd ? ' selected' : '') + '>' + dd + '일</option>');
    let deleteHtml = '';
    if (editing) {
      if (fm.confirmDelete) {
        deleteHtml = '<div class="del-confirm"><span>정말 삭제할까요?</span>' +
          '<button type="button" class="btn ghost small" data-action="cancel-fixed-delete">취소</button>' +
          '<button type="button" class="btn danger small" data-action="do-fixed-delete">삭제</button></div>';
      } else {
        deleteHtml = '<button type="button" class="btn ghost danger-text small" data-action="ask-fixed-delete">삭제</button>';
      }
    }
    return '<div class="sheet-backdrop" data-action="close-sheet"></div>' +
      '<section class="sheet" role="dialog" aria-modal="true" aria-label="' + (editing ? '고정 지출 수정' : '고정 지출 추가') + '">' +
        '<div class="sheet-handle"></div>' +
        '<div class="sheet-head"><h2>' + (editing ? '고정 지출 수정' : '고정 지출 추가') + '</h2>' +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="닫기">✕</button></div>' +
        '<form id="fixedForm" class="edit-form" novalidate autocomplete="off">' +
          '<label class="field"><span class="field-label">이름</span>' +
            '<input class="input" type="text" data-fixed-field="name" value="' + esc(d.name) + '" placeholder="예: 통신비, 넷플릭스, 월세" maxlength="30"></label>' +
          '<label class="field"><span class="field-label">금액</span>' +
            '<div class="amount-row"><input class="input amount-input" type="text" inputmode="numeric" data-fixed-field="amount" value="' + esc(d.amount) + '" placeholder="0"><span>원</span></div></label>' +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">매달 결제일</span>' +
              '<select class="input select" data-fixed-field="day">' + dayOptions.join('') + '</select></label>' +
            '<label class="field"><span class="field-label">카테고리</span>' +
              '<select class="input select" data-fixed-field="category">' + catOptions + '</select></label>' +
          '</div>' +
          '<div class="field"><span class="field-label">출금 지갑</span>' +
            '<div class="type-seg wallet-seg" role="radiogroup" aria-label="출금 지갑">' + walletSeg + '</div></div>' +
          '<label class="field"><span class="field-label">메모 <small>선택</small></span>' +
            '<input class="input" type="text" data-fixed-field="memo" value="' + esc(d.memo) + '" placeholder="메모를 남겨 보세요" maxlength="100"></label>' +
          '<div class="inline-error" id="fixedError"' + (fm.error ? '' : ' hidden') + '>' + esc(fm.error || '') + '</div>' +
          '<div class="sheet-actions edit-actions">' +
            '<div class="edit-left">' + deleteHtml + '</div>' +
            '<button type="submit" class="btn primary">저장</button>' +
          '</div>' +
        '</form>' +
      '</section>';
  }

  function transferSheetHtml() {
    const tr = ui.transfer;
    if (!tr) return '';
    const from = normalizeWalletId(tr.from);
    const to = normalizeWalletId(tr.to);
    return '<div class="sheet-backdrop" data-action="close-sheet"></div>' +
      '<section class="sheet" role="dialog" aria-modal="true" aria-label="지갑 간 이동">' +
        '<div class="sheet-handle"></div>' +
        '<div class="sheet-head"><h2>지갑 간 이동</h2>' +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="닫기">✕</button></div>' +
        '<p class="help">지갑끼리 돈을 옮겨요. 통계의 ‘이체 제외’에 걸려 지출로 잡히지 않아요.</p>' +
        '<form id="transferForm" class="edit-form" novalidate autocomplete="off">' +
          '<div class="transfer-route">' +
            '<div class="route-box"><span class="field-label">보내는 지갑</span><b><i class="w-dot ' + from + '"></i>' + esc(walletName(from)) + '</b></div>' +
            '<button type="button" class="icon-btn swap-btn" data-action="swap-transfer" aria-label="방향 바꾸기">⇄</button>' +
            '<div class="route-box"><span class="field-label">받는 지갑</span><b><i class="w-dot ' + to + '"></i>' + esc(walletName(to)) + '</b></div>' +
          '</div>' +
          '<label class="field"><span class="field-label">금액</span>' +
            '<div class="amount-row"><input class="input amount-input" type="text" inputmode="numeric" data-transfer-field="amount" value="' + esc(tr.amount) + '" placeholder="0"><span>원</span></div></label>' +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">날짜</span>' +
              '<input class="input" type="date" data-transfer-field="date" value="' + esc(tr.date) + '"></label>' +
            '<label class="field"><span class="field-label">메모 <small>선택</small></span>' +
              '<input class="input" type="text" data-transfer-field="memo" value="' + esc(tr.memo) + '" placeholder="예: 청약 저축"></label>' +
          '</div>' +
          '<div class="inline-error" id="transferError"' + (tr.error ? '' : ' hidden') + '>' + esc(tr.error || '') + '</div>' +
          '<div class="sheet-actions">' +
            '<button type="button" class="btn ghost" data-action="close-sheet">취소</button>' +
            '<button type="submit" class="btn primary">이동</button>' +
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
    root.innerHTML = (ui.sheet === 'paste') ? pasteSheetHtml()
      : (ui.sheet === 'fixed') ? fixedModalHtml()
      : (ui.sheet === 'transfer') ? transferSheetHtml()
      : editSheetHtml();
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
      wallet: normalizeWalletId(opts.wallet),
      synced: false,
      source: opts.source || 'quick'
    };
    // '청약' 문구가 든 출금이면 토스 출금 + 청약 입금 짝으로 저장한다.
    const pair = savingsPairFor(tx, state.transactions);
    if (pair) {
      const saved = pushSavingsPair(pair, opts.source || 'quick');
      return saved.out;
    }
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
    const keepSpecial = isSpecialSpendCat(category);
    if ((type === 'transfer_out' || type === 'transfer_in') && !keepSpecial) category = '이체';
    if (type === 'income' && !keepSpecial) category = '수입';
    const time = /^\d{2}:\d{2}/.test(String(d.time || '')) ? String(d.time).slice(0, 5) : hm(new Date());
    const merchant = String(d.merchant || '').trim().slice(0, 60);
    const memo = String(d.memo || '').trim().slice(0, 200);
    const wallet = normalizeWalletId(d.wallet);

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
      tx.wallet = wallet;
      saveState();
      queueUpdate(tx);
      toast('내역을 수정했어요');
    } else {
      const tx = {
        id: uid(), date: d.date, time: time, type: type, amount: amount,
        merchant: merchant, category: category, memo: memo, raw: '',
        createdAt: Date.now(), excludeBudget: !!d.excludeBudget, wallet: wallet, synced: false, source: 'manual'
      };
      // 직접 입력에 '청약' 문구가 있으면 토스 출금 + 청약 입금 짝으로 저장한다.
      const pair = savingsPairFor(tx, state.transactions);
      if (pair) {
        pushSavingsPair(pair, 'manual');
        toast('청약 저축으로 기록했어요 · 토스 → 청약');
      } else {
        state.transactions.push(tx);
        saveState();
        queueAdd(tx);
        toast('내역을 추가했어요');
      }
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
    const pair = findTransferPair(tx);
    const removeOne = function (t) {
      const i = state.transactions.indexOf(t);
      if (i >= 0) state.transactions.splice(i, 1);
      queueDelete(t);
    };
    removeOne(tx);
    if (pair) removeOne(pair);
    saveState();
    ui.sheet = null;
    ui.modal = null;
    renderSheet();
    renderCurrentView();
    toast(pair ? '지갑 이동 내역 2건을 함께 삭제했어요' : '내역을 삭제했어요');
  }

  function syncFixedDraftFromDom() {
    if (!HAS_DOM || !ui.fixedModal) return;
    const form = document.getElementById('fixedForm');
    if (!form) return;
    const fields = form.querySelectorAll('[data-fixed-field]');
    for (let i = 0; i < fields.length; i++) {
      const el = fields[i];
      const key = el.getAttribute('data-fixed-field');
      if (!key) continue;
      if (el.type === 'radio') { if (el.checked) ui.fixedModal.draft[key] = el.value; }
      else ui.fixedModal.draft[key] = el.value;
    }
  }

  function syncTransferDraftFromDom() {
    if (!HAS_DOM || !ui.transfer) return;
    const form = document.getElementById('transferForm');
    if (!form) return;
    const fields = form.querySelectorAll('[data-transfer-field]');
    for (let i = 0; i < fields.length; i++) {
      const el = fields[i];
      const key = el.getAttribute('data-transfer-field');
      if (key) ui.transfer[key] = el.value;
    }
  }

  function openFixedModal(id) {
    const existing = id ? state.fixedExpenses.filter(function (f) { return f.id === id; })[0] : null;
    if (id && !existing) { toast('고정 지출을 찾을 수 없어요'); return; }
    ui.sheet = 'fixed';
    ui.modal = null;
    ui.transfer = null;
    ui.fixedModal = {
      mode: existing ? 'edit' : 'new',
      id: id || null,
      draft: existing
        ? { name: existing.name, amount: String(existing.amount), day: String(existing.day), category: existing.category, wallet: existing.wallet, memo: existing.memo || '' }
        : { name: '', amount: '', day: String(new Date().getDate()), category: '기타', wallet: 'toss', memo: '' },
      confirmDelete: false,
      error: ''
    };
    renderSheet();
    if (HAS_DOM) setTimeout(function () {
      const el = document.querySelector('#fixedForm [data-fixed-field="name"]');
      if (el) el.focus();
    }, 60);
  }

  function saveFixedFromForm() {
    const fm = ui.fixedModal;
    if (!fm) return;
    syncFixedDraftFromDom();
    const d = fm.draft;
    const name = String(d.name || '').trim().slice(0, 30);
    if (!name) { fm.error = '이름을 입력해 주세요. 예: 통신비'; renderSheet(); return; }
    const amount = Math.abs(parseWonNumber(d.amount));
    if (!amount) { fm.error = '금액을 1원 이상 입력해 주세요.'; renderSheet(); return; }
    const day = Math.round(Number(d.day) || 0);
    if (day < 1 || day > 31) { fm.error = '결제일은 1~31일 사이로 골라 주세요.'; renderSheet(); return; }
    const prev = fm.mode === 'edit' ? state.fixedExpenses.filter(function (f) { return f.id === fm.id; })[0] : null;
    const item = normalizeFixed({
      id: fm.mode === 'edit' ? fm.id : fid(),
      name: name, amount: amount, day: day,
      category: CAT_MAP[d.category] ? d.category : '기타',
      wallet: normalizeWalletId(d.wallet),
      memo: d.memo,
      createdAt: prev ? prev.createdAt : Date.now()
    });
    if (fm.mode === 'edit') {
      let replaced = false;
      for (let i = 0; i < state.fixedExpenses.length; i++) {
        if (state.fixedExpenses[i].id === fm.id) { state.fixedExpenses[i] = item; replaced = true; break; }
      }
      if (!replaced) state.fixedExpenses.push(item);
      toast('고정 지출을 수정했어요');
    } else {
      state.fixedExpenses.push(item);
      toast('고정 지출을 추가했어요');
    }
    ui.sheet = null;
    ui.fixedModal = null;
    ui.modal = null;
    touchMeta();
    renderSheet();
    renderCurrentView();
  }

  function doFixedDelete() {
    const fm = ui.fixedModal;
    if (!fm || fm.mode !== 'edit') return;
    state.fixedExpenses = state.fixedExpenses.filter(function (f) { return f.id !== fm.id; });
    ui.sheet = null;
    ui.fixedModal = null;
    ui.modal = null;
    touchMeta();
    renderSheet();
    renderCurrentView();
    toast('고정 지출을 삭제했어요');
  }

  function openTransferSheet(from, to) {
    const f = normalizeWalletId(from || 'toss');
    const t = normalizeWalletId(to || (f === 'toss' ? 'savings' : 'toss'));
    ui.sheet = 'transfer';
    ui.modal = null;
    ui.fixedModal = null;
    ui.transfer = { from: f, to: t, amount: '', date: todayStr(), memo: '', error: '' };
    renderSheet();
  }

  function saveTransferFromForm() {
    const tr = ui.transfer;
    if (!tr) return;
    syncTransferDraftFromDom();
    const amount = Math.abs(Math.round(Number(String(tr.amount == null ? '' : tr.amount).replace(/[^\d]/g, '')) || 0));
    if (!amount) { tr.error = '옮길 금액을 1원 이상 입력해 주세요.'; renderSheet(); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(tr.date || ''))) { tr.error = '날짜를 선택해 주세요.'; renderSheet(); return; }
    const res = addWalletTransfer({ from: tr.from, to: tr.to, amount: amount, date: tr.date, memo: tr.memo });
    if (!res) { tr.error = '서로 다른 지갑을 골라 주세요.'; renderSheet(); return; }
    const fromId = res.out.wallet;
    const toId = res.inn.wallet;
    ui.sheet = null;
    ui.transfer = null;
    ui.modal = null;
    renderSheet();
    renderCurrentView();
    toast(walletName(fromId) + ' → ' + walletName(toId) + ' ' + fmtWon(amount) + ' 이동했어요');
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
    ui.fixedModal = null;
    ui.transfer = null;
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
    addTransaction(res, { source: 'quick', wallet: ui.quickWallet });
    renderCurrentView();
    const label = res.merchant ? res.merchant + ' ' : '';
    toast((res.category || '기타') + ' · ' + label + signedWon(res));
    // 연달아 입력할 수 있게 입력칸으로 다시 포커스
    setTimeout(function () {
      const qi = document.getElementById('quickInput');
      if (qi) qi.focus();
    }, 40);
  }

  function setQuickWallet(w) {
    ui.quickWallet = normalizeWalletId(w);
    if (!HAS_DOM) { renderCurrentView(); return; }
    const inp = document.getElementById('quickInput');
    const val = inp ? inp.value : '';
    renderCurrentView();
    if (val) {
      const inp2 = document.getElementById('quickInput');
      if (inp2) { inp2.value = val; inp2.focus(); }
    }
  }

  function gotoSection(tab, sectionId) {
    readSettingsInputs();
    ui.tab = tab;
    renderCurrentView();
    if (HAS_DOM) {
      setTimeout(function () {
        const el = document.getElementById(sectionId);
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }, 60);
    }
  }

  function openReport() {
    ui.tab = 'stats';
    ui.statsMode = 'report';
    renderCurrentView();
    if (HAS_DOM && typeof window !== 'undefined' && window.scrollTo) window.scrollTo(0, 0);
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
    ui.statsMode = 'category';
    ui.quickWallet = 'toss';
    ui.fixedModal = null;
    ui.transfer = null;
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
      case 'goto-wallets': gotoSection('settings', 'walletSection'); break;
      case 'goto-fixed': gotoSection('settings', 'fixedSection'); break;
      case 'open-transfer': openTransferSheet(); break;
      case 'swap-transfer': {
        if (!ui.transfer) break;
        syncTransferDraftFromDom();
        const tmp = ui.transfer.from; ui.transfer.from = ui.transfer.to; ui.transfer.to = tmp;
        ui.transfer.error = '';
        renderSheet();
        break;
      }
      case 'stats-mode': ui.statsMode = (el.getAttribute('data-mode') === 'report') ? 'report' : 'category'; renderCurrentView(); break;
      case 'open-report': openReport(); break;
      case 'copy-report': copyText(reportText(ui.ym)); break;
      case 'quick-wallet': setQuickWallet(el.getAttribute('data-wallet')); break;
      case 'reflect-fixed': {
        const y = el.getAttribute('data-ym') || ui.ym || currentYm();
        const res = reflectFixedExpenses(y);
        renderCurrentView();
        if (res.added) toast((y === currentYm() ? '이번 달' : ymLabel(y)) + ' 고정 지출 ' + res.added + '건을 내역에 반영했어요');
        else toast('이미 이 달 고정 지출이 모두 반영돼 있어요');
        break;
      }
      case 'open-fixed-new': openFixedModal(null); break;
      case 'open-fixed-edit': openFixedModal(el.getAttribute('data-id')); break;
      case 'ask-fixed-delete': syncFixedDraftFromDom(); if (ui.fixedModal) { ui.fixedModal.confirmDelete = true; ui.fixedModal.error = ''; renderSheet(); } break;
      case 'cancel-fixed-delete': syncFixedDraftFromDom(); if (ui.fixedModal) { ui.fixedModal.confirmDelete = false; renderSheet(); } break;
      case 'do-fixed-delete': doFixedDelete(); break;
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
    } else if (form.id === 'fixedForm') {
      ev.preventDefault();
      saveFixedFromForm();
    } else if (form.id === 'transferForm') {
      ev.preventDefault();
      saveTransferFromForm();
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
    if (t.getAttribute && t.getAttribute('data-fixed-field') && ui.fixedModal) {
      const key = t.getAttribute('data-fixed-field');
      if (t.type === 'radio') { if (t.checked) ui.fixedModal.draft[key] = t.value; }
      else ui.fixedModal.draft[key] = t.value;
      return;
    }
    if (t.getAttribute && t.getAttribute('data-transfer-field') && ui.transfer) {
      const key2 = t.getAttribute('data-transfer-field');
      ui.transfer[key2] = t.value;
      return;
    }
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
    const wf = t.getAttribute && t.getAttribute('data-wallet-field');
    if (wf) {
      const wid = t.getAttribute('data-wallet');
      if (wf === 'name') {
        const w = updateWallet(wid, { name: t.value });
        if (w) { t.value = w.name; toast('지갑 이름을 ‘' + w.name + '’으로 바꿨어요'); }
      } else if (wf === 'initialBalance') {
        const w = updateWallet(wid, { initialBalance: t.value });
        if (w) toast(w.name + ' 기준 잔액을 ' + fmtWon(w.initialBalance) + '로 저장했어요');
      }
      renderCurrentView();
      return;
    }
    if (t.getAttribute && t.getAttribute('data-fixed-field') && ui.fixedModal) {
      const key = t.getAttribute('data-fixed-field');
      if (t.type === 'radio') { if (t.checked) ui.fixedModal.draft[key] = t.value; }
      else ui.fixedModal.draft[key] = t.value;
      return;
    }
    if (t.getAttribute && t.getAttribute('data-transfer-field') && ui.transfer) {
      const key2 = t.getAttribute('data-transfer-field');
      ui.transfer[key2] = t.value;
      return;
    }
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
      // v2.0
      walletBalances: walletBalances,
      walletDelta: walletDelta,
      updateWallet: updateWallet,
      walletName: walletName,
      normalizeWalletId: normalizeWalletId,
      normalizeFixed: normalizeFixed,
      fixedSummary: fixedSummary,
      reflectFixedExpenses: reflectFixedExpenses,
      isFixedReflected: isFixedReflected,
      fixedTxId: fixedTxId,
      fixedKeyOf: fixedKeyOf,
      fixedDateInMonth: fixedDateInMonth,
      daysInMonth: daysInMonth,
      addWalletTransfer: addWalletTransfer,
      findTransferPair: findTransferPair,
      serializeMeta: serializeMeta,
      normalizeMeta: normalizeMeta,
      assetCardHtml: assetCardHtml,
      fixedCardHtml: fixedCardHtml,
      fixedModalHtml: fixedModalHtml,
      transferSheetHtml: transferSheetHtml,
      openFixedModal: openFixedModal,
      saveFixedFromForm: saveFixedFromForm,
      doFixedDelete: doFixedDelete,
      openTransferSheet: openTransferSheet,
      saveTransferFromForm: saveTransferFromForm,
      buildReport: buildReport,
      reportHtml: reportHtml,
      reportText: reportText,
      ui: ui
    };
  }

  if (HAS_DOM) init();
})();

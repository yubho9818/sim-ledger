/*
 * 심동섭 가계부 — app.js 순수 로직 테스트 (화면/DOM 없이 실행)
 * 실행:  node tests/app_logic.test.js
 * (QuickJS에서는 TossParser 와 window 전역을 준비한 뒤 이 파일을 평가하면 됩니다.)
 */
(function () {
  'use strict';

  if (typeof TossParser === 'undefined') {
    if (typeof require === 'function') {
      require('../parser.js');
      if (typeof window === 'undefined') global.window = global;
      require('../app.js');
    } else {
      throw new Error('parser.js와 app.js를 먼저 불러와 주세요.');
    }
  }

  var L = window.__simLedger;
  if (!L) throw new Error('app.js 초기화 실패: window.__simLedger 가 없습니다.');

  var passed = 0;
  var failed = 0;
  var failures = [];

  function test(name, fn) {
    try { fn(); passed++; console.log('  ✓ ' + name); }
    catch (e) { failed++; failures.push(name + ' → ' + e.message); console.log('  ✗ ' + name + ' → ' + e.message); }
  }
  function eq(actual, expected, label) {
    if (actual !== expected) throw new Error((label || '') + ' expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
  }
  function ok(cond, msg) { if (!cond) throw new Error(msg || 'expected truthy'); }

  function sampleList() {
    var base = 1767230000000;
    return [
      { id: 'a', date: '2027-01-02', time: '09:00', type: 'expense', amount: 12500, merchant: '스타벅스', category: '카페·간식', memo: '', raw: '', createdAt: base, excludeBudget: false },
      { id: 'b', date: '2027-01-02', time: '10:00', type: 'refund', amount: 8900, merchant: '스타벅스', category: '카페·간식', memo: '', raw: '', createdAt: base + 1, excludeBudget: false },
      { id: 'c', date: '2027-01-03', time: '12:00', type: 'expense', amount: 55000, merchant: '삼성화재', category: '기타', memo: '자동이체', raw: '', createdAt: base + 2, excludeBudget: true },
      { id: 'd', date: '2027-01-04', time: '13:00', type: 'expense', amount: 12000, merchant: '배달의민족', category: '식비', memo: '', raw: '', createdAt: base + 3, excludeBudget: false },
      { id: 'e', date: '2027-01-05', time: '14:00', type: 'income', amount: 50000, merchant: '급여', category: '수입', memo: '', raw: '', createdAt: base + 4, excludeBudget: false },
      { id: 'f', date: '2027-01-06', time: '15:00', type: 'transfer_out', amount: 30000, merchant: '홍길동', category: '이체', memo: '', raw: '', createdAt: base + 5, excludeBudget: false },
      { id: 'g', date: '2027-01-07', time: '16:00', type: 'transfer_in', amount: 10000, merchant: '김철수', category: '이체', memo: '', raw: '', createdAt: base + 6, excludeBudget: false },
      { id: 'h', date: '2026-12-31', time: '23:00', type: 'expense', amount: 9000, merchant: 'GS25', category: '편의점·마트', memo: '', raw: '', createdAt: base + 7, excludeBudget: false }
    ];
  }

  console.log('\n[1] 월 합계 계산');
  test('01 computeTotals — 지출·취소·수입·이체·예산제외 구분', function () {
    var list = sampleList().filter(function (t) { return t.date.slice(0, 7) === '2027-01'; });
    var r = L.computeTotals(list);
    eq(r.spend, 12500 - 8900 + 55000 + 12000, 'spend');        // 70600
    eq(r.budgetSpend, 12500 - 8900 + 12000, 'budgetSpend');    // 15600
    eq(r.income, 50000, 'income');
    eq(r.net, 20600, 'net');
    eq(r.refund, 8900, 'refund');
    eq(r.transferOut, 30000, 'transferOut');
    eq(r.transferIn, 10000, 'transferIn');
    eq(r.count, 7, 'count');
  });
  test('02 monthTx 는 해당 월만 고른다', function () {
    L.setStateForTest({ transactions: sampleList() });
    eq(L.monthTx('2027-01').length, 7, '2027-01');
    eq(L.monthTx('2026-12').length, 1, '2026-12');
    eq(L.monthTx('2027-02').length, 0, '2027-02');
  });

  console.log('\n[2] 카테고리별 지출 집계 (통계)');
  var jan = sampleList().filter(function (t) { return t.date.slice(0, 7) === '2027-01'; });
  test('03 기본: 이체·예산제외·수입 빼고 취소는 차감', function () {
    var br = L.categoryBreakdown(jan, { excludeTransfer: true, excludeBudget: true });
    eq(br.total, 15600, 'total');
    eq(br.items.length, 2, 'items');
    eq(br.items[0].category, '식비', 'top category');
    eq(br.items[0].amount, 12000, '식비 amount');
    eq(br.items[1].category, '카페·간식', 'second category');
    eq(br.items[1].amount, 3600, '카페 net'); // 12500 - 8900
    eq(Math.round(br.items[0].pct), 77, '식비 pct');
  });
  test('04 예산 제외 항목 포함', function () {
    var br = L.categoryBreakdown(jan, { excludeTransfer: true, excludeBudget: false });
    eq(br.total, 70600, 'total');
    eq(br.items.length, 3, 'items');
    eq(br.items[0].category, '기타', 'top');
    eq(br.items[0].amount, 55000, '기타 amount');
  });
  test('05 이체 포함 (보냄 − 받음 = 순유출)', function () {
    var br = L.categoryBreakdown(jan, { excludeTransfer: false, excludeBudget: true });
    eq(br.total, 35600, 'total'); // 15600 + (30000 - 10000)
    eq(br.items[0].category, '이체', 'top');
    eq(br.items[0].amount, 20000, '이체 net');
  });
  test('06 둘 다 포함', function () {
    var br = L.categoryBreakdown(jan, { excludeTransfer: false, excludeBudget: false });
    eq(br.total, 90600, 'total'); // 70600 + 20000
  });

  console.log('\n[3] 날짜 · 금액 포맷');
  test('07 shiftYm 월 이동', function () {
    eq(L.shiftYm('2027-01', -1), '2026-12', 'prev');
    eq(L.shiftYm('2026-12', 1), '2027-01', 'next');
    eq(L.shiftYm('2027-01', 12), '2028-01', 'year');
    eq(L.shiftYm('2027-01', -13), '2025-12', 'prev year');
  });
  test('08 shortWon 달력 표기', function () {
    eq(L.shortWon(12500), '1.3만', '12500');
    eq(L.shortWon(8900), '8,900', '8900');
    eq(L.shortWon(125000), '13만', '125000');
    eq(L.shortWon(125000000), '1.3억', '125000000');
    eq(L.shortWon(-8900), '-8,900', 'negative');
  });
  test('09 compactWon 도넛 가운데 표기', function () {
    eq(L.compactWon(125000), '12.5만원', '125000');
    eq(L.compactWon(120), '120원', '120');
    eq(L.compactWon(250000000), '2.5억원', 'big');
  });

  console.log('\n[4] 거래 정규화 · 직렬화');
  test('10 normalizeTx — 문자열 금액/불리언/날짜 보정', function () {
    var t = L.normalizeTx({ id: 'x', date: '2027-01-01', time: '9:05', type: 'unknown', amount: '12,500원', merchant: 123, category: '없는카테고리', excludeBudget: 'TRUE', createdAt: '2027-01-01T00:00:00Z' });
    eq(t.type, 'expense', 'type fallback');
    eq(t.amount, 12500, 'amount');
    eq(t.merchant, '123', 'merchant string');
    eq(t.category, '기타', 'category fallback');
    eq(t.excludeBudget, true, 'excludeBudget');
    ok(typeof t.createdAt === 'number' && t.createdAt > 0, 'createdAt number');
    eq(t.time, '09:05', 'time padded');
  });
  test('11 normalizeTx — 금액 0/없음은 버린다', function () {
    eq(L.normalizeTx({ type: 'expense', amount: 0 }), null, 'zero');
    eq(L.normalizeTx(null), null, 'null');
  });
  test('12 serializeTx — 로컬 전용 필드 제외', function () {
    var tx = { id: 'i1', date: '2027-01-01', time: '10:00', type: 'expense', amount: 4500, merchant: '커피', category: '카페·간식', memo: '', raw: '커피 4500', createdAt: 1767230000000, excludeBudget: false, synced: true, source: 'quick' };
    var s = L.serializeTx(tx);
    eq(s.synced, undefined, 'synced removed');
    eq(s.source, undefined, 'source removed');
    eq(s.amount, 4500, 'amount');
    eq(s.createdAt, 1767230000000, 'createdAt');
    eq(s.wallet, 'toss', 'wallet default toss');
    eq(Object.keys(s).length, 12, 'fields');
  });

  console.log('\n[5] CSV 내보내기');
  test('13 buildCsv — BOM·헤더·따옴표 이스케이프', function () {
    var csv = L.buildCsv(sampleList());
    ok(csv.charCodeAt(0) === 0xFEFF, 'BOM');
    var lines = csv.slice(1).split('\r\n');
    eq(lines.length, 9, 'header + 8 rows');
    ok(lines[0].indexOf('"날짜","시간","유형","금액"') === 0, 'header');
    ok(lines[1].indexOf('"2027-01-07"') === 0, 'sorted desc first row is latest');
    var tricky = L.buildCsv([{ id: 'q', date: '2027-01-01', time: '10:00', type: 'expense', amount: 1000, merchant: '스타벅스 "리저브"', category: '카페·간식', memo: 'a,b', raw: 'x', createdAt: 1, excludeBudget: false }]);
    ok(tricky.indexOf('"스타벅스 ""리저브"""') !== -1, 'quote escaped');
    ok(tricky.indexOf('"a,b"') !== -1, 'comma inside quotes');
  });

  console.log('\n[6] 파싱 → 거래 생성 파이프라인');
  test('14 addTransaction — 파싱 결과가 거래 레코드로 저장', function () {
    L.setStateForTest(null);
    var parsed = TossParser.parseNotification('[토스뱅크] 12,500원 결제 · 스타벅스');
    var tx = L.addTransaction(parsed, { source: 'paste' });
    var st = L.getState();
    eq(st.transactions.length, 1, 'count');
    eq(tx.type, 'expense', 'type');
    eq(tx.amount, 12500, 'amount');
    eq(tx.category, '카페·간식', 'category');
    eq(tx.source, 'paste', 'source');
    eq(tx.synced, false, 'synced');
    ok(/^tx_/.test(tx.id), 'id');
    ok(/^\d{4}-\d{2}-\d{2}$/.test(tx.date), 'date');
    ok(/^\d{2}:\d{2}$/.test(tx.time), 'time');
  });
  test('15 방금 만든 거래는 중복으로 잡힌다', function () {
    var st = L.getState();
    var parsed = TossParser.parseNotification('[토스뱅크] 12,500원 결제 · 스타벅스');
    eq(TossParser.isDuplicate(st.transactions, parsed, Date.now(), 120000), true, 'duplicate');
    eq(TossParser.isDuplicate(st.transactions, parsed, Date.now() + 130000, 120000), false, 'later ok');
  });
  test('16 sortTxDesc — 날짜·시간 내림차순', function () {
    var sorted = L.sortTxDesc(sampleList());
    eq(sorted[0].id, 'g', 'first');
    eq(sorted[sorted.length - 1].id, 'h', 'last');
  });

  console.log('\n[7] 붙여넣기 · 모달 저장/삭제 · 초기화 (DOM 없이 로직만)');
  test('17 addPasted — 여러 줄 중 유효한 것만 기록하고 무시/중복은 건너뜀', function () {
    L.setStateForTest(null);
    var ui = L.ui;
    ui.pasteText = '[토스뱅크] 12,500원 결제 · 스타벅스\n홍길동님에게 30,000원 보냈어요\n토스페이 5% 할인 이벤트\n안녕하세요';
    ui.sheet = 'paste';
    L.addPasted();
    var st = L.getState();
    eq(st.transactions.length, 2, 'added 2');
    eq(st.transactions[0].type, 'expense', 'first type');
    eq(st.transactions[1].type, 'transfer_out', 'second type');
    eq(st.transactions[0].source, 'paste', 'source');
    eq(ui.sheet, null, 'sheet closed');
    eq(ui.pasteText, '', 'paste text cleared');
  });
  test('18 addPasted — 같은 붙여넣기 반복은 2분 중복으로 건너뜀', function () {
    var ui = L.ui;
    ui.pasteText = '[토스뱅크] 12,500원 결제 · 스타벅스\n홍길동님에게 30,000원 보냈어요';
    ui.sheet = 'paste';
    L.addPasted();
    eq(L.getState().transactions.length, 2, 'still 2');
  });
  test('19 saveEditFromForm — 새 내역 추가 (금액 콤마·예산제외 포함)', function () {
    L.setStateForTest(null);
    L.openEditModal(null, { date: '2027-01-10' });
    var d = L.ui.modal.draft;
    d.type = 'expense'; d.amount = '12,500원'; d.merchant = '메가커피'; d.category = '카페·간식';
    d.date = '2027-01-10'; d.time = '09:05'; d.memo = '아침'; d.excludeBudget = true;
    L.saveEditFromForm();
    var st = L.getState();
    eq(st.transactions.length, 1, 'one tx');
    var tx = st.transactions[0];
    eq(tx.amount, 12500, 'amount');
    eq(tx.merchant, '메가커피', 'merchant');
    eq(tx.category, '카페·간식', 'category');
    eq(tx.date, '2027-01-10', 'date');
    eq(tx.time, '09:05', 'time');
    eq(tx.memo, '아침', 'memo');
    eq(tx.excludeBudget, true, 'excludeBudget');
    eq(tx.source, 'manual', 'source');
    eq(L.ui.sheet, null, 'sheet closed');
  });
  test('20 saveEditFromForm — 금액 0이면 저장하지 않고 오류 표시', function () {
    L.openEditModal(null, { date: '2027-01-10' });
    L.ui.modal.draft.amount = '0';
    L.saveEditFromForm();
    ok(L.ui.modal.error.indexOf('금액') !== -1, 'error message');
    eq(L.getState().transactions.length, 1, 'unchanged');
    L.closeSheet();
  });
  test('21 saveEditFromForm — 수정, 유형이 수입이면 카테고리도 수입으로', function () {
    var id = L.getState().transactions[0].id;
    L.openEditModal(id);
    L.ui.modal.draft.amount = '9,000';
    L.ui.modal.draft.memo = '수정됨';
    L.ui.modal.draft.excludeBudget = false;
    L.saveEditFromForm();
    var tx = L.getState().transactions[0];
    eq(tx.amount, 9000, 'amount');
    eq(tx.memo, '수정됨', 'memo');
    eq(tx.excludeBudget, false, 'excludeBudget');
    L.openEditModal(id);
    L.ui.modal.draft.type = 'income';
    L.ui.modal.draft.category = '식비';
    L.saveEditFromForm();
    eq(L.getState().transactions[0].type, 'income', 'type');
    eq(L.getState().transactions[0].category, '수입', 'category forced');
  });
  test('22 doDelete — 내역 삭제', function () {
    var id = L.getState().transactions[0].id;
    L.openEditModal(id);
    L.doDelete();
    eq(L.getState().transactions.length, 0, 'empty');
    eq(L.ui.sheet, null, 'closed');
  });
  test('23 doReset — 이 기기의 내역·설정·지갑·고정 지출 모두 초기화', function () {
    L.setStateForTest({
      transactions: [{ id: 'z', date: '2027-01-01', type: 'expense', amount: 5000, merchant: 'x', category: '기타', createdAt: 1 }],
      settings: { webhookUrl: 'https://example.com/exec', token: 't', budget: 300000 },
      wallets: { toss: { name: '토스뱅크', initialBalance: 100000 }, savings: { name: '청약통장', initialBalance: 500000 } },
      fixedExpenses: [{ id: 'fx1', name: '통신비', amount: 39000, day: 15, category: '기타', wallet: 'toss' }],
      metaUpdatedAt: 123,
      lastSyncAt: 123
    });
    L.doReset();
    var st = L.getState();
    eq(st.transactions.length, 0, 'transactions cleared');
    eq(st.settings.webhookUrl, '', 'url cleared');
    eq(st.settings.budget, 0, 'budget cleared');
    eq(st.wallets.toss.name, '토스', 'toss wallet reset');
    eq(st.wallets.toss.initialBalance, 0, 'toss balance reset');
    eq(st.wallets.savings.name, '청약', 'savings wallet reset');
    eq(st.wallets.savings.initialBalance, 0, 'savings balance reset');
    eq(st.fixedExpenses.length, 0, 'fixed expenses cleared');
    eq(st.metaUpdatedAt, 0, 'meta cleared');
    eq(st.lastSyncAt, 0, 'lastSyncAt cleared');
  });

  console.log('\n[8] 화면 HTML 생성기 (문자열)');
  L.setStateForTest({ transactions: sampleList(), settings: { webhookUrl: '', token: '', budget: 100000 } });
  L.ui.ym = '2027-01';
  L.ui.selectedDate = '2027-01-02';
  L.ui.tab = 'home';
  test('24 homeHtml — 지출·수입·예산 진행률·최근 내역', function () {
    var h = L.homeHtml();
    ok(h.indexOf('70,600원') !== -1, 'spend 70,600');
    ok(h.indexOf('50,000원') !== -1, 'income 50,000');
    ok(h.indexOf('15,600원</strong>') !== -1 && h.indexOf('/ 100,000원') !== -1, 'budget spent (excludeBudget 제외)');
    ok(h.indexOf('16% 사용') !== -1, 'budget pct 16%');
    ok(h.indexOf('스타벅스') !== -1, 'recent item');
    ok(h.indexOf('id="quickForm"') !== -1, 'quick form');
    ok(h.indexOf('토스 알림 붙여넣기') !== -1, 'paste button');
    ok(h.indexOf('총 자산') !== -1 && h.indexOf('토스') !== -1 && h.indexOf('청약') !== -1, 'asset card with two wallets');
    ok(h.indexOf('고정 지출') !== -1, 'fixed card');
    ok(h.indexOf('리포트 보기') !== -1, 'report link');
  });
  test('25 calendarHtml — 날짜별 합계와 선택일 패널', function () {
    var h = L.calendarHtml();
    ok(h.indexOf('cal-day') !== -1, 'cells');
    ok(h.indexOf('1월 2일 (토)') !== -1, 'selected day label');
    ok(h.indexOf('스타벅스') !== -1, 'day list item');
    ok(h.indexOf('3,600') !== -1 && h.indexOf('5.5만') !== -1, 'short amounts');
  });
  test('26 statsHtml — 도넛 SVG·범례·토글', function () {
    var h = L.statsHtml();
    ok(h.indexOf('<svg class="donut"') !== -1, 'svg donut');
    ok(h.indexOf('<circle') !== -1, 'segments');
    ok(h.indexOf('식비') !== -1 && h.indexOf('카페·간식') !== -1, 'legend rows');
    ok(h.indexOf('이체 제외') !== -1 && h.indexOf('예산 제외 항목 빼기') !== -1, 'toggles');
    ok(h.indexOf('15,600원') !== -1, 'chart total');
  });
  test('27 settingsHtml — 연결·예산·파서 테스트·가이드·CSV·초기화', function () {
    var h = L.settingsHtml();
    ok(h.indexOf('Google 스프레드시트 연결') !== -1, 'connect');
    ok(h.indexOf('id="setUrl"') !== -1 && h.indexOf('id="setToken"') !== -1 && h.indexOf('id="setBudget"') !== -1, 'inputs');
    ok(h.indexOf('연결 테스트') !== -1 && h.indexOf('지금 동기화') !== -1, 'buttons');
    ok(h.indexOf('토스 알림 파서 테스트') !== -1, 'parser test');
    ok(h.indexOf('id="walletSection"') !== -1 && h.indexOf('자산 지갑') !== -1, 'wallet section');
    ok(h.indexOf('id="walletName-toss"') !== -1 && h.indexOf('id="walletInit-savings"') !== -1, 'wallet name/balance inputs');
    ok(h.indexOf('id="fixedSection"') !== -1 && h.indexOf('고정 지출') !== -1, 'fixed section');
    ok(h.indexOf('data-action="open-fixed-new"') !== -1, 'fixed add button');
    ok(h.indexOf('아이폰 단축어 자동화 설정') !== -1, 'shortcut guide');
    ok(h.indexOf('CSV 내보내기') !== -1 && h.indexOf('전체 초기화') !== -1, 'data');
  });
  test('28 pasteSheetHtml / editSheetHtml — 시트 렌더', function () {
    L.ui.pasteText = '[토스뱅크] 12,500원 결제 · 스타벅스\n이벤트'; 
    var ph = L.pasteSheetHtml();
    ok(ph.indexOf('토스 알림 붙여넣기') !== -1, 'paste title');
    ok(ph.indexOf('무시됨') !== -1, 'ignored preview');
    ok(ph.indexOf('스타벅스') !== -1, 'valid preview');
    var id = L.getState().transactions[0].id;
    L.openEditModal(id);
    var eh = L.editSheetHtml();
    ok(eh.indexOf('내역 수정') !== -1, 'edit title');
    ok(eh.indexOf('id="editForm"') !== -1, 'form');
    ok(eh.indexOf('type="radio"') !== -1, 'type seg');
    ok(eh.indexOf('스타벅스') !== -1, 'merchant value');
    L.closeSheet();
  });
  test('29 parserResultHtml — 정상/무시 결과', function () {
    ok(L.parserResultHtml('토스페이 5% 할인 이벤트').indexOf('무시됨') !== -1, 'ignored');
    ok(L.parserResultHtml('[토스뱅크] 12,500원 결제 · 스타벅스').indexOf('12,500원') !== -1, 'parsed');
    ok(L.parserResultHtml('').indexOf('문구를 입력하면') !== -1, 'hint');
  });
  test('30 렌더된 HTML 어디에도 undefined / NaN 이 없다', function () {
    L.ui.ym = '2027-01'; L.ui.selectedDate = '2027-01-02';
    L.setStateForTest({ transactions: sampleList(), settings: { webhookUrl: '', token: '', budget: 0 } });
    var all = [L.homeHtml(), L.calendarHtml(), L.statsHtml(), L.settingsHtml(), L.parserResultHtml(''), L.pastePreviewHtml('')].join('\n');
    ok(all.indexOf('undefined') === -1, 'no undefined');
    ok(all.indexOf('NaN') === -1, 'no NaN');
    ok(all.indexOf('[object Object]') === -1, 'no object');
  });

  console.log('\n[9] 지갑 2개 (토스 / 청약) · 잔액 계산 · 지갑 간 이동');
  function walletSample() {
    return {
      wallets: {
        toss: { name: '토스', initialBalance: 1000000 },
        savings: { name: '청약', initialBalance: 500000 }
      },
      transactions: [
        { id: 'w1', date: '2027-01-02', time: '10:00', type: 'expense', amount: 10000, merchant: '커피', category: '카페·간식', wallet: 'toss', createdAt: 1 },
        { id: 'w2', date: '2027-01-03', time: '10:00', type: 'expense', amount: 20000, merchant: '편의점', category: '편의점·마트', createdAt: 2 },
        { id: 'w3', date: '2027-01-04', time: '10:00', type: 'income', amount: 50000, merchant: '월급', category: '수입', wallet: 'toss', createdAt: 3 },
        { id: 'w4', date: '2027-01-05', time: '10:00', type: 'refund', amount: 5000, merchant: '커피', category: '카페·간식', wallet: 'toss', createdAt: 4 },
        { id: 'w5', date: '2027-01-06', time: '10:00', type: 'expense', amount: 100000, merchant: '청약 자동이체', category: '기타', wallet: 'savings', createdAt: 5 },
        { id: 'w6', date: '2027-01-07', time: '10:00', type: 'transfer_in', amount: 300000, merchant: '토스에서 이동', category: '이체', wallet: 'savings', createdAt: 6 },
        { id: 'w7', date: '2027-01-08', time: '10:00', type: 'transfer_out', amount: 300000, merchant: '청약으로 이동', category: '이체', wallet: 'toss', createdAt: 7 },
        { id: 'w8', date: '2027-01-09', time: '10:00', type: 'income', amount: 3000, merchant: '이자', category: '수입', wallet: 'savings', createdAt: 8 }
      ]
    };
  }
  test('31 walletBalances — 기준 잔액 + 지갑별 수입/환불/이체 − 지출/출금, wallet 없음은 toss', function () {
    L.setStateForTest(walletSample());
    var b = L.walletBalances();
    // 토스: 1,000,000 -10,000 -20,000 +50,000 +5,000 -300,000 = 725,000
    eq(b.toss, 725000, 'toss balance');
    // 청약: 500,000 -100,000 +300,000 +3,000 = 703,000
    eq(b.savings, 703000, 'savings balance');
    eq(b.total, 1428000, 'total assets');
    var legacy = L.normalizeTx({ id: 'old', date: '2027-01-01', type: 'expense', amount: 1000, merchant: 'x', category: '기타' });
    eq(legacy.wallet, 'toss', 'legacy tx wallet toss');
    eq(L.normalizeTx({ id: 'sv', date: '2027-01-01', type: 'expense', amount: 1000, wallet: ' SAVINGS ' }).wallet, 'savings', 'wallet normalized');
    eq(L.walletDelta(L.getState().transactions, 'savings'), 203000, 'savings delta');
    eq(L.walletDelta(L.getState().transactions, 'toss'), -275000, 'toss delta');
  });
  test('32 updateWallet — 지갑 이름·기준 잔액 수정, 빈 이름은 기본값', function () {
    L.setStateForTest(walletSample());
    var w1 = L.updateWallet('toss', { name: '토스뱅크', initialBalance: '1,000,000' });
    eq(w1.name, '토스뱅크', 'renamed toss');
    eq(w1.initialBalance, 1000000, 'balance parsed with comma');
    var w2 = L.updateWallet('savings', { name: '   ', initialBalance: '-2000' });
    eq(w2.name, '청약', 'blank name falls back');
    eq(w2.initialBalance, -2000, 'negative balance allowed');
    var b = L.walletBalances();
    eq(b.savings, 201000, 'savings balance with negative initial');
    eq(b.total, 926000, 'total');
    var st = L.getState();
    ok(st.metaDirty === true && st.metaUpdatedAt > 0, 'meta dirty touched');
    var meta = L.serializeMeta();
    eq(meta.wallets.toss.name, '토스뱅크', 'serialized name');
    var back = L.normalizeMeta(meta);
    eq(back.wallets.toss.initialBalance, 1000000, 'meta roundtrip');
  });
  test('33 addWalletTransfer — 토스 → 청약 10만원 이체 2건 생성, 총자산 유지·통계 이체 제외와 호환', function () {
    L.setStateForTest(walletSample());
    var before = L.walletBalances();
    var brBefore = L.categoryBreakdown(L.monthTx('2027-01'), { excludeTransfer: true });
    var res = L.addWalletTransfer({ from: 'toss', to: 'savings', amount: '100,000', date: '2027-01-10', memo: '청약 납입' });
    ok(!!res && !!res.out && !!res.inn, 'returns pair');
    var st = L.getState();
    eq(st.transactions.length, 10, 'two tx added');
    eq(res.out.type, 'transfer_out', 'out type');
    eq(res.out.wallet, 'toss', 'out wallet');
    eq(res.out.category, '이체', 'out category');
    eq(res.out.amount, 100000, 'out amount');
    eq(res.out.memo, '청약 납입', 'out memo');
    eq(res.inn.type, 'transfer_in', 'in type');
    eq(res.inn.wallet, 'savings', 'in wallet');
    eq(res.inn.category, '이체', 'in category');
    eq(res.out.createdAt, res.inn.createdAt, 'same createdAt pair marker');
    var after = L.walletBalances();
    eq(after.toss, before.toss - 100000, 'toss decreased');
    eq(after.savings, before.savings + 100000, 'savings increased');
    eq(after.total, before.total, 'total assets unchanged');
    var tot = L.computeTotals(L.monthTx('2027-01'));
    eq(tot.spend, 125000, 'spend unchanged by wallet transfer');
    eq(tot.transferOut, 400000, 'transferOut includes wallet transfer');
    eq(tot.transferIn, 400000, 'transferIn includes wallet transfer');
    var brAfter = L.categoryBreakdown(L.monthTx('2027-01'), { excludeTransfer: true, excludeBudget: true });
    eq(brAfter.total, brBefore.total, '이체 제외 통계 unchanged');
    var brWithTr = L.categoryBreakdown(L.monthTx('2027-01'), { excludeTransfer: false, excludeBudget: true });
    eq(brWithTr.total, brBefore.total, '이체 포함 통계에서도 보냄·받음이 상쇄돼 지갑 이동은 순지출 0');
    ok(!brAfter.items.some(function (it) { return it.category === '이체'; }), '이체 제외 통계에 이체 카테고리 없음');
  });
  test('34 지갑 이동 짝 삭제 — 한쪽을 지우면 양쪽이 함께 지워지고 잔액 복구', function () {
    L.setStateForTest(walletSample());
    var before = L.walletBalances();
    var res = L.addWalletTransfer({ from: 'savings', to: 'toss', amount: 50000, date: '2027-01-11', memo: '빼기' });
    eq(res.out.wallet, 'savings', 'from savings');
    eq(res.inn.wallet, 'toss', 'to toss');
    eq(L.getState().transactions.length, 10, 'added 2');
    var pair = L.findTransferPair(res.out);
    ok(!!pair && pair.id === res.inn.id, 'pair found');
    L.openEditModal(res.out.id);
    L.doDelete();
    eq(L.getState().transactions.length, 8, 'both removed');
    var after = L.walletBalances();
    eq(after.toss, before.toss, 'toss restored');
    eq(after.savings, before.savings, 'savings restored');
    eq(L.addWalletTransfer({ from: 'toss', to: 'toss', amount: 1000 }), null, 'same wallet rejected');
    eq(L.addWalletTransfer({ from: 'toss', to: 'savings', amount: 0 }), null, 'zero amount rejected');
  });
  test('35 saveEditFromForm — 내역 모달에서 지갑 선택·수정', function () {
    L.setStateForTest(null);
    L.openEditModal(null, { date: '2027-01-10' });
    eq(L.ui.modal.draft.wallet, 'toss', 'new tx default wallet toss');
    var d = L.ui.modal.draft;
    d.type = 'expense'; d.amount = '50000'; d.merchant = '청약'; d.category = '기타'; d.wallet = 'savings'; d.date = '2027-01-10'; d.time = '09:00';
    L.saveEditFromForm();
    var tx = L.getState().transactions[0];
    eq(tx.wallet, 'savings', 'saved to savings');
    L.openEditModal(tx.id);
    eq(L.ui.modal.draft.wallet, 'savings', 'draft shows saved wallet');
    L.ui.modal.draft.wallet = 'toss';
    L.saveEditFromForm();
    eq(L.getState().transactions[0].wallet, 'toss', 'wallet changed to toss');
    // 수정 모달 HTML에 지갑 선택 세그먼트가 들어간다
    L.openEditModal(tx.id);
    var eh = L.editSheetHtml();
    ok(eh.indexOf('aria-label="지갑"') !== -1 && eh.indexOf('name="editWallet"') !== -1, 'wallet segment in edit sheet');
    L.closeSheet();
    var parsed = TossParser.parseNotification('[토스뱅크] 3,000원 결제 · 커피');
    var qtx = L.addTransaction(parsed, { source: 'quick', wallet: 'savings' });
    eq(qtx.wallet, 'savings', 'quick transaction wallet option');
  });

  console.log('\n[10] 고정 지출 — 등록·반영·중복 방지');
  test('36 saveFixedFromForm — 고정 지출 추가 (이름/금액/결제일/카테고리/지갑/메모)', function () {
    L.setStateForTest(null);
    L.openFixedModal(null);
    var d = L.ui.fixedModal.draft;
    d.name = '통신비'; d.amount = '39,000원'; d.day = '15'; d.category = '기타'; d.wallet = 'toss'; d.memo = '요금제';
    L.saveFixedFromForm();
    var st = L.getState();
    eq(st.fixedExpenses.length, 1, 'one fixed');
    var f = st.fixedExpenses[0];
    eq(f.name, '통신비', 'name');
    eq(f.amount, 39000, 'amount');
    eq(f.day, 15, 'day');
    eq(f.category, '기타', 'category');
    eq(f.wallet, 'toss', 'wallet');
    eq(f.memo, '요금제', 'memo');
    ok(/^fx_/.test(f.id), 'id');
    eq(L.ui.sheet, null, 'closed');
    ok(st.metaDirty === true && st.metaUpdatedAt > 0, 'meta touched for sync');
  });
  test('37 saveFixedFromForm — 검증 오류(이름 없음/금액 0)면 저장하지 않는다', function () {
    L.openFixedModal(null);
    L.ui.fixedModal.draft.name = '  ';
    L.ui.fixedModal.draft.amount = '1000';
    L.saveFixedFromForm();
    ok(L.ui.fixedModal.error.indexOf('이름') !== -1, 'name error');
    L.ui.fixedModal.draft.name = '넷플릭스';
    L.ui.fixedModal.draft.amount = '0';
    L.saveFixedFromForm();
    ok(L.ui.fixedModal.error.indexOf('금액') !== -1, 'amount error');
    eq(L.getState().fixedExpenses.length, 1, 'not saved');
    L.ui.sheet = null; L.ui.fixedModal = null;
  });
  test('38 고정 지출 수정·삭제 (openFixedModal / doFixedDelete)', function () {
    var id = L.getState().fixedExpenses[0].id;
    L.openFixedModal(id);
    eq(L.ui.fixedModal.mode, 'edit', 'edit mode');
    L.ui.fixedModal.draft.amount = '45000';
    L.ui.fixedModal.draft.wallet = 'savings';
    L.ui.fixedModal.draft.day = '25';
    L.saveFixedFromForm();
    eq(L.getState().fixedExpenses.length, 1, 'still one');
    eq(L.getState().fixedExpenses[0].amount, 45000, 'amount updated');
    eq(L.getState().fixedExpenses[0].wallet, 'savings', 'wallet updated');
    eq(L.getState().fixedExpenses[0].day, 25, 'day updated');
    eq(L.getState().fixedExpenses[0].id, id, 'id kept');
    L.openFixedModal(id);
    L.doFixedDelete();
    eq(L.getState().fixedExpenses.length, 0, 'deleted');
    eq(L.ui.sheet, null, 'closed');
  });
  function fixedSample() {
    return {
      settings: { webhookUrl: '', token: '', budget: 500000 },
      wallets: { toss: { name: '토스', initialBalance: 1000000 }, savings: { name: '청약', initialBalance: 100000 } },
      fixedExpenses: [
        { id: 'fx_phone', name: '통신비', amount: 39000, day: 15, category: '기타', wallet: 'toss', memo: '요금제' },
        { id: 'fx_rent', name: '월세', amount: 300000, day: 31, category: '기타', wallet: 'toss', memo: '' },
        { id: 'fx_save', name: '청약 납입', amount: 100000, day: 5, category: '기타', wallet: 'savings', memo: '' }
      ],
      transactions: []
    };
  }
  test('39 normalizeFixed · 결제일 보정 (31일→그 달 마지막 날)', function () {
    var f = L.normalizeFixed({ name: '월세', amount: '1,200,000원', day: 99, category: '없는카테고리', wallet: 'SAVINGS' });
    eq(f.amount, 1200000, 'amount');
    eq(f.day, 31, 'day clamped 31');
    eq(f.category, '기타', 'category fallback');
    eq(f.wallet, 'savings', 'wallet normalized');
    eq(L.normalizeFixed({ name: '', amount: 1000, day: 1 }), null, 'empty name dropped');
    eq(L.normalizeFixed({ name: 'x', amount: 0, day: 1 }), null, 'zero amount dropped');
    eq(L.daysInMonth('2027-02'), 28, 'feb 2027');
    eq(L.daysInMonth('2028-02'), 29, 'feb 2028 leap');
    eq(L.daysInMonth('2027-01'), 31, 'jan');
    eq(L.fixedDateInMonth({ day: 31 }, '2027-02'), '2027-02-28', 'day 31 → feb 28');
    eq(L.fixedDateInMonth({ day: 31 }, '2028-02'), '2028-02-29', 'day 31 → leap feb 29');
    eq(L.fixedDateInMonth({ day: 15 }, '2027-04'), '2027-04-15', 'normal day');
  });
  test('40 fixedSummary — 반영 전 미반영 건수와 합계', function () {
    L.setStateForTest(fixedSample());
    var fs = L.fixedSummary('2027-02');
    eq(fs.count, 3, 'count');
    eq(fs.total, 439000, 'total');
    eq(fs.reflected, 0, 'reflected');
    eq(fs.pending, 3, 'pending');
    eq(fs.pendingAmount, 439000, 'pending amount');
  });
  test('41 reflectFixedExpenses — 이번 달 내역에 반영, 지갑·카테고리·날짜 반영', function () {
    L.setStateForTest(fixedSample());
    var res = L.reflectFixedExpenses('2027-02');
    eq(res.added, 3, 'added 3');
    eq(res.skipped, 0, 'skipped 0');
    var st = L.getState();
    eq(st.transactions.length, 3, 'three tx');
    var rent = st.transactions.filter(function (t) { return t.id === 'fxref-fx_rent-2027-02'; })[0];
    ok(!!rent, 'rent tx id deterministic');
    eq(rent.date, '2027-02-28', 'day 31 clamped to Feb 28');
    eq(rent.type, 'expense', 'type expense');
    eq(rent.amount, 300000, 'amount');
    eq(rent.merchant, '월세', 'merchant = name');
    eq(rent.category, '기타', 'category');
    eq(rent.wallet, 'toss', 'wallet toss');
    eq(rent.source, 'fixed', 'source fixed');
    eq(rent.raw, '고정지출 2027-02 · 월세', 'raw marker');
    eq(L.fixedKeyOf(rent), 'fx_rent:2027-02', 'fixedKey derived from id');
    var save = st.transactions.filter(function (t) { return t.merchant === '청약 납입'; })[0];
    eq(save.wallet, 'savings', 'savings fixed tx wallet');
    eq(save.date, '2027-02-05', 'day 5');
    eq(save.memo, '', 'memo');
    var phone = st.transactions.filter(function (t) { return t.merchant === '통신비'; })[0];
    eq(phone.date, '2027-02-15', 'day 15');
    eq(phone.memo, '요금제', 'memo carried');
    var fs = L.fixedSummary('2027-02');
    eq(fs.reflected, 3, 'all reflected');
    eq(fs.pending, 0, 'none pending');
    ok(L.isFixedReflected('fx_phone', '2027-02'), 'isFixedReflected true');
    ok(!L.isFixedReflected('fx_phone', '2027-03'), 'other month not reflected');
  });
  test('42 고정 지출 중복 방지 — 같은 달 두 번 반영해도 늘지 않는다', function () {
    var res2 = L.reflectFixedExpenses('2027-02');
    eq(res2.added, 0, 'no new tx');
    eq(res2.skipped, 3, 'all skipped');
    eq(L.getState().transactions.length, 3, 'still 3');
    // 다른 달은 따로 반영된다
    var mar = L.reflectFixedExpenses('2027-03', 'fx_phone');
    eq(mar.added, 1, 'one added in March');
    eq(mar.skipped, 0, 'none skipped');
    eq(L.getState().transactions.length, 4, '4 total');
    var fsMar = L.fixedSummary('2027-03');
    eq(fsMar.reflected, 1, 'March reflected 1');
    eq(fsMar.pending, 2, 'March pending 2');
    var jan = L.reflectFixedExpenses('2027-01');
    eq(jan.added, 3, 'january added 3');
    var janRent = L.getState().transactions.filter(function (t) { return t.id === 'fxref-fx_rent-2027-01'; })[0];
    eq(janRent.date, '2027-01-31', 'jan 31');
  });
  test('43 반영된 고정 지출이 지출 합계·예산 계산에 들어간다', function () {
    var tot = L.computeTotals(L.monthTx('2027-02'));
    eq(tot.spend, 439000, 'Feb spend includes fixed');
    eq(tot.budgetSpend, 439000, 'Feb budget spend includes fixed (not excluded)');
    var janTot = L.computeTotals(L.monthTx('2027-01'));
    eq(janTot.spend, 439000, 'Jan spend = 3 fixed items');
    var marTot = L.computeTotals(L.monthTx('2027-03'));
    eq(marTot.spend, 39000, 'Mar spend = phone only');
  });
  test('44 반영 내역을 삭제하면 다시 반영할 수 있고, 고정 지출을 수정해도 중복되지 않는다', function () {
    L.setStateForTest(fixedSample());
    L.reflectFixedExpenses('2027-02');
    eq(L.getState().transactions.length, 3, '3 reflected');
    // 반영 내역 하나 삭제
    L.openEditModal('fxref-fx_phone-2027-02');
    L.doDelete();
    eq(L.getState().transactions.length, 2, 'deleted one');
    ok(!L.isFixedReflected('fx_phone', '2027-02'), 'no longer reflected');
    var again = L.reflectFixedExpenses('2027-02');
    eq(again.added, 1, 're-reflected');
    eq(again.skipped, 2, 'others skipped');
    // 고정 지출 금액을 바꿔도 그 달은 이미 반영돼 다시 생기지 않는다
    var id = L.getState().fixedExpenses[0].id;
    L.openFixedModal(id);
    L.ui.fixedModal.draft.amount = '50000';
    L.saveFixedFromForm();
    var res3 = L.reflectFixedExpenses('2027-02');
    eq(res3.added, 0, 'no duplicate after edit');
    eq(L.getState().transactions.length, 3, 'still 3');
  });

  console.log('\n[11] 리포트 — 총평·전월 대비·핵심 지표·가맹점·카테고리 증감·6개월 추이');
  function reportSample() {
    return {
      settings: { webhookUrl: '', token: '', budget: 300000 },
      wallets: { toss: { name: '토스', initialBalance: 1000000 }, savings: { name: '청약', initialBalance: 500000 } },
      fixedExpenses: [
        { id: 'fx_phone', name: '통신비', amount: 40000, day: 15, category: '기타', wallet: 'toss', memo: '' },
        { id: 'fx_sub', name: '넷플릭스', amount: 10000, day: 5, category: '문화·구독', wallet: 'toss', memo: '' }
      ],
      transactions: [
        { id: 'r1', date: '2027-01-03', time: '12:00', type: 'expense', amount: 30000, merchant: '배달의민족', category: '식비', wallet: 'toss', createdAt: 1 },
        { id: 'r2', date: '2027-01-04', time: '08:00', type: 'expense', amount: 5000, merchant: '스타벅스', category: '카페·간식', wallet: 'toss', createdAt: 2 },
        { id: 'r3', date: '2027-01-06', time: '09:00', type: 'expense', amount: 5000, merchant: '스타벅스', category: '카페·간식', wallet: 'toss', createdAt: 3 },
        { id: 'r4', date: '2027-01-08', time: '19:00', type: 'expense', amount: 20000, merchant: '배달의민족', category: '식비', wallet: 'toss', createdAt: 4 },
        { id: 'r5', date: '2027-01-10', time: '10:00', type: 'expense', amount: 15000, merchant: '메가커피', category: '카페·간식', wallet: 'toss', createdAt: 5 },
        { id: 'r6', date: '2027-01-12', time: '10:00', type: 'expense', amount: 200000, merchant: '병원', category: '의료·건강', wallet: 'toss', createdAt: 6, excludeBudget: true },
        { id: 'r7', date: '2027-01-05', time: '10:00', type: 'income', amount: 100000, merchant: '월급', category: '수입', wallet: 'toss', createdAt: 7 },
        { id: 'r8', date: '2027-01-09', time: '10:00', type: 'transfer_out', amount: 200000, merchant: '청약으로 이동', category: '이체', wallet: 'toss', raw: '지갑 이동 · 토스 → 청약 200,000원', createdAt: 8 },
        { id: 'r9', date: '2027-01-09', time: '10:00', type: 'transfer_in', amount: 200000, merchant: '토스에서 이동', category: '이체', wallet: 'savings', raw: '지갑 이동 · 토스 → 청약 200,000원', createdAt: 8 },
        { id: 'r10', date: '2027-01-11', time: '10:00', type: 'transfer_out', amount: 30000, merchant: '친구', category: '이체', wallet: 'toss', createdAt: 9 },
        { id: 'fxref-fx_phone-2027-01', date: '2027-01-15', time: '09:00', type: 'expense', amount: 40000, merchant: '통신비', category: '기타', wallet: 'toss', createdAt: 10 },
        { id: 'p1', date: '2026-12-05', time: '10:00', type: 'expense', amount: 30000, merchant: 'GYM', category: '의료·건강', wallet: 'toss', createdAt: 11 },
        { id: 'p2', date: '2026-12-06', time: '10:00', type: 'expense', amount: 25000, merchant: '스타벅스', category: '카페·간식', wallet: 'toss', createdAt: 12 },
        { id: 'p3', date: '2026-12-07', time: '10:00', type: 'expense', amount: 45000, merchant: '롯데마트', category: '편의점·마트', wallet: 'toss', createdAt: 13 },
        { id: 'p4', date: '2026-12-10', time: '10:00', type: 'income', amount: 80000, merchant: '월급', category: '수입', wallet: 'toss', createdAt: 14 },
        { id: 'q1', date: '2026-11-15', time: '10:00', type: 'expense', amount: 60000, merchant: '교통', category: '교통', wallet: 'toss', createdAt: 15 }
      ]
    };
  }
  test('45 buildReport — 전월 대비·일평균·월말 예상·최대 지출·고정/변동 비율', function () {
    L.setStateForTest(reportSample());
    var r = L.buildReport('2027-01', { excludeTransfer: true, excludeBudget: true, now: new Date(2027, 0, 15) });
    eq(r.spend, 115000, 'spend (excludeBudget·transfer)');
    eq(r.prevSpend, 100000, 'prev spend');
    eq(r.diff, 15000, 'diff');
    ok(Math.abs(r.diffPct - 15) < 0.001, 'diff pct 15%');
    eq(r.income, 100000, 'income');
    eq(r.prevIncome, 80000, 'prev income');
    eq(r.net, 15000, 'net');
    eq(r.prevNet, 20000, 'prev net');
    eq(r.monthState, 'current', 'current month');
    eq(r.elapsedDays, 15, 'elapsed days');
    eq(r.daysInMonth, 31, 'days in month');
    eq(r.dayAvg, 7667, 'day avg');
    eq(r.projected, 237667, 'projected month end');
    ok(!!r.largest, 'largest exists');
    eq(r.largest.merchant, '통신비', 'largest merchant');
    eq(r.largest.amount, 40000, 'largest amount');
    eq(r.largest.date, '2027-01-15', 'largest date');
    eq(r.fixedSpend, 40000, 'fixed spend');
    eq(r.variableSpend, 75000, 'variable spend');
    ok(Math.abs(r.fixedPct - (40000 / 115000 * 100)) < 0.001, 'fixed pct');
    eq(r.fixedPlan.count, 2, 'fixed plan count');
    eq(r.fixedPlan.total, 50000, 'fixed plan total');
    eq(r.fixedPlan.pending, 1, 'fixed plan pending');
    eq(r.savingsDelta, 200000, 'savings delta');
    eq(r.savingsBalance, 700000, 'savings balance');
  });
  test('46 buildReport — 가맹점 TOP3·카테고리 증감 TOP3·6개월 추이', function () {
    var r = L.buildReport('2027-01', { excludeTransfer: true, excludeBudget: true, now: new Date(2027, 0, 15) });
    eq(r.topByAmount.length, 3, 'top amount 3');
    eq(r.topByAmount[0].merchant, '배달의민족', 'top spender 1');
    eq(r.topByAmount[0].amount, 50000, 'top spender amount');
    eq(r.topByAmount[0].count, 2, 'top spender count');
    eq(r.topByAmount[1].merchant, '통신비', 'top spender 2');
    eq(r.topByAmount[2].merchant, '메가커피', 'top spender 3');
    eq(r.topByCount.length, 3, 'top count 3');
    eq(r.topByCount[0].merchant, '배달의민족', 'top frequent 1');
    eq(r.topByCount[0].count, 2, 'frequent count');
    eq(r.topByCount[1].merchant, '스타벅스', 'top frequent 2');
    eq(r.topByCount[1].amount, 10000, 'frequent amount');
    eq(r.topByCount[2].merchant, '통신비', 'top frequent 3 (1회·40,000원)');
    eq(r.increased.length, 2, 'two increased');
    eq(r.increased[0].category, '식비', 'increased 1');
    eq(r.increased[0].delta, 50000, 'increased 1 delta');
    eq(r.increased[1].category, '기타', 'increased 2');
    eq(r.increased[1].delta, 40000, 'increased 2 delta');
    eq(r.decreased.length, 2, 'two decreased');
    eq(r.decreased[0].category, '편의점·마트', 'decreased 1');
    eq(r.decreased[0].delta, -45000, 'decreased 1 delta');
    eq(r.decreased[1].category, '의료·건강', 'decreased 2');
    eq(r.decreased[1].delta, -30000, 'decreased 2 delta');
    eq(r.trend.length, 6, 'six months');
    eq(r.trend[0].ym, '2026-08', 'trend start');
    eq(r.trend[3].ym, '2026-11', 'trend 11');
    eq(r.trend[3].spend, 60000, 'nov spend');
    eq(r.trend[4].spend, 100000, 'dec spend');
    eq(r.trend[4].income, 80000, 'dec income');
    eq(r.trend[5].ym, '2027-01', 'trend ends at selected month');
    eq(r.trend[5].label, '1월', 'trend label');
    eq(r.trend[5].spend, 115000, 'jan spend');
    eq(r.trend[5].income, 100000, 'jan income');
    eq(r.trendMax, 115000, 'trend max');
  });
  test('47 자동 총평(인사이트) — 예산·전월·최다 카테고리·고정비·청약 지갑', function () {
    var r = L.buildReport('2027-01', { excludeTransfer: true, excludeBudget: true, now: new Date(2027, 0, 15) });
    var text = r.insights.join('\n');
    ok(text.indexOf('예산 300,000원의 38%를 썼어요. 185,000원 남았어요.') !== -1, 'budget insight: ' + text);
    ok(text.indexOf('지난달보다 15,000원 (15%) 더 썼어요.') !== -1, 'month over month insight');
    ok(text.indexOf('가장 많이 쓴 카테고리는 식비 · 50,000원 (43%)예요.') !== -1, 'top category insight');
    ok(text.indexOf('고정 지출이 전체 지출의 35% (40,000원)를 차지해요.') !== -1, 'fixed ratio insight');
    ok(text.indexOf('청약 지갑은 이 달 +200,000원 늘었어요 (현재 700,000원).') !== -1, 'savings insight');
  });
  test('48 토글 일관성 — 예산 제외 항목/이체 포함 시 리포트 수치도 바뀐다', function () {
    var withBudget = L.buildReport('2027-01', { excludeTransfer: true, excludeBudget: false, now: new Date(2027, 0, 15) });
    eq(withBudget.spend, 315000, 'excludeBudget false → includes 200,000');
    eq(withBudget.variableSpend, 275000, 'variable includes medical');
    eq(withBudget.fixedSpend, 40000, 'fixed same');
    var withTransfer = L.buildReport('2027-01', { excludeTransfer: false, excludeBudget: true, now: new Date(2027, 0, 15) });
    eq(withTransfer.spend, 145000, 'excludeTransfer false → +30,000 transfer out');
    eq(withTransfer.fixedSpend, 40000, 'fixed unchanged');
  });
  test('49 과거/미래 달은 월말 예상 안내를 조정한다', function () {
    L.setStateForTest(reportSample());
    var past = L.buildReport('2026-12', { excludeTransfer: true, excludeBudget: true, now: new Date(2027, 0, 15) });
    eq(past.monthState, 'past', 'past state');
    eq(past.elapsedDays, 31, 'full month days');
    eq(past.dayAvg, 3226, 'dec day avg');
    eq(past.projected, 100000, 'past month projected = actual');
    var future = L.buildReport('2027-02', { excludeTransfer: true, excludeBudget: true, now: new Date(2027, 0, 15) });
    eq(future.monthState, 'future', 'future state');
    eq(future.elapsedDays, 0, 'no elapsed days');
    eq(future.dayAvg, 0, 'day avg 0');
    eq(future.projected, null, 'no projection');
    var htmlFuture = L.reportHtml(future);
    ok(htmlFuture.indexOf('아직 오지 않은 달이에요') !== -1, 'future note');
    var htmlPast = L.reportHtml(past);
    ok(htmlPast.indexOf('이미 끝난 달 · 실제 지출') !== -1, 'past note');
  });
  test('50 데이터가 적거나 없어도 자연스러운 안내 문구를 보여준다', function () {
    L.setStateForTest(null);
    L.ui.ym = '2027-01';
    L.ui.statsMode = 'report';
    L.ui.statsExcludeTransfer = true;
    L.ui.statsExcludeBudget = true;
    var r = L.buildReport('2027-01', { excludeTransfer: true, excludeBudget: true, now: new Date(2027, 0, 15) });
    eq(r.spend, 0, 'zero spend');
    eq(r.prevSpend, 0, 'zero prev');
    eq(r.dayAvg, 0, 'zero avg');
    eq(r.projected, 0, 'zero projected');
    eq(r.largest, null, 'no largest');
    ok(r.insights.length >= 1 && r.insights[0].indexOf('기록이 없어요') !== -1, 'empty insight');
    var h = L.reportHtml(r);
    ok(h.indexOf('두 달 모두 지출 기록이 없어요') !== -1, 'empty compare message');
    ok(h.indexOf('이 달에는 지출 기록이 없어 최대 지출을 찾을 수 없어요.') !== -1, 'empty largest message');
    ok(h.indexOf('아직 지출한 가맹점이 없어요.') !== -1, 'empty merchant message');
    var t = L.reportText('2027-01');
    ok(t.indexOf('가계부 리포트') !== -1, 'text report');
    [h, t].forEach(function (s) {
      ok(s.indexOf('undefined') === -1, 'no undefined');
      ok(s.indexOf('NaN') === -1, 'no NaN');
      ok(s.indexOf('[object Object]') === -1, 'no object');
    });
  });
  test('51 reportHtml · reportText · 통계 탭 리포트 세그먼트', function () {
    L.setStateForTest(reportSample());
    L.ui.ym = '2027-01';
    L.ui.statsExcludeTransfer = true;
    L.ui.statsExcludeBudget = true;
    var r = L.buildReport('2027-01', { excludeTransfer: true, excludeBudget: true, now: new Date(2027, 0, 15) });
    var h = L.reportHtml(r);
    ['한눈에 리포트', '요약 복사', '전월 대비', '핵심 소비 지표', '일평균 지출', '월말 예상 지출', '최대 지출 1건', '고정 지출 vs 변동 지출', '가맹점 TOP 3', '많이 쓴 곳', '자주 간 곳', '카테고리 전월 대비 변동', '늘어난 항목 TOP 3', '줄어든 항목 TOP 3', '최근 6개월 지출·수입 추이', '배달의민족', '스타벅스', '115,000원', '100,000원', '35%'].forEach(function (needle) {
      ok(h.indexOf(needle) !== -1, 'reportHtml missing: ' + needle);
    });
    ok(h.indexOf('data-action="copy-report"') !== -1, 'copy button');
    ok(h.indexOf('trend-chart') !== -1 && h.indexOf('tbar spend') !== -1 && h.indexOf('tbar income') !== -1, 'trend bars');
    ok(h.indexOf('undefined') === -1 && h.indexOf('NaN') === -1 && h.indexOf('[object Object]') === -1, 'clean html');
    ok(h.indexOf('▲ 15,000원 (15.0% 증가)') !== -1, 'compare delta text');
    var t = L.reportText('2027-01');
    ['📊 2027년 1월 가계부 리포트', '• 지출 115,000원 (전월 대비 +15,000원, +15%)', '• 수입 100,000원 · 순지출 15,000원', '• 예산 300,000원 중 115,000원 사용 (38%)', '• 최다 카테고리: 식비 50,000원 (43%)', '• 최대 지출: 통신비 40,000원 (1월 15일 (금))', '• 고정 지출 비중: 35% (고정 40,000원 / 변동 75,000원)', '• 많이 쓴 곳: 배달의민족 50,000원, 통신비 40,000원, 메가커피 15,000원', '• 자주 간 곳: 배달의민족 2회, 스타벅스 2회, 통신비 1회', '• 늘어난 카테고리: 식비 +50,000원, 기타 +40,000원', '• 줄어든 카테고리: 편의점·마트 -45,000원, 의료·건강 -30,000원', '• 청약 지갑 현재 700,000원 (이 달 +200,000원)'].forEach(function (needle) {
      ok(t.indexOf(needle) !== -1, 'reportText missing: ' + needle + '\n---\n' + t);
    });
    // 통계 탭: 카테고리 | 리포트 세그먼트
    L.ui.statsMode = 'category';
    L.ui.tab = 'stats';
    var catHtml = L.statsHtml();
    ok(catHtml.indexOf('seg-tabs') !== -1 && catHtml.indexOf('data-mode="report"') !== -1, 'segment tabs in category mode');
    ok(catHtml.indexOf('카테고리별 지출') !== -1, 'category chart still there');
    L.ui.statsMode = 'report';
    var repView = L.statsHtml();
    ok(repView.indexOf('한눈에 리포트') !== -1, 'report view rendered');
    ok(repView.indexOf('seg-tabs') !== -1 && repView.indexOf('이체 제외') !== -1 && repView.indexOf('예산 제외 항목 빼기') !== -1, 'toggles visible in report mode');
    ok(repView.indexOf('undefined') === -1 && repView.indexOf('NaN') === -1, 'clean stats html');
    L.ui.statsMode = 'category';
  });

  console.log('\n[12] 저축·헌금 카테고리 · 청약 자동 저축 (v2.0.1)');
  function savingsSample() {
    return {
      settings: { webhookUrl: '', token: '', budget: 0 },
      wallets: { toss: { name: '토스', initialBalance: 1000000 }, savings: { name: '청약', initialBalance: 500000 } },
      transactions: []
    };
  }
  test('52 카테고리 목록·수정 모달·고정 지출 모달에 저축·헌금이 들어간다', function () {
    L.setStateForTest(null);
    ok(TossParser.CATEGORIES.some(function (c) { return c.id === '저축' && c.emoji === '🏦' && c.color === '#0EA5E9'; }), 'savings meta');
    ok(TossParser.CATEGORIES.some(function (c) { return c.id === '헌금' && c.emoji === '⛪' && c.color === '#D97706'; }), 'offering meta');
    eq(TossParser.CATEGORIES.length, 12, '12 categories');
    L.openEditModal(null, { date: '2027-01-10' });
    var eh = L.editSheetHtml();
    ok(eh.indexOf('value="저축"') !== -1 && eh.indexOf('value="헌금"') !== -1, 'edit modal has options');
    L.closeSheet();
    L.openFixedModal(null);
    var fh = L.fixedModalHtml();
    ok(fh.indexOf('value="저축"') !== -1 && fh.indexOf('value="헌금"') !== -1, 'fixed modal has options');
    L.closeSheet();
  });
  test('53 직접 입력 — 저축·헌금 저장, 이체 유형도 헌금·저축 카테고리 유지', function () {
    L.setStateForTest({ settings: { webhookUrl: '', token: '', budget: 0 } });
    L.openEditModal(null, { date: '2027-01-10' });
    var d = L.ui.modal.draft;
    d.type = 'expense'; d.amount = '10000'; d.merchant = '주일헌금'; d.category = '헌금'; d.wallet = 'toss'; d.date = '2027-01-10'; d.time = '09:00';
    L.saveEditFromForm();
    var st = L.getState();
    eq(st.transactions.length, 1, 'offering saved');
    eq(st.transactions[0].category, '헌금', 'offering category');
    eq(st.transactions[0].type, 'expense', 'offering type');
    L.openEditModal(null, { date: '2027-01-11' });
    d = L.ui.modal.draft;
    d.type = 'transfer_out'; d.amount = '30000'; d.merchant = '김목사'; d.category = '헌금'; d.wallet = 'toss'; d.date = '2027-01-11'; d.time = '10:00';
    L.saveEditFromForm();
    st = L.getState();
    eq(st.transactions.length, 2, 'transfer offering saved');
    eq(st.transactions[1].type, 'transfer_out', 'transfer type kept');
    eq(st.transactions[1].category, '헌금', 'transfer keeps 헌금');
    L.openEditModal(null, { date: '2027-01-11' });
    d = L.ui.modal.draft;
    d.type = 'transfer_out'; d.amount = '5000'; d.merchant = '친구'; d.category = '식비'; d.wallet = 'toss'; d.date = '2027-01-11'; d.time = '11:00';
    L.saveEditFromForm();
    eq(L.getState().transactions[2].category, '이체', 'normal transfer still forced 이체');
  });
  test('54 알림 붙여넣기 — 청약 출금은 토스−X / 청약+X 짝 2건, 총자산 유지·중복 방지', function () {
    L.setStateForTest(savingsSample());
    var before = L.walletBalances();
    eq(before.total, 1500000, 'initial total');
    L.ui.pasteText = '[주택청약] 100,000원 출금\n청약저축 자동이체 20,000원';
    L.ui.sheet = 'paste';
    L.addPasted();
    var st = L.getState();
    eq(st.transactions.length, 4, 'two pairs = 4 rows');
    var outs = st.transactions.filter(function (t) { return t.type === 'transfer_out'; });
    var ins = st.transactions.filter(function (t) { return t.type === 'transfer_in'; });
    eq(outs.length, 2, '2 out legs');
    eq(ins.length, 2, '2 in legs');
    outs.forEach(function (o) {
      eq(o.wallet, 'toss', 'out wallet toss');
      eq(o.category, '저축', 'out category 저축');
      ok(/^지갑 이동/.test(o.raw), 'out raw marker');
    });
    ins.forEach(function (i) {
      eq(i.wallet, 'savings', 'in wallet savings');
      eq(i.category, '저축', 'in category 저축');
      eq(i.excludeBudget, true, 'in excludeBudget');
      ok(!!L.findTransferPair(i), 'pair found from in leg');
    });
    var after = L.walletBalances();
    eq(after.toss, 880000, 'toss -120,000');
    eq(after.savings, 620000, 'savings +120,000');
    eq(after.total, before.total, 'total assets unchanged');
    // 같은 알림 반복 붙여넣기 → 2분 중복으로 건너뜀
    L.ui.pasteText = '[주택청약] 100,000원 출금\n청약저축 자동이체 20,000원';
    L.ui.sheet = 'paste';
    L.addPasted();
    eq(L.getState().transactions.length, 4, 'repeat paste skipped');
    var br = L.categoryBreakdown(L.getState().transactions, { excludeTransfer: true, excludeBudget: true });
    eq(br.total, 120000, '저축 counted once');
    eq(br.items.length, 1, 'one category');
    eq(br.items[0].category, '저축', '저축 chart category');
    eq(br.items[0].amount, 120000, '저축 chart amount');
  });
  test('55 청약 이동 건 삭제 — 토스 출금 + 청약 입금 짝이 함께 지워지고 잔액 복구', function () {
    L.setStateForTest(savingsSample());
    L.ui.pasteText = '[주택청약] 100,000원 출금';
    L.ui.sheet = 'paste';
    L.addPasted();
    eq(L.getState().transactions.length, 2, 'pair created');
    var before = L.walletBalances();
    eq(before.toss, 900000, 'toss -100,000');
    eq(before.savings, 600000, 'savings +100,000');
    var out = L.getState().transactions.filter(function (t) { return t.type === 'transfer_out'; })[0];
    L.openEditModal(out.id);
    var eh = L.editSheetHtml();
    ok(eh.indexOf('짝과 함께') !== -1, 'pair hint shown');
    L.doDelete();
    eq(L.getState().transactions.length, 0, 'both deleted');
    var after = L.walletBalances();
    eq(after.toss, 1000000, 'toss restored');
    eq(after.savings, 500000, 'savings restored');
    eq(after.total, 1500000, 'total restored');
  });
  test('56 청약 취소·입금 문구와 청약 지갑 출금은 자동 짝을 만들지 않는다', function () {
    L.setStateForTest(savingsSample());
    L.ui.pasteText = '청약 5,000원 결제 취소\n청약저축 30,000원 입금';
    L.ui.sheet = 'paste';
    L.addPasted();
    var st = L.getState();
    eq(st.transactions.length, 2, 'two single rows');
    eq(st.transactions.filter(function (t) { return t.type === 'transfer_out' || t.type === 'transfer_in'; }).length, 0, 'no pair');
    eq(st.transactions[0].type, 'refund', 'refund type kept');
    eq(st.transactions[1].type, 'income', 'income type kept');
    eq(st.transactions[1].category, '저축', 'income text 청약 → 저축');
    var parsed = TossParser.parseNotification('청약 40,000원');
    L.addTransaction(parsed, { source: 'quick', wallet: 'savings' });
    st = L.getState();
    eq(st.transactions.length, 3, 'savings-wallet expense is single');
    var last = st.transactions[2];
    eq(last.type, 'expense', 'expense type');
    eq(last.wallet, 'savings', 'savings wallet');
    eq(last.category, '저축', '저축 category');
    var parsed2 = TossParser.parseNotification('청약 40,000원');
    L.addTransaction(parsed2, { source: 'quick', wallet: 'toss' });
    eq(L.getState().transactions.length, 5, 'toss expense becomes pair');
  });
  test('57 직접 입력의 청약 문구 — 토스 출금 + 청약 입금 짝으로 저장', function () {
    L.setStateForTest(savingsSample());
    L.openEditModal(null, { date: '2027-01-10' });
    var d = L.ui.modal.draft;
    d.type = 'expense'; d.amount = '50,000'; d.merchant = '주택청약 납입'; d.category = '저축'; d.wallet = 'toss'; d.date = '2027-01-10'; d.time = '09:00';
    L.saveEditFromForm();
    var st = L.getState();
    eq(st.transactions.length, 2, 'pair from manual entry');
    eq(st.transactions[0].type, 'transfer_out', 'out');
    eq(st.transactions[0].category, '저축', 'out category');
    eq(st.transactions[1].type, 'transfer_in', 'in');
    eq(st.transactions[1].wallet, 'savings', 'in wallet');
    var b = L.walletBalances();
    eq(b.toss, 950000, 'toss -50,000');
    eq(b.savings, 550000, 'savings +50,000');
    eq(b.total, 1500000, 'total unchanged');
  });
  test('58 고정 지출 반영 — 청약 문구는 짝으로 반영, 청약 지갑 고정비는 그대로, 중복 방지·삭제 연동', function () {
    L.setStateForTest({
      settings: { webhookUrl: '', token: '', budget: 0 },
      wallets: { toss: { name: '토스', initialBalance: 1000000 }, savings: { name: '청약', initialBalance: 500000 } },
      fixedExpenses: [
        { id: 'fx_chung', name: '주택청약 납입', amount: 100000, day: 5, category: '저축', wallet: 'toss', memo: '' },
        { id: 'fx_phone', name: '통신비', amount: 40000, day: 15, category: '기타', wallet: 'toss', memo: '' },
        { id: 'fx_save', name: '청약통장', amount: 30000, day: 20, category: '저축', wallet: 'savings', memo: '' }
      ],
      transactions: []
    });
    var res = L.reflectFixedExpenses('2027-02');
    eq(res.added, 3, 'three fixed items reflected');
    var st = L.getState();
    eq(st.transactions.length, 4, 'pair 2 + single 2');
    var outC = st.transactions.filter(function (t) { return t.id === 'fxref-fx_chung-2027-02'; })[0];
    ok(!!outC, 'fixed out id kept');
    eq(outC.type, 'transfer_out', 'fixed out transfer_out');
    eq(outC.wallet, 'toss', 'fixed out toss');
    eq(outC.category, '저축', 'fixed out 저축');
    var inC = L.findTransferPair(outC);
    ok(!!inC && inC.type === 'transfer_in' && inC.wallet === 'savings' && inC.category === '저축', 'fixed in pair');
    var saveWalletTx = st.transactions.filter(function (t) { return t.id === 'fxref-fx_save-2027-02'; })[0];
    eq(saveWalletTx.type, 'expense', 'savings-wallet fixed not paired');
    eq(saveWalletTx.wallet, 'savings', 'savings wallet kept');
    var b = L.walletBalances();
    eq(b.toss, 860000, 'toss 1,000,000 -100,000 -40,000');
    eq(b.savings, 570000, 'savings 500,000 +100,000 -30,000');
    var again = L.reflectFixedExpenses('2027-02');
    eq(again.added, 0, 'no duplicate reflect');
    eq(L.getState().transactions.length, 4, 'still 4');
    L.openEditModal(outC.id);
    L.doDelete();
    eq(L.getState().transactions.length, 2, 'pair deleted together');
    ok(!L.isFixedReflected('fx_chung', '2027-02'), 'no longer reflected');
    var re = L.reflectFixedExpenses('2027-02');
    eq(re.added, 1, 're-reflected once');
    eq(L.getState().transactions.length, 4, '4 again');
  });
  test('59 통계·리포트 — 저축·헌금이 도넛/막대·리포트에 집계된다', function () {
    var raw = '지갑 이동 · 토스 → 청약 100,000원 · 청약저축 자동이체 100,000원';
    L.setStateForTest({
      settings: { webhookUrl: '', token: '', budget: 300000 },
      wallets: { toss: { name: '토스', initialBalance: 1000000 }, savings: { name: '청약', initialBalance: 500000 } },
      transactions: [
        { id: 's1', date: '2027-01-03', time: '12:00', type: 'expense', amount: 12000, merchant: '배달의민족', category: '식비', wallet: 'toss', createdAt: 1 },
        { id: 's2', date: '2027-01-05', time: '10:00', type: 'expense', amount: 10000, merchant: '주일헌금', category: '헌금', wallet: 'toss', createdAt: 2 },
        { id: 's3', date: '2027-01-06', time: '10:00', type: 'transfer_out', amount: 30000, merchant: '십일조', category: '헌금', wallet: 'toss', createdAt: 3 },
        { id: 's4', date: '2027-01-07', time: '10:00', type: 'transfer_out', amount: 100000, merchant: '청약저축', category: '저축', wallet: 'toss', raw: raw, createdAt: 4 },
        { id: 's5', date: '2027-01-07', time: '10:00', type: 'transfer_in', amount: 100000, merchant: '토스에서 이동', category: '저축', wallet: 'savings', raw: raw, createdAt: 4, excludeBudget: true }
      ]
    });
    L.ui.ym = '2027-01';
    var br = L.categoryBreakdown(L.getState().transactions, { excludeTransfer: true, excludeBudget: true });
    eq(br.total, 152000, 'total includes 저축·헌금');
    var map = {};
    br.items.forEach(function (it) { map[it.category] = it.amount; });
    eq(map['식비'], 12000, '식비');
    eq(map['헌금'], 40000, '헌금 = 주일헌금 + 십일조');
    eq(map['저축'], 100000, '저축 counted once');
    eq(br.items[0].category, '저축', 'top category 저축');
    L.ui.tab = 'stats'; L.ui.statsMode = 'category'; L.ui.statsExcludeTransfer = true; L.ui.statsExcludeBudget = true;
    var h = L.statsHtml();
    ok(h.indexOf('저축') !== -1 && h.indexOf('헌금') !== -1, 'stats legend shows 저축·헌금');
    ok(h.indexOf('#0EA5E9') !== -1 && h.indexOf('#D97706') !== -1, 'chart colors used');
    var r = L.buildReport('2027-01', { excludeTransfer: true, excludeBudget: true, now: new Date(2027, 0, 15) });
    eq(r.spend, 152000, 'report spend');
    eq(r.topCategory.category, '저축', 'report top category');
    var rh = L.reportHtml(r);
    ok(rh.indexOf('저축') !== -1 && rh.indexOf('헌금') !== -1, 'report shows categories');
    ok(rh.indexOf('undefined') === -1 && rh.indexOf('NaN') === -1, 'clean report');
    var txt = L.reportText('2027-01');
    ok(txt.indexOf('최다 카테고리: 저축 100,000원') !== -1, 'report text top category');
    var brAll = L.categoryBreakdown(L.getState().transactions, { excludeTransfer: false, excludeBudget: false });
    var mapAll = {};
    brAll.items.forEach(function (it) { mapAll[it.category] = it.amount; });
    eq(mapAll['저축'], 100000, '저축 still 100,000 with transfer toggle off');
    eq(mapAll['헌금'], 40000, '헌금 unchanged');
    L.ui.statsMode = 'category';
  });

  console.log('\n========================================');
  console.log('결과: 통과 ' + passed + '건 / 실패 ' + failed + '건 (전체 ' + (passed + failed) + '건)');
  if (failed > 0) {
    failures.forEach(function (f) { console.log('  - ' + f); });
    if (typeof process !== 'undefined' && process.exit) process.exit(1);
    else throw new Error('테스트 실패 ' + failed + '건');
  }
  console.log('앱 로직 테스트 모두 통과 ✅');
})();

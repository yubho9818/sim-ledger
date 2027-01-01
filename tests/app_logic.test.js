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
    eq(Object.keys(s).length, 11, 'fields');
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
  test('23 doReset — 이 기기의 내역·설정 모두 초기화', function () {
    L.setStateForTest({ transactions: [{ id: 'z', date: '2027-01-01', type: 'expense', amount: 5000, merchant: 'x', category: '기타', createdAt: 1 }], settings: { webhookUrl: 'https://example.com/exec', token: 't', budget: 300000 }, lastSyncAt: 123 });
    L.doReset();
    var st = L.getState();
    eq(st.transactions.length, 0, 'transactions cleared');
    eq(st.settings.webhookUrl, '', 'url cleared');
    eq(st.settings.budget, 0, 'budget cleared');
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

  console.log('\n========================================');
  console.log('결과: 통과 ' + passed + '건 / 실패 ' + failed + '건 (전체 ' + (passed + failed) + '건)');
  if (failed > 0) {
    failures.forEach(function (f) { console.log('  - ' + f); });
    if (typeof process !== 'undefined' && process.exit) process.exit(1);
    else throw new Error('테스트 실패 ' + failed + '건');
  }
  console.log('앱 로직 테스트 모두 통과 ✅');
})();

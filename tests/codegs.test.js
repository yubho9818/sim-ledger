/*
 * 심동섭 가계부 — apps-script/Code.gs 서버 로직 테스트 (Apps Script 모의 객체 사용)
 * 실행: python3 tests/run_codegs_tests.py
 */
(function () {
  'use strict';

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

  var TOKEN = '';

  function post(payload, rawBody) {
    var e = {
      postData: { contents: rawBody != null ? rawBody : JSON.stringify(payload), type: 'application/json' },
      parameter: {}
    };
    var out = doPost(e);
    eq(out.mime, 'application/json', 'mime');
    return JSON.parse(out.getContent());
  }
  function get(params) {
    var out = doGet({ parameter: params || {} });
    return JSON.parse(out.getContent());
  }
  function rowCount() { return __mockSheet ? __mockSheet.getLastRow() : 0; }

  // ===== 사전 준비: setupSheet 전 상태 =====
  console.log('\n[1] setupSheet · 토큰 검사');
  test('01 setupSheet 전에는 토큰 없이 ping 이 열려 있다', function () {
    var r = get({ action: 'ping' });
    eq(r.ok, true, 'ok');
    eq(r.pong, true, 'pong');
    eq(r.app, '심동섭 가계부', 'app');
  });
  test('02 setupSheet — Transactions 시트/헤더 12개(wallet 포함) + Meta 시트 + 토큰 생성', function () {
    var t = setupSheet();
    ok(/^sim_[0-9a-f]{20}$/.test(t), 'token format: ' + t);
    TOKEN = t;
    eq(__mockSheet.name, 'Transactions', 'sheet name');
    eq(rowCount(), 1, 'header row');
    var header = __mockSheet.rows[0];
    eq(header.length, 12, '12 columns');
    eq(header.join(','), 'id,date,time,type,amount,merchant,category,memo,raw,createdAt,excludeBudget,wallet', 'headers');
    eq(__mockTz, 'Asia/Seoul', 'timezone');
    ok(!!__mockSheets['Meta'], 'Meta sheet created');
    eq(__mockSheets['Meta'].rows[0].join(','), 'key,value,updatedAt', 'Meta headers');
    ok(__serverLogs.join('\n').indexOf(t) !== -1, 'token logged');
  });
  test('03 토큰이 설정되면 토큰 없는 요청은 unauthorized', function () {
    var r = get({ action: 'ping' });
    eq(r.ok, false, 'ok');
    eq(r.error, 'unauthorized', 'error');
    eq(r.tokenRequired, true, 'tokenRequired');
  });
  test('04 잘못된 토큰도 unauthorized', function () {
    var r = get({ action: 'ping', token: 'wrong-token' });
    eq(r.ok, false, 'ok');
    eq(r.error, 'unauthorized', 'error');
  });
  test('05 맞는 토큰으로 ping 성공', function () {
    var r = get({ action: 'ping', token: TOKEN });
    eq(r.ok, true, 'ok');
    eq(r.pong, true, 'pong');
  });
  test('06 doPost ping 도 성공', function () {
    var r = post({ token: TOKEN, action: 'ping' });
    eq(r.ok, true, 'ok');
    eq(r.pong, true, 'pong');
  });

  console.log('\n[2] doPost notify — 알림 파싱 → 시트 기록');
  test('07 토스뱅크 결제 알림이 시트에 기록된다', function () {
    var r = post({ token: TOKEN, text: '[토스뱅크] 12,500원 결제 · 스타벅스', date: '2027-01-02', time: '12:30' });
    eq(r.ok, true, 'ok');
    eq(r.added.length, 1, 'added');
    var tx = r.transaction;
    eq(tx.type, 'expense', 'type');
    eq(tx.amount, 12500, 'amount');
    eq(tx.merchant, '스타벅스', 'merchant');
    eq(tx.category, '카페·간식', 'category');
    eq(tx.date, '2027-01-02', 'date');
    eq(tx.time, '12:30', 'time');
    eq(tx.raw, '[토스뱅크] 12,500원 결제 · 스타벅스', 'raw');
    ok(tx.id.indexOf('tx_') === 0, 'id');
    eq(rowCount(), 2, 'sheet row count');
    eq(__mockSheet.rows[1][4], 12500, 'sheet amount cell');
  });
  test('08 2분 안 같은 알림은 중복으로 무시', function () {
    var before = rowCount();
    var r = post({ token: TOKEN, text: '[토스뱅크] 12,500원 결제 · 스타벅스' });
    eq(r.ok, true, 'ok');
    eq(r.duplicate, true, 'duplicate');
    eq(r.added.length, 0, 'added none');
    eq(r.duplicates.length, 1, 'duplicates listed');
    eq(rowCount(), before, 'row count unchanged');
  });
  test('09 광고/이벤트 알림은 ignored 로 걸러진다', function () {
    var before = rowCount();
    var r = post({ token: TOKEN, text: '토스페이 5% 할인 이벤트가 시작됐어요' });
    eq(r.ok, true, 'ok');
    eq(r.ignored, true, 'ignored');
    eq(r.reason, 'promo', 'reason');
    eq(r.added.length, 0, 'added none');
    eq(rowCount(), before, 'row count unchanged');
  });
  test('10 notify 는 한 줄 입력을 해석하지 않는다 (quick:false)', function () {
    var r = post({ token: TOKEN, text: '커피 4500' });
    eq(r.ok, true, 'ok');
    eq(r.ignored, true, 'ignored');
    eq(r.added.length, 0, 'added none');
  });
  test('11 결제 취소 알림 → refund, 날짜·시간 저장', function () {
    var r = post({ token: TOKEN, text: '12,500원 결제 취소 · 스타벅스', date: '2027-01-02', time: '13:00' });
    eq(r.added.length, 1, 'added');
    eq(r.transaction.type, 'refund', 'type');
    eq(r.transaction.amount, 12500, 'amount');
    eq(r.transaction.category, '카페·간식', 'category');
    eq(r.transaction.date, '2027-01-02', 'date');
  });
  test('12 송금 알림 → transfer_out / 이체', function () {
    var r = post({ token: TOKEN, text: '홍길동님에게 30,000원 보냈어요', date: '2027-01-03', time: '09:10' });
    eq(r.added.length, 1, 'added');
    eq(r.transaction.type, 'transfer_out', 'type');
    eq(r.transaction.merchant, '홍길동', 'merchant');
    eq(r.transaction.category, '이체', 'category');
  });
  test('13 여러 줄 본문 — 기록 1건 + 무시 1건', function () {
    var r = post({
      token: TOKEN,
      text: '토스뱅크 이자 120원 입금\n토스페이 5% 할인 이벤트',
      date: '2027-01-04', time: '08:00'
    });
    eq(r.added.length, 1, 'added');
    eq(r.transaction.type, 'income', 'type');
    eq(r.transaction.category, '수입', 'category');
    eq(r.added[0].amount, 120, 'amount');
    eq(r.ignoredItems.length, 1, 'ignored items');
    eq(r.ignoredItems[0].reason, 'promo', 'ignored reason');
    eq(r.ignored, false, 'ignored false when something added');
  });
  test('14 날짜 표기 자동 보정 (2027. 1. 5. / ISO)', function () {
    var r1 = post({ token: TOKEN, text: '[토스뱅크] 5,500원 결제 · GS25', date: '2027. 1. 5.', time: '오전 10:05' });
    eq(r1.added.length, 1, 'added1');
    eq(r1.transaction.date, '2027-01-05', 'dot date');
    var r2 = post({ token: TOKEN, text: '[토스뱅크] 6,600원 결제 · CU', date: '2027-01-06T15:20:00+09:00', time: '15:20' });
    eq(r2.added.length, 1, 'added2');
    eq(r2.transaction.date, '2027-01-06', 'iso date');
    eq(r2.transaction.time, '15:20', 'iso time');
  });
  test('15 잘못된 토큰의 notify 는 저장하지 않는다', function () {
    var before = rowCount();
    var r = post({ token: 'nope', text: '[토스뱅크] 7,700원 결제 · 배달의민족' });
    eq(r.ok, false, 'ok');
    eq(r.error, 'unauthorized', 'error');
    eq(rowCount(), before, 'unchanged');
  });

  console.log('\n[3] doPost add / update / delete — 앱 양방향 동기화');
  test('16 add — 앱에서 만든 내역을 id 그대로 저장', function () {
    var before = rowCount();
    var item = {
      id: 'tx_app_0001', date: '2027-01-07', time: '19:30', type: 'expense', amount: 8900,
      merchant: '배달의민족', category: '식비', memo: '저녁', raw: '배달 8900', createdAt: 1767230000000, excludeBudget: false
    };
    var r = post({ token: TOKEN, action: 'add', item: item });
    eq(r.ok, true, 'ok');
    eq(r.added, true, 'added');
    eq(r.duplicate, false, 'not duplicate');
    eq(r.transaction.id, 'tx_app_0001', 'id kept');
    eq(rowCount(), before + 1, 'row added');
    // 같은 id 다시 → 중복
    var r2 = post({ token: TOKEN, action: 'add', item: item });
    eq(r2.ok, true, 'ok2');
    eq(r2.added, false, 'not added again');
    eq(r2.duplicate, true, 'duplicate flagged');
    eq(rowCount(), before + 1, 'row count still same');
  });
  test('17 add — id 없으면 서버가 만들고, 금액/카테고리 보정', function () {
    var r = post({
      token: TOKEN, action: 'add',
      item: { date: '2027-01-08', time: '10:00', type: 'expense', amount: '4,500원', merchant: '스타벅스', category: '잘못된카테고리', excludeBudget: 'TRUE' }
    });
    eq(r.ok, true, 'ok');
    eq(r.added, true, 'added');
    ok(/^tx_/.test(r.transaction.id), 'generated id');
    eq(r.transaction.amount, 4500, 'amount');
    eq(r.transaction.category, '카페·간식', 'category auto');
    eq(r.transaction.excludeBudget, true, 'excludeBudget');
  });
  test('18 add — 잘못된 item 은 bad_item', function () {
    var r1 = post({ token: TOKEN, action: 'add', item: { type: 'expense', amount: 0 } });
    eq(r1.ok, false, 'zero amount');
    eq(r1.error, 'bad_item', 'error1');
    var r2 = post({ token: TOKEN, action: 'add', item: { type: '???', amount: 1000 } });
    eq(r2.ok, false, 'bad type');
    eq(r2.error, 'bad_item', 'error2');
  });
  test('19 update — 금액·카테고리·메모·예산제외 수정', function () {
    var r = post({
      token: TOKEN, action: 'update',
      item: { id: 'tx_app_0001', date: '2027-01-07', time: '19:30', type: 'expense', amount: 9500, merchant: '배달의민족', category: '식비', memo: '저녁 수정', raw: '배달 8900', createdAt: 1767230000000, excludeBudget: true }
    });
    eq(r.ok, true, 'ok');
    eq(r.updated, true, 'updated');
    eq(r.transaction.amount, 9500, 'amount');
    eq(r.transaction.memo, '저녁 수정', 'memo');
    eq(r.transaction.excludeBudget, true, 'excludeBudget');
    eq(r.transaction.createdAt, 1767230000000, 'createdAt preserved');
    // list 로 실제 반영 확인
    var list = get({ action: 'list', token: TOKEN, month: '2027-01' });
    var found = list.transactions.filter(function (t) { return t.id === 'tx_app_0001'; })[0];
    ok(!!found, 'found in list');
    eq(found.amount, 9500, 'listed amount');
    eq(found.memo, '저녁 수정', 'listed memo');
  });
  test('20 update — 없는 id 는 notFound', function () {
    var r = post({ token: TOKEN, action: 'update', item: { id: 'tx_no_such', type: 'expense', amount: 1000 } });
    eq(r.ok, true, 'ok');
    eq(r.updated, false, 'updated false');
    eq(r.notFound, true, 'notFound');
  });
  test('21 delete — 행 삭제 후 다시 부르면 deleted:false', function () {
    var before = rowCount();
    var r = post({ token: TOKEN, action: 'delete', id: 'tx_app_0001' });
    eq(r.ok, true, 'ok');
    eq(r.deleted, true, 'deleted');
    eq(rowCount(), before - 1, 'row removed');
    var r2 = post({ token: TOKEN, action: 'delete', id: 'tx_app_0001' });
    eq(r2.ok, true, 'ok2');
    eq(r2.deleted, false, 'not found on second delete');
    eq(r2.notFound, true, 'notFound');
  });
  test('22 action 생략 — text 가 있으면 notify, item 이 있으면 add', function () {
    var r1 = post({ token: TOKEN, text: '[토스뱅크] 3,300원 결제 · 다이소', date: '2027-01-09', time: '11:00' });
    eq(r1.added.length, 1, 'notify default');
    eq(r1.added[0].category, '쇼핑', 'category');
    var r2 = post({ token: TOKEN, item: { id: 'tx_default_add', date: '2027-01-09', time: '11:05', type: 'income', amount: 1000, merchant: '이자', category: '수입' } });
    eq(r2.added, true, 'add default');
  });

  console.log('\n[4] 조회 · 본문 형식 · 기타');
  test('23 list — 월 필터와 정렬(최신순)', function () {
    var all = get({ action: 'list', token: TOKEN });
    eq(all.ok, true, 'ok');
    ok(all.transactions.length >= 5, 'has rows');
    for (var i = 1; i < all.transactions.length; i++) {
      var prev = all.transactions[i - 1];
      var cur = all.transactions[i];
      ok((prev.date + prev.time) >= (cur.date + cur.time), 'sorted desc');
    }
    var jan = get({ action: 'list', token: TOKEN, month: '2027-01' });
    ok(jan.transactions.length >= 1, 'month rows');
    jan.transactions.forEach(function (t) { eq(t.date.slice(0, 7), '2027-01', 'month filter'); });
    var feb = get({ action: 'list', token: TOKEN, month: '2027-02' });
    eq(feb.transactions.length, 0, 'no feb rows');
    // _rowIndex 같은 내부 필드는 나가지 않는다
    eq(Object.keys(all.transactions[0]).sort().join(','), 'amount,category,createdAt,date,excludeBudget,id,memo,merchant,raw,time,type,wallet', 'public fields');
    ok(typeof all.transactions[0].createdAt === 'number', 'createdAt numeric');
  });
  test('24 form-encoded 본문도 처리', function () {
    var body = 'token=' + encodeURIComponent(TOKEN) + '&text=' + encodeURIComponent('[토스뱅크] 4,500원 결제 · 메가커피');
    var r = post(null, body);
    eq(r.ok, true, 'ok');
    eq(r.added.length, 1, 'added');
    eq(r.added[0].merchant, '메가커피', 'merchant');
    eq(r.added[0].category, '카페·간식', 'category');
  });
  test('25 잘못된 JSON 본문은 bad_request', function () {
    var r = post(null, '{broken json');
    eq(r.ok, false, 'ok');
    eq(r.error, 'bad_request', 'error');
  });
  test('26 알 수 없는 action', function () {
    var r = post({ token: TOKEN, action: 'explode' });
    eq(r.ok, false, 'ok');
    eq(r.error, 'unknown_action', 'error');
  });
  test('27 setupSheet 를 다시 실행해도 데이터와 토큰이 유지된다', function () {
    var before = rowCount();
    var t2 = setupSheet();
    eq(t2, TOKEN, 'same token');
    eq(rowCount(), before, 'rows kept');
    eq(__mockSheet.rows[0][0], 'id', 'header kept');
  });
  test('28 홍길동님이 보낸 입금 · 정기결제 · 자동이체가 유형별로 저장된다', function () {
    var r1 = post({ token: TOKEN, text: '홍길동님이 50,000원 보냈어요', date: '2027-01-10', time: '12:00' });
    eq(r1.added[0].type, 'transfer_in', 'transfer_in');
    var r2 = post({ token: TOKEN, text: '정기결제 9,900원 · 넷플릭스', date: '2027-01-10', time: '12:01' });
    eq(r2.added[0].type, 'expense', 'expense');
    eq(r2.added[0].category, '문화·구독', 'culture');
    var r3 = post({ token: TOKEN, text: '자동이체 55,000원', date: '2027-01-10', time: '12:02' });
    eq(r3.added[0].type, 'expense', 'auto pay is expense');
    eq(r3.added[0].category, '기타', 'auto pay category');
    eq(r3.added[0].memo, '자동이체', 'auto pay memo');
  });

  console.log('\n[5] v2.0 — 지갑(wallet) · Meta(지갑 이름·고정 지출)');
  test('29 notify — 기본 지갑 toss, wallet 을 보내면 savings 로 저장', function () {
    var r1 = post({ token: TOKEN, text: '[토스뱅크] 1,000원 결제 · 편의점', date: '2027-01-11', time: '09:00' });
    eq(r1.added.length, 1, 'added1');
    eq(r1.added[0].wallet, 'toss', 'default toss');
    var r2 = post({ token: TOKEN, text: '[토스뱅크] 2,000원 결제 · 편의점', date: '2027-01-11', time: '09:01', wallet: 'savings' });
    eq(r2.added.length, 1, 'added2');
    eq(r2.added[0].wallet, 'savings', 'explicit savings');
  });
  test('30 add / update — wallet 저장·보정, 잘못된 값은 toss', function () {
    var r = post({ token: TOKEN, action: 'add', item: { id: 'tx_wallet_1', date: '2027-01-12', time: '10:00', type: 'expense', amount: 50000, merchant: '청약', category: '이체', wallet: 'savings' } });
    eq(r.ok, true, 'ok');
    eq(r.added, true, 'added');
    eq(r.transaction.wallet, 'savings', 'saved savings');
    var r2 = post({ token: TOKEN, action: 'add', item: { id: 'tx_wallet_2', date: '2027-01-12', time: '10:01', type: 'expense', amount: 3000, merchant: '커피', category: '카페·간식', wallet: '???' } });
    eq(r2.transaction.wallet, 'toss', 'unknown → toss');
    eq(r2.transaction.category, '카페·간식', 'category kept');
    var r3 = post({ token: TOKEN, action: 'update', item: { id: 'tx_wallet_2', date: '2027-01-12', time: '10:01', type: 'expense', amount: 3000, merchant: '커피', category: '카페·간식', wallet: 'savings' } });
    eq(r3.updated, true, 'updated');
    eq(r3.transaction.wallet, 'savings', 'wallet updated');
    var list = get({ action: 'list', token: TOKEN, month: '2027-01' });
    var found = list.transactions.filter(function (t) { return t.id === 'tx_wallet_2'; })[0];
    eq(found.wallet, 'savings', 'listed wallet');
  });
  test('31 list 응답에 내역과 함께 meta 가 포함된다', function () {
    var r = get({ action: 'list', token: TOKEN });
    eq(r.ok, true, 'ok');
    ok(!!r.meta && typeof r.meta === 'object', 'meta included');
    eq(r.meta.wallets.toss.name, '토스', 'default toss name');
    eq(r.meta.wallets.savings.name, '청약', 'default savings name');
    eq(r.meta.wallets.savings.initialBalance, 0, 'default init');
    eq(r.meta.fixedExpenses.length, 0, 'no fixed yet');
    eq(r.meta.updatedAt, 0, 'updatedAt 0');
  });
  test('32 saveMeta — 지갑 이름·기준 잔액·고정 지출 저장 후 조회', function () {
    var meta = {
      wallets: { toss: { name: '토스뱅크', initialBalance: '1,250,000' }, savings: { name: '주택청약', initialBalance: 300000 } },
      fixedExpenses: [
        { id: 'fx_1', name: '통신비', amount: 39000, day: 15, category: '기타', wallet: 'toss', memo: '요금제' },
        { id: 'fx_2', name: '넷플릭스', amount: '17,000원', day: 5, category: '문화·구독', wallet: 'savings', memo: '' }
      ],
      updatedAt: 1767230000000
    };
    var r = post({ token: TOKEN, action: 'saveMeta', meta: meta });
    eq(r.ok, true, 'ok');
    eq(r.meta.wallets.toss.name, '토스뱅크', 'toss renamed');
    eq(r.meta.wallets.toss.initialBalance, 1250000, 'string balance parsed');
    eq(r.meta.wallets.savings.name, '주택청약', 'savings renamed');
    eq(r.meta.fixedExpenses.length, 2, 'two fixed');
    eq(r.meta.fixedExpenses[0].day, 15, 'day');
    eq(r.meta.fixedExpenses[1].amount, 17000, 'amount parsed');
    eq(r.meta.fixedExpenses[1].wallet, 'savings', 'wallet');
    eq(r.meta.updatedAt, 1767230000000, 'updatedAt');
    var g = get({ action: 'meta', token: TOKEN });
    eq(g.ok, true, 'meta ok');
    eq(g.meta.wallets.toss.name, '토스뱅크', 'meta persisted');
    eq(g.meta.fixedExpenses.length, 2, 'fixed persisted');
    var l = get({ action: 'list', token: TOKEN });
    eq(l.meta.wallets.savings.initialBalance, 300000, 'list meta persisted');
  });
  test('33 saveMeta — 잘못된 값은 보정해서 저장', function () {
    var r = post({ token: TOKEN, action: 'saveMeta', meta: {
      wallets: { toss: { name: '   ', initialBalance: 'abc' } },
      fixedExpenses: [
        { name: '', amount: 1000, day: 1 },
        { name: '월세', amount: 0, day: 1 },
        { name: '관리비', amount: 120000, day: 99, category: '없는카테고리', wallet: '???' },
        null, 'bad'
      ],
      updatedAt: '1770000000000'
    } });
    eq(r.ok, true, 'ok');
    eq(r.meta.wallets.toss.name, '토스', 'blank name → default');
    eq(r.meta.wallets.toss.initialBalance, 0, 'bad balance → 0');
    eq(r.meta.wallets.savings.name, '청약', 'missing savings → default');
    eq(r.meta.fixedExpenses.length, 1, 'invalid fixed dropped');
    var f = r.meta.fixedExpenses[0];
    eq(f.name, '관리비', 'name');
    eq(f.day, 31, 'day clamped');
    eq(f.category, '기타', 'category fallback');
    eq(f.wallet, 'toss', 'wallet fallback');
    eq(r.meta.updatedAt, 1770000000000, 'updatedAt string parsed');
    var metaSheet = __mockSheets['Meta'];
    ok(!!metaSheet, 'Meta sheet exists');
    eq(metaSheet.rows[0].join(','), 'key,value,updatedAt', 'Meta headers');
  });
  test('34 시트 wallet 칸에도 저장된다', function () {
    var row = __mockSheet.rows.filter(function (r) { return r && r[0] === 'tx_wallet_1'; })[0];
    ok(!!row, 'row exists');
    eq(row[11], 'savings', 'sheet wallet cell');
  });
  test('35 v1.0(11열) 시트 자동 마이그레이션 — wallet 열 추가 + 빈 칸 toss', function () {
    var saved = __mockSheet;
    var old = new MockSheet('Transactions');
    old.rows = [
      ['id', 'date', 'time', 'type', 'amount', 'merchant', 'category', 'memo', 'raw', 'createdAt', 'excludeBudget'],
      ['tx_old_1', '2026-11-01', '10:00', 'expense', 4500, '메가커피', '카페·간식', '', '[토스뱅크] 4,500원 결제 · 메가커피', 1767230000000, false]
    ];
    __mockSheets['Transactions'] = old;
    __mockSheet = old;
    try {
      var r = get({ action: 'list', token: TOKEN });
      eq(r.ok, true, 'ok');
      eq(old.rows[0].length, 12, 'header has 12 columns');
      eq(old.rows[0][11], 'wallet', 'wallet header added');
      eq(old.rows[1][11], 'toss', 'blank wallet backfilled to toss');
      eq(r.transactions.length, 1, 'old row listed');
      eq(r.transactions[0].wallet, 'toss', 'old row wallet toss');
      eq(r.transactions[0].amount, 4500, 'old row amount');
      eq(r.meta.wallets.toss.name, '토스', 'meta still readable during migration');
    } finally {
      __mockSheets['Transactions'] = saved;
      __mockSheet = saved;
    }
  });
  test('36 setupSheet 재실행 — 12열 헤더 · Meta 유지 · 토큰 유지 · ping v2.0.0', function () {
    var t = setupSheet();
    eq(t, TOKEN, 'same token');
    eq(__mockSheet.rows[0].length, 12, '12 headers');
    eq(__mockSheet.rows[0][11], 'wallet', 'wallet header');
    ok(!!__mockSheets['Meta'], 'Meta kept');
    var p = get({ action: 'ping', token: TOKEN });
    eq(p.version, '2.0.0', 'ping version');
    ok(p.features.indexOf('wallet') !== -1 && p.features.indexOf('meta') !== -1, 'features');
  });

  console.log('\n========================================');
  console.log('결과: 통과 ' + passed + '건 / 실패 ' + failed + '건 (전체 ' + (passed + failed) + '건)');
  if (failed > 0) {
    failures.forEach(function (f) { console.log('  - ' + f); });
    throw new Error('테스트 실패 ' + failed + '건');
  }
  console.log('Code.gs 서버 테스트 모두 통과 ✅');
})();

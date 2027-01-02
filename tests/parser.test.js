/*
 * 심동섭 가계부 — parser.js 단위 테스트
 * 실행:  node tests/parser.test.js
 * (QuickJS 같은 다른 JS 엔진에서도 TossParser 전역을 먼저 불러오면 그대로 실행됩니다.)
 */
(function () {
  'use strict';

  var P;
  if (typeof TossParser !== 'undefined') P = TossParser;
  else if (typeof require === 'function') P = require('../parser.js');
  else throw new Error('parser.js를 먼저 불러와 주세요.');

  var passed = 0;
  var failed = 0;
  var failures = [];

  function test(name, fn) {
    try {
      fn();
      passed++;
      console.log('  ✓ ' + name);
    } catch (e) {
      failed++;
      failures.push(name + ' → ' + e.message);
      console.log('  ✗ ' + name + ' → ' + e.message);
    }
  }

  function assertEqual(actual, expected, label) {
    if (actual !== expected) {
      throw new Error((label || '') + ' expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
    }
  }

  function assertTrue(cond, msg) {
    if (!cond) throw new Error(msg || 'expected true');
  }

  // 정상 파싱 케이스 검증 헬퍼
  function expectTx(line, expected, options) {
    var r = P.parseNotification(line, options);
    assertEqual(r.ignored, false, 'ignored');
    assertEqual(r.ok, true, 'ok');
    if (expected.type !== undefined) assertEqual(r.type, expected.type, 'type');
    if (expected.amount !== undefined) assertEqual(r.amount, expected.amount, 'amount');
    if (expected.merchant !== undefined) assertEqual(r.merchant, expected.merchant, 'merchant');
    if (expected.category !== undefined) assertEqual(r.category, expected.category, 'category');
    if (expected.memo !== undefined) assertEqual(r.memo, expected.memo, 'memo');
    if (expected.origin !== undefined) assertEqual(r.origin, expected.origin, 'origin');
    return r;
  }

  function expectIgnored(line, expectedReason, options) {
    var r = P.parseNotification(line, options);
    assertEqual(r.ignored, true, 'ignored (' + JSON.stringify(r) + ')');
    assertEqual(r.ok, false, 'ok');
    if (expectedReason) assertEqual(r.reason, expectedReason, 'reason');
    return r;
  }

  console.log('\n[1] 토스 결제 알림');
  test('01 토스뱅크 체크카드 결제 · 스타벅스', function () {
    expectTx('[토스뱅크] 12,500원 결제 · 스타벅스', {
      type: 'expense', amount: 12500, merchant: '스타벅스', category: '카페·간식', origin: 'notification'
    });
  });
  test('02 토스페이 결제 (배달의민족)', function () {
    expectTx('토스페이 8,900원 결제 (배달의민족)', {
      type: 'expense', amount: 8900, merchant: '배달의민족', category: '식비'
    });
  });
  test('03 파이프 구분 GS25', function () {
    expectTx('12,500원 결제 | GS25', {
      type: 'expense', amount: 12500, merchant: 'GS25', category: '편의점·마트'
    });
  });
  test('04 체크카드 승인 + 뒤쪽 가맹점', function () {
    expectTx('토스뱅크 체크카드 4,500원 승인 메가커피', {
      type: 'expense', amount: 4500, merchant: '메가커피', category: '카페·간식'
    });
  });
  test('05 쇼핑 가맹점 자동 분류(쿠팡)', function () {
    expectTx('토스페이 23,900원 결제 · 쿠팡', {
      type: 'expense', amount: 23900, merchant: '쿠팡', category: '쇼핑'
    });
  });
  test('06 교통 가맹점 자동 분류(카카오T)', function () {
    expectTx('[토스뱅크] 13,400원 결제 · 카카오T', {
      type: 'expense', amount: 13400, merchant: '카카오T', category: '교통'
    });
  });

  console.log('\n[2] 결제 취소 · 환불');
  test('07 결제 취소 · 스타벅스', function () {
    expectTx('12,500원 결제 취소 · 스타벅스', {
      type: 'refund', amount: 12500, merchant: '스타벅스', category: '카페·간식'
    });
  });
  test('08 [토스뱅크] 승인취소 (가맹점 없음)', function () {
    var r = expectTx('[토스뱅크] 12,500원 승인취소', {
      type: 'refund', amount: 12500, merchant: '', category: '기타'
    });
    assertEqual(r.signedAmount, 12500, 'signedAmount');
  });
  test('09 취소 8,900원', function () {
    expectTx('취소 8,900원', { type: 'refund', amount: 8900, merchant: '' });
  });
  test('10 토스페이 결제 취소 (배달의민족)', function () {
    expectTx('토스페이 8,900원 결제 취소 (배달의민족)', {
      type: 'refund', amount: 8900, merchant: '배달의민족', category: '식비'
    });
  });
  test('11 취소 · 가맹점 구분자', function () {
    expectTx('8,900원 결제취소 · GS25', {
      type: 'refund', amount: 8900, merchant: 'GS25', category: '편의점·마트'
    });
  });

  console.log('\n[3] 송금 · 출금 · 이체 (보내기)');
  test('12 홍길동님에게 30,000원 보냈어요', function () {
    expectTx('홍길동님에게 30,000원 보냈어요', {
      type: 'transfer_out', amount: 30000, merchant: '홍길동', category: '이체'
    });
  });
  test('13 김철수님께 10,000원 이체', function () {
    expectTx('김철수님께 10,000원 이체', {
      type: 'transfer_out', amount: 10000, merchant: '김철수', category: '이체'
    });
  });
  test('14 30,000원 출금 · 토스뱅크', function () {
    expectTx('30,000원 출금 · 토스뱅크', {
      type: 'transfer_out', amount: 30000, merchant: '토스뱅크', category: '이체'
    });
  });
  test('15 20,000원 이체 완료', function () {
    expectTx('20,000원 이체 완료', { type: 'transfer_out', amount: 20000, category: '이체' });
  });

  console.log('\n[4] 입금 · 수입');
  test('16 홍길동님이 50,000원 보냈어요', function () {
    expectTx('홍길동님이 50,000원 보냈어요', {
      type: 'transfer_in', amount: 50000, merchant: '홍길동', category: '이체'
    });
  });
  test('17 홍길동님께 50,000원 받았어요', function () {
    expectTx('홍길동님께 50,000원 받았어요', {
      type: 'transfer_in', amount: 50000, merchant: '홍길동', category: '이체'
    });
  });
  test('18 50,000원 입금 · 급여', function () {
    expectTx('50,000원 입금 · 급여', {
      type: 'income', amount: 50000, merchant: '급여', category: '수입'
    });
  });
  test('19 토스뱅크 이자 120원 입금', function () {
    expectTx('토스뱅크 이자 120원 입금', {
      type: 'income', amount: 120, merchant: '이자', category: '수입'
    });
  });

  console.log('\n[5] 정기결제 · 자동이체');
  test('20 정기결제 9,900원 · 넷플릭스', function () {
    expectTx('정기결제 9,900원 · 넷플릭스', {
      type: 'expense', amount: 9900, merchant: '넷플릭스', category: '문화·구독'
    });
  });
  test('21 자동이체 55,000원 (이체가 아니라 지출)', function () {
    expectTx('자동이체 55,000원', {
      type: 'expense', amount: 55000, merchant: '', category: '기타', memo: '자동이체'
    });
  });
  test('22 자동이체 · 가맹점(보험)', function () {
    expectTx('자동이체 55,000원 · 삼성화재', {
      type: 'expense', amount: 55000, merchant: '삼성화재', category: '기타', memo: ''
    });
  });

  console.log('\n[6] 빠른 한 줄 수동 입력');
  test('23 커피 4500', function () {
    expectTx('커피 4500', {
      type: 'expense', amount: 4500, merchant: '커피', category: '카페·간식', origin: 'quick'
    });
  });
  test('24 점심 12,000', function () {
    expectTx('점심 12,000', {
      type: 'expense', amount: 12000, merchant: '점심', category: '식비', origin: 'quick'
    });
  });
  test('25 월급 +250000', function () {
    expectTx('월급 +250000', {
      type: 'income', amount: 250000, merchant: '월급', category: '수입', origin: 'quick'
    });
  });
  test('26 4500 스타벅스', function () {
    expectTx('4500 스타벅스', {
      type: 'expense', amount: 4500, merchant: '스타벅스', category: '카페·간식', origin: 'quick'
    });
  });
  test('27 택시 13,400', function () {
    expectTx('택시 13,400', {
      type: 'expense', amount: 13400, merchant: '택시', category: '교통', origin: 'quick'
    });
  });
  test('28 -5000 간식', function () {
    expectTx('-5000 간식', {
      type: 'expense', amount: 5000, merchant: '간식', category: '카페·간식', origin: 'quick'
    });
  });
  test('29 +100000 용돈', function () {
    expectTx('+100000 용돈', {
      type: 'income', amount: 100000, merchant: '용돈', category: '수입', origin: 'quick'
    });
  });
  test('30 커피4500 (붙여 쓰기)', function () {
    expectTx('커피4500', {
      type: 'expense', amount: 4500, merchant: '커피', category: '카페·간식', origin: 'quick'
    });
  });
  test('31 4,500원 편의점', function () {
    expectTx('4,500원 편의점', {
      type: 'expense', amount: 4500, merchant: '편의점', category: '편의점·마트', origin: 'quick'
    });
  });

  console.log('\n[7] 광고 · 비거래 알림 필터');
  test('32 퀴즈 이벤트 → 무시', function () {
    expectIgnored('[토스] 퀴즈 풀고 최대 5,000원 받아가세요', 'promo');
  });
  test('33 할인 이벤트 → 무시', function () {
    expectIgnored('토스페이 5% 할인 이벤트가 시작됐어요', 'promo');
  });
  test('34 캐시백 → 무시', function () {
    expectIgnored('이번 달 카드 캐시백 최대 3만원', 'promo');
  });
  test('35 신규 가입 혜택 → 무시', function () {
    expectIgnored('토스뱅크 신규 가입하고 5,000원 받아가세요', 'promo');
  });
  test('36 소비 리포트 → 무시', function () {
    expectIgnored('토스뱅크 이번 달 소비 리포트가 도착했어요', 'promo');
  });
  test('37 만보기 포인트 → 무시', function () {
    expectIgnored('만보기 5,000걸음 달성! 포인트 받아가세요', 'promo');
  });
  test('38 약관 변경 안내 → 무시', function () {
    expectIgnored('토스뱅크 이용약관이 변경되었어요', 'promo');
  });
  test('39 점검 안내 → 무시', function () {
    expectIgnored('토스뱅크 정기 점검 안내', 'promo');
  });
  test('40 광고 대출 한도 → 무시', function () {
    expectIgnored('[광고] 토스뱅크 대출 한도 최대 5억원', 'promo');
  });
  test('41 3명에게 5,000원 증정 → 무시', function () {
    expectIgnored('토스뱅크 3명에게 5,000원 쏜다', 'promo');
  });
  test('42 금액 없는 인사말 → no_amount', function () {
    expectIgnored('안녕하세요', 'no_amount');
  });
  test('43 금액은 있지만 거래가 아님 → unrelated', function () {
    expectIgnored('토스뱅크 2027년 목표 100,000원', 'unrelated', { quick: false });
  });
  test('44 알림 전용 모드(quick:false)에서는 한 줄 입력도 무시', function () {
    var r = P.parseNotification('커피 4500', { quick: false });
    assertEqual(r.ignored, true, 'ignored');
  });
  test('45 광고에 금액이 있어도 알림 모드에서 무시', function () {
    var r = P.parseNotification('토스뱅크 10명에게 10,000원 지급', { quick: false });
    assertEqual(r.ignored, true, 'ignored');
  });

  console.log('\n[8] 부가 기능 — 다중 줄 · 중복 방지 · 카테고리');
  test('46 parseMany 여러 줄 처리', function () {
    var list = P.parseMany('[토스뱅크] 12,500원 결제 · 스타벅스\n\n홍길동님에게 30,000원 보냈어요\n토스페이 5% 할인 이벤트');
    assertEqual(list.length, 3, 'count');
    assertEqual(list[0].ignored, false, '0 ignored');
    assertEqual(list[1].type, 'transfer_out', '1 type');
    assertEqual(list[2].ignored, true, '2 ignored');
  });
  test('47 중복 방지: 2분 이내 같은 금액·유형·가맹점', function () {
    var now = 1767230000000;
    var first = { type: 'expense', amount: 12500, merchant: '스타벅스', createdAt: now };
    var same = { type: 'expense', amount: 12500, merchant: '스타벅스' };
    assertEqual(P.isDuplicate([first], same, now + 30000), true, 'within 2min');
    assertEqual(P.isDuplicate([first], same, now + 121000), false, 'after 2min');
    var diff = { type: 'expense', amount: 12500, merchant: 'GS25' };
    assertEqual(P.isDuplicate([first], diff, now + 1000), false, 'different merchant');
  });
  test('48 지문(fingerprint)은 유형·금액·가맹점 기준', function () {
    assertEqual(P.fingerprint({ type: 'expense', amount: '12500', merchant: ' 스타벅스 ' }), 'expense|12500|스타벅스', 'fingerprint');
  });
  test('49 makeId는 tx_ 로 시작하고 매번 다르다', function () {
    var a = P.makeId(1767230000000, { type: 'expense', amount: 4500, merchant: '커피', raw: '커피 4500' });
    var b = P.makeId(1767230000000, { type: 'expense', amount: 4500, merchant: '커피', raw: '커피 4500' });
    assertTrue(/^tx_/.test(a), 'prefix');
    assertTrue(a !== b, 'unique');
  });
  test('50 카테고리 직접 분류', function () {
    assertEqual(P.categorize('스타벅스', 'expense'), '카페·간식', 'starbucks');
    assertEqual(P.categorize('GS25', 'expense'), '편의점·마트', 'gs25');
    assertEqual(P.categorize('CGV', 'expense'), '문화·구독', 'cgv');
    assertEqual(P.categorize('약국', 'expense'), '의료·건강', 'pharmacy');
    assertEqual(P.categorize('아무데나', 'expense'), '기타', 'unknown');
    assertEqual(P.categorize('홍길동', 'transfer_out'), '이체', 'transfer');
    assertEqual(P.categorize('급여', 'income'), '수입', 'income');
  });
  test('51 취소(+)와 지출(−)의 signedAmount 부호', function () {
    var r1 = P.parseNotification('12,500원 결제 · 스타벅스');
    var r2 = P.parseNotification('12,500원 결제 취소 · 스타벅스');
    assertEqual(r1.signedAmount, -12500, 'expense signed');
    assertEqual(r2.signedAmount, 12500, 'refund signed');
  });
  test('52 원문(raw)은 정리된 원래 문구를 보존', function () {
    var r = P.parseNotification('  [토스뱅크]   12,500원   결제 · 스타벅스  ');
    assertEqual(r.raw, '[토스뱅크] 12,500원 결제 · 스타벅스', 'raw');
  });

  console.log('\n[9] 저축 · 헌금 카테고리와 청약 자동 저축 (v2.0.1)');
  test('53 카테고리 12종 — 저축·헌금 메타(이모지·색)· VERSION 2.0.1', function () {
    assertEqual(P.VERSION, '2.0.1', 'version');
    assertEqual(P.CATEGORIES.length, 12, 'category count');
    assertEqual(P.CATEGORY_META['저축'].id, '저축', 'savings meta');
    assertEqual(P.CATEGORY_META['저축'].emoji, '🏦', 'savings emoji');
    assertEqual(P.CATEGORY_META['저축'].color, '#0EA5E9', 'savings color');
    assertEqual(P.CATEGORY_META['헌금'].emoji, '⛪', 'offering emoji');
    assertEqual(P.CATEGORY_META['헌금'].color, '#D97706', 'offering color');
    var ids = P.CATEGORIES.map(function (c) { return c.id; });
    ['식비', '카페·간식', '편의점·마트', '교통', '쇼핑', '문화·구독', '의료·건강', '저축', '헌금', '이체', '수입', '기타'].forEach(function (id) {
      assertTrue(ids.indexOf(id) !== -1, 'missing category ' + id);
    });
  });
  test('54 저축 자동 분류 키워드', function () {
    ['저축', '적금', '청약', '주택청약', '예금', '자유적금', '정기적금', '세이프박스', '저금통', '모으기', '파킹통장'].forEach(function (kw) {
      assertEqual(P.categorize(kw + ' 상품', 'expense'), '저축', kw);
    });
  });
  test('55 헌금 자동 분류 키워드', function () {
    ['헌금', '십일조', '감사헌금', '주일헌금', '선교헌금', '건축헌금', '구제헌금', '교회'].forEach(function (kw) {
      assertEqual(P.categorize(kw + ' 안내', 'expense'), '헌금', kw);
    });
  });
  test('56 송금·이체·입금 우선순위 — 저축·헌금 > 이체/수입, 일반 지출은 그대로', function () {
    assertEqual(P.categorize('주택청약', 'transfer_out'), '저축', 'savings transfer');
    assertEqual(P.categorize('십일조', 'transfer_out'), '헌금', 'offering transfer');
    assertEqual(P.categorize('청약저축', 'transfer_in'), '저축', 'savings transfer in');
    assertEqual(P.categorize('교회헌금', 'income'), '헌금', 'offering income');
    assertEqual(P.categorize('홍길동', 'transfer_out'), '이체', 'plain transfer stays 이체');
    assertEqual(P.categorize('급여', 'income'), '수입', 'plain income stays 수입');
    assertEqual(P.categorize('교회 앞 식당', 'expense'), '식비', 'normal keyword first for expense');
    assertEqual(P.categorize('적금', 'expense'), '저축', 'expense savings');
  });
  test('57 알림 파싱 — 적금·청약·세이프박스·십일조·교회 송금', function () {
    expectTx('토스뱅크 300,000원 자동이체 · 적금', { type: 'expense', amount: 300000, merchant: '적금', category: '저축' });
    expectTx('청약저축 자동이체 20,000원', { type: 'expense', amount: 20000, merchant: '청약저축', category: '저축' });
    expectTx('토스뱅크 90,000원 출금 · 세이프박스', { type: 'transfer_out', amount: 90000, merchant: '세이프박스', category: '저축' });
    expectTx('토스뱅크 50,000원 송금 · 십일조', { type: 'transfer_out', amount: 50000, merchant: '십일조', category: '헌금' });
    expectTx('교회 100,000원 이체', { type: 'transfer_out', amount: 100000, merchant: '교회', category: '헌금' });
    expectTx('김목사님께 100,000원 헌금 송금', { type: 'transfer_out', amount: 100000, merchant: '김목사', category: '헌금' });
    expectTx('주일헌금 50,000원 송금', { type: 'transfer_out', amount: 50000, merchant: '주일헌금', category: '헌금' });
  });
  test('58 한 줄 빠른 입력 — 저축·헌금', function () {
    expectTx('저축 100000', { type: 'expense', amount: 100000, merchant: '저축', category: '저축', origin: 'quick' });
    expectTx('적금 300000', { type: 'expense', amount: 300000, category: '저축', origin: 'quick' });
    expectTx('청약 200000', { type: 'expense', amount: 200000, category: '저축', origin: 'quick' });
    expectTx('헌금 10000', { type: 'expense', amount: 10000, category: '헌금', origin: 'quick' });
    expectTx('십일조 50000', { type: 'expense', amount: 50000, category: '헌금', origin: 'quick' });
    expectTx('주일 헌금 5000', { type: 'expense', amount: 5000, category: '헌금', origin: 'quick' });
  });
  test('59 청약 자동 이동 원본 판별 — 출금성 + 청약 문구만', function () {
    assertEqual(P.isSavingsMoveSource({ type: 'expense', amount: 20000, merchant: '청약저축', raw: '청약저축 자동이체 20,000원', wallet: 'toss' }), true, 'expense savings');
    assertEqual(P.isSavingsMoveSource({ type: 'transfer_out', amount: 100000, merchant: '', raw: '[주택청약] 100,000원 출금', wallet: 'toss' }), true, 'transfer_out raw tag');
    assertEqual(P.isSavingsMoveSource({ type: 'expense', amount: 50000, merchant: '청약통장 납입', raw: '', wallet: 'toss' }), true, 'merchant keyword');
    assertEqual(P.isSavingsMoveSource({ type: 'expense', amount: 50000, merchant: '생활비', memo: '청약 아님', raw: '', wallet: 'toss' }), true, 'memo keyword');
    assertEqual(P.isSavingsMoveSource({ type: 'refund', amount: 5000, merchant: '청약', raw: '청약 5,000원 결제 취소', wallet: 'toss' }), false, 'refund excluded');
    assertEqual(P.isSavingsMoveSource({ type: 'income', amount: 30000, merchant: '청약저축', raw: '청약저축 30,000원 입금', wallet: 'toss' }), false, 'income excluded');
    assertEqual(P.isSavingsMoveSource({ type: 'expense', amount: 100000, merchant: '청약', raw: '', wallet: 'savings' }), false, 'savings wallet excluded');
    assertEqual(P.isSavingsMoveSource({ type: 'transfer_out', amount: 100000, merchant: '청약으로 이동', raw: '지갑 이동 · 토스 → 청약 100,000원', wallet: 'toss' }), false, 'already wallet transfer');
    assertEqual(P.isSavingsMoveSource({ type: 'expense', amount: 12000, merchant: '스타벅스', raw: '[토스뱅크] 12,500원 결제 · 스타벅스', wallet: 'toss' }), false, 'unrelated');
  });
  test('60 buildSavingsPair — 토스 출금 + 청약 입금 짝, 중복 방지', function () {
    var src = { id: 'tx_src_1', date: '2027-01-02', time: '10:00', type: 'expense', amount: 20000, merchant: '청약저축', category: '저축', memo: '', raw: '청약저축 자동이체 20,000원', createdAt: 1767230000000, excludeBudget: false, wallet: 'toss', source: 'webhook' };
    var pair = P.buildSavingsPair(src);
    assertEqual(pair.out.type, 'transfer_out', 'out type');
    assertEqual(pair.out.wallet, 'toss', 'out wallet');
    assertEqual(pair.out.category, '저축', 'out category');
    assertEqual(pair.out.id, 'tx_src_1', 'out keeps id');
    assertEqual(pair.inn.type, 'transfer_in', 'in type');
    assertEqual(pair.inn.wallet, 'savings', 'in wallet');
    assertEqual(pair.inn.category, '저축', 'in category');
    assertEqual(pair.inn.amount, 20000, 'in amount');
    assertEqual(pair.inn.excludeBudget, true, 'in excludeBudget');
    assertEqual(pair.inn.createdAt, pair.out.createdAt, 'same createdAt');
    assertEqual(pair.inn.raw, pair.out.raw, 'same raw');
    assertTrue(/^지갑 이동/.test(pair.out.raw), 'raw starts with 지갑 이동');
    assertTrue(pair.inn.raw.indexOf('청약저축 자동이체 20,000원') !== -1, 'original raw kept');
    assertTrue(pair.inn.id !== pair.out.id && /^tx_sav_/.test(pair.inn.id), 'deterministic in id');
    assertEqual(P.isSavingsPairRow(pair.out), true, 'pair row detected');
    assertEqual(P.hasSavingsPair([], src), false, 'no pair yet');
    assertEqual(P.hasSavingsPair([pair.out, pair.inn], src, src.createdAt + 1000, 120000), true, 'existing pair detected');
    assertEqual(P.isDuplicate([pair.out, pair.inn], src, src.createdAt + 1000, 120000), true, 'same notification duplicate after pair');
    assertEqual(P.isDuplicate([pair.out, pair.inn], src, src.createdAt + 130000, 120000), false, 'after window ok');
  });

  console.log('\n========================================');
  console.log('결과: 통과 ' + passed + '건 / 실패 ' + failed + '건 (전체 ' + (passed + failed) + '건)');
  if (failed > 0) {
    console.log('실패 목록:');
    failures.forEach(function (f) { console.log('  - ' + f); });
    if (typeof process !== 'undefined' && process.exit) process.exit(1);
    else throw new Error('테스트 실패 ' + failed + '건');
  }
  console.log('모든 테스트를 통과했어요! ✅');
})();

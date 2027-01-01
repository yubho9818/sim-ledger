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

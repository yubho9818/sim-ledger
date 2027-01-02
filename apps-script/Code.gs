/*
 * 심동섭 가계부 — Google Apps Script 웹 앱 (Code.gs)
 * ==================================================================
 * 사용법은 README.md 를 참고하세요.
 *   1) Google 스프레드시트 → 확장 프로그램 → Apps Script
 *   2) 기본 Code.gs 내용을 모두 지우고 이 파일 전체를 붙여넣기 → 저장
 *   3) 함수 선택에서 setupSheet 실행 → 실행 로그에서 보안 토큰 복사
 *   4) 배포 → 새 배포 → 웹 앱 → 실행 계정: 나 / 액세스 권한: 모든 사용자 → 배포
 *   5) 나온 웹 앱 URL(.../exec)을 앱 [설정]에 입력
 * ==================================================================
 */

/*!
 * 심동섭 가계부 — 토스(Toss) 알림 전용 파서 v2.0.1
 * ------------------------------------------------------------
 * · 브라우저(index.html)와 Google Apps Script(apps-script/Code.gs)에서 그대로 쓰는 순수 JS
 * · 외부 라이브러리 없음 · DOM 의존 없음
 *
 * 사용 예:
 *   TossParser.parseNotification('[토스뱅크] 12,500원 결제 · 스타벅스')
 *   → { ok:true, ignored:false, type:'expense', amount:12500, merchant:'스타벅스', category:'카페·간식', ... }
 *
 *   TossParser.parseNotification('토스페이 5% 할인 이벤트')
 *   → { ok:false, ignored:true, reason:'promo', ... }
 *
 *   TossParser.parseNotification('커피 4500', { quick: true })
 *   → { ok:true, ignored:false, type:'expense', amount:4500, merchant:'커피', category:'카페·간식', origin:'quick' }
 */
(function (root) {
  'use strict';

  const VERSION = '2.0.1';

  /* ------------------------------------------------------------------
   * 1. 카테고리 · 거래 유형 정의
   * ------------------------------------------------------------------ */
  const CATEGORIES = [
    { id: '식비', emoji: '🍚', color: '#FF7A45' },
    { id: '카페·간식', emoji: '☕', color: '#FFB020' },
    { id: '편의점·마트', emoji: '🏪', color: '#22C55E' },
    { id: '교통', emoji: '🚌', color: '#3B82F6' },
    { id: '쇼핑', emoji: '🛍️', color: '#A855F7' },
    { id: '문화·구독', emoji: '🎬', color: '#EC4899' },
    { id: '의료·건강', emoji: '💊', color: '#14B8A6' },
    { id: '저축', emoji: '🏦', color: '#0EA5E9' },
    { id: '헌금', emoji: '⛪', color: '#D97706' },
    { id: '이체', emoji: '🔁', color: '#8B95A1' },
    { id: '수입', emoji: '💰', color: '#3182F6' },
    { id: '기타', emoji: '📌', color: '#6B7684' }
  ];

  const CAT_MAP = {};
  CATEGORIES.forEach(function (c) { CAT_MAP[c.id] = c; });

  // sign: -1 이면 지출(순지출 증가), +1 이면 돈이 들어오거나 지출을 줄이는 항목
  const TYPE_META = {
    expense: { id: 'expense', label: '지출', sign: -1 },
    refund: { id: 'refund', label: '결제 취소', sign: +1 },
    income: { id: 'income', label: '수입', sign: +1 },
    transfer_out: { id: 'transfer_out', label: '이체·출금', sign: -1 },
    transfer_in: { id: 'transfer_in', label: '이체·입금', sign: +1 }
  };

  /* ------------------------------------------------------------------
   * 2. 자동 카테고리 분류 키워드
   * ------------------------------------------------------------------ */
  const CATEGORY_KEYWORDS = {
    '식비': [
      '배달의민족', '배민', '요기요', '쿠팡이츠', '땡겨요', '위메프오', '식당', '김밥', '분식', '라면',
      '국밥', '찌개', '백반', '한식', '중식', '일식', '양식', '치킨', '피자', '버거', '햄버거',
      '롯데리아', '맥도날드', '버거킹', 'KFC', '서브웨이', '샌드위치', '초밥', '스시', '고기', '삼겹',
      '갈비', '곱창', '족발', '보쌈', '떡볶이', '튀김', '만두', '돈까스', '카레', '덮밥', '비빔밥',
      '냉면', '칼국수', '우동', '소바', '파스타', '스테이크', '샐러드', '포케', '점심', '저녁',
      '아침', '야식', '외식', '밥', '반찬', '도시락'
    ],
    '카페·간식': [
      '스타벅스', '메가커피', '컴포즈커피', '컴포즈', '빽다방', '투썸플레이스', '투썸', '이디야', '커피',
      '카페', '할리스', '탐앤탐스', '매머드', '엔제리너스', '폴바셋', '블루보틀', '커피빈', '파스쿠찌',
      '더벤티', '쉐이크쉑', '베이커리', '파리바게뜨', '뚜레쥬르', '던킨', '크리스피', '노티드', '빵',
      '케이크', '디저트', '아이스크림', '배스킨', '베라', 'BR31', '젤라또', '와플', '도넛', '마카롱',
      '공차', '요거트', '스무디', '주스', '간식', '초콜릿', '쿠키'
    ],
    '편의점·마트': [
      'GS25', '지에스25', 'CU', '씨유', '세븐일레븐', '7-ELEVEN', '이마트24', '미니스톱', '편의점',
      '이마트', '홈플러스', '롯데마트', '하나로마트', '농협하나로', '코스트코', '트레이더스', '마트',
      '슈퍼', '정육', '청과', '마켓컬리', '컬리', '오아시스', '쓱닷컴', 'SSG'
    ],
    '교통': [
      '택시', '카카오T', '우버', '버스', '지하철', '티머니', '후불교통', '코레일', 'SRT', 'KTX',
      '무궁화', '고속버스', '시외버스', '주유', '주유소', 'GS칼텍스', 'SK에너지', 'S-OIL', '에쓰오일',
      '현대오일뱅크', '오일뱅크', '알뜰주유', '쏘카', '그린카', '따릉이', '하이패스', '주차',
      '공영주차', '톨게이트', '렌터카', '대리운전', '킥보드', '씽씽', '지쿠'
    ],
    '쇼핑': [
      '쿠팡', '네이버쇼핑', '스마트스토어', '무신사', '29CM', '지그재그', '에이블리', '브랜디',
      '다이소', '올리브영', '유니클로', '무인양품', 'MUJI', '자라', 'ZARA', 'H&M', '아디다스',
      '나이키', '뉴발란스', '아울렛', '백화점', '롯데백화점', '신세계', '현대백화점', '이마트몰',
      '쇼핑', '패션', '의류', '화장품', '생활용품', '문구', '교보문고', '알라딘', 'YES24', '예스24',
      '영풍문고', '오늘의집', '번개장터', '애플스토어'
    ],
    '문화·구독': [
      '넷플릭스', '유튜브', 'YouTube', '유튜브프리미엄', '스포티파이', '멜론', '지니뮤직', '바이브',
      '왓챠', '티빙', '웨이브', '쿠팡플레이', '디즈니', '애플뮤직', 'Apple', 'iCloud', '아이클라우드',
      'ChatGPT', '챗지피티', '클로드', 'Claude', '구글원', 'Google One', 'CGV', '메가박스',
      '롯데시네마', '영화', '시네마', '공연', '콘서트', '예매', '인터파크', '티켓링크', '게임', '스팀',
      'Steam', '넥슨', '엔씨', '스마일게이트', '블리자드', '구독', '스트리밍', '밀리의서재', '리디',
      '윌라', '오디오북'
    ],
    '의료·건강': [
      '약국', '병원', '의원', '치과', '한의원', '클리닉', '내과', '외과', '정형외과', '피부과', '안과',
      '이비인후과', '소아과', '산부인과', '비뇨기과', '신경외과', '정신건강', '건강검진', '검진',
      '물리치료', '처방', '조제', '의료', '헬스', '필라테스', '요가', '수영장', '수영', '국민체육',
      '체육센터', '스포츠센터', '다이어트', '영양제', '비타민', '유산균', '홍삼', '마사지', '안마', '사우나'
    ],
    '저축': [
      '저축', '적금', '청약', '주택청약', '예금', '자유적금', '정기적금', '세이프박스', '저금통', '모으기',
      '파킹통장'
    ],
    '헌금': [
      '헌금', '십일조', '감사헌금', '주일헌금', '선교헌금', '건축헌금', '구제헌금', '교회'
    ]
  };

  // 키워드 스캔 순서 (쿠팡이츠→식비, 쿠팡→쇼핑처럼 앞선 카테고리가 우선)
  // 저축·헌금은 일반 지출 키워드 뒤에 두어 '교회 앞 식당' 같은 문구는 식비로 남게 한다.
  const CATEGORY_SCAN_ORDER = ['식비', '카페·간식', '편의점·마트', '교통', '쇼핑', '문화·구독', '의료·건강', '저축', '헌금'];
  // 송금·이체·입금 문구라도 문구 키워드로 먼저 분류하는 카테고리 (이체·수입보다 우선)
  const PRIORITY_CATEGORY_IDS = ['저축', '헌금'];

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // 짧은 영문 키워드(CU, KTX, CGV 등)는 단어 경계로 매칭해 오탐을 줄인다.
  function compileCategoryRules() {
    const rules = [];
    const all = {};
    CATEGORIES.forEach(function (c) { all[c.id] = { regexes: [], words: [] }; });
    CATEGORY_SCAN_ORDER.forEach(function (catId) {
      const list = CATEGORY_KEYWORDS[catId] || [];
      list.forEach(function (rawKw) {
        const kw = String(rawKw).toLowerCase();
        const isAsciiShort = /^[a-z0-9&+\-.]+$/.test(kw) && kw.length <= 6;
        if (isAsciiShort) {
          const pattern = kw.replace(/\s+/g, '\\s*');
          all[catId].regexes.push(new RegExp('(?:^|[^a-z0-9])' + pattern + '(?:[^a-z0-9]|$)'));
        } else {
          all[catId].words.push(kw.replace(/\s+/g, ''));
        }
      });
    });
    CATEGORY_SCAN_ORDER.forEach(function (catId) {
      rules.push({ id: catId, regexes: all[catId].regexes, words: all[catId].words });
    });
    return rules;
  }

  const CATEGORY_RULES = compileCategoryRules();
  const PRIORITY_RULES = CATEGORY_RULES.filter(function (rule) {
    return PRIORITY_CATEGORY_IDS.indexOf(rule.id) !== -1;
  });

  function matchCategoryRules(rules, haySpaced, hayCompact) {
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      for (let j = 0; j < rule.regexes.length; j++) {
        if (rule.regexes[j].test(haySpaced)) return rule.id;
      }
      for (let k = 0; k < rule.words.length; k++) {
        if (rule.words[k] && hayCompact.indexOf(rule.words[k]) !== -1) return rule.id;
      }
    }
    return '';
  }

  function categorize(textOrMerchant, type) {
    const source = String(textOrMerchant == null ? '' : textOrMerchant);
    const isTransfer = (type === 'transfer_out' || type === 'transfer_in');
    const isIncome = (type === 'income');
    if (!source.trim()) return isTransfer ? '이체' : (isIncome ? '수입' : '기타');
    const haySpaced = source.toLowerCase().replace(/\s+/g, ' ');
    const hayCompact = haySpaced.replace(/\s+/g, '');
    // 송금·이체·입금으로 들어와도 '저축'(적금·청약 등)과 '헌금'(십일조·교회 등) 문구는 우선 분류한다.
    if (isTransfer || isIncome) {
      const priority = matchCategoryRules(PRIORITY_RULES, haySpaced, hayCompact);
      if (priority) return priority;
    }
    if (isTransfer) return '이체';
    if (isIncome) return '수입';
    return matchCategoryRules(CATEGORY_RULES, haySpaced, hayCompact) || '기타';
  }

  /* ------------------------------------------------------------------
   * 3. 비거래(광고·안내) 알림 필터
   * ------------------------------------------------------------------ */
  const PROMO_PATTERNS = [
    '이벤트', '퀴즈', '응모', '당첨', '경품', '쿠폰', '캐시백', '포인트', '적립',
    '출석', '만보기', '미션', '혜택', '초대', '추천', '가입', '웰컴', '광고', '프로모션',
    '할인', '특가', '세일', '특판', '대출', '한도', '운세', '리포트', '투표', '테스트',
    '신용점수', '금리', '증정', '지급', '쏜다', '쏩니다', '받아가세요', '받아가실', '받으세요',
    '챙겨', '놓치지', '확인해\\s*보세요', '확인하세요', '알려드려요', '안내드려요', '안내', '공지',
    '약관', '점검', '업데이트', '알림\\s*설정', '설정에서', '보안', '인증번호', '로그인', '비밀번호',
    '영수증', '명세서', '청구서', '결제일', '오픈\\s*기념', '런칭', '첫\\s*결제', '첫\\s*송금',
    '제휴', '복권', '로또', '투자', '환전', '해외송금'
  ];
  const PROMO_RE = new RegExp('(?:' + PROMO_PATTERNS.join('|') + ')');

  function isPromoText(text) {
    return PROMO_RE.test(String(text == null ? '' : text));
  }

  /* ------------------------------------------------------------------
   * 4. 공통 유틸
   * ------------------------------------------------------------------ */
  function normalizeText(input) {
    return String(input == null ? '' : input)
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/ {2,}/g, ' ')
      .trim();
  }

  function formatWon(n) {
    const v = Math.round(Number(n) || 0);
    const neg = v < 0;
    const s = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + s + '원';
  }

  function ignoredResult(reason, raw) {
    return { ok: false, ignored: true, reason: reason, raw: String(raw == null ? '' : raw) };
  }

  // "12,500원" 처럼 '원'이 붙은 금액만 찾는다. (알림 문구 파싱용)
  function findWonAmount(text) {
    const re = /(\d{1,3}(?:,\d{3})+|\d+)\s*원/g;
    const m = re.exec(text);
    if (!m) return null;
    const amount = parseInt(m[1].replace(/,/g, ''), 10);
    return { amount: amount, raw: m[0], index: m.index, length: m[0].length };
  }

  function sanitizeMerchant(value) {
    let m = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    m = m.replace(/^[\s"'“”‘’·|\-:：,]+/g, '').replace(/[\s"'“”‘’·|\-:：,.!~]+$/g, '');
    if (!m || m.length > 30) return '';
    if (/^[\d,]+$/.test(m)) return '';
    if (/^[\d,]+\s*원$/.test(m)) return '';
    return m;
  }

  /* ------------------------------------------------------------------
   * 5. 가맹점 추출
   * ------------------------------------------------------------------ */
  function extractMerchant(text, textNoAmount, amountInfo, personName) {
    if (personName) return sanitizeMerchant(personName);

    // (1) 금액 뒤 구분자: "12,500원 결제 · 스타벅스", "12,500원 결제 | GS25"
    const sepChars = '·|｜';
    const from = amountInfo ? amountInfo.index + amountInfo.length : 0;
    let sepIdx = -1;
    for (let i = from; i < text.length; i++) {
      if (sepChars.indexOf(text.charAt(i)) !== -1) { sepIdx = i; break; }
    }
    if (sepIdx === -1) {
      for (let j = 0; j < from; j++) {
        if (sepChars.indexOf(text.charAt(j)) !== -1) { sepIdx = j; break; }
      }
    }
    if (sepIdx !== -1) {
      const cand = sanitizeMerchant(text.slice(sepIdx + 1));
      if (cand) return cand;
    }

    // (2) 괄호: "토스페이 8,900원 결제 (배달의민족)"
    let pm = text.match(/\(([^()]{1,30})\)/);
    if (pm) {
      const cand = sanitizeMerchant(pm[1]);
      if (cand) return cand;
    }
    pm = text.match(/[\[【]([^\[\]【】]{1,30})[\]】]/);
    if (pm) {
      const cand = sanitizeMerchant(pm[1]);
      if (cand) return cand;
    }

    // (3) 거래 키워드 뒤에 붙은 가맹점: "토스뱅크 체크카드 4,500원 승인 메가커피"
    const verbTrailRe = /(?:승인취소|결제취소|정기결제|자동이체|결제|승인|입금|출금|이체|송금|구매|충전)\s+([^\s].{0,29})$/;
    const tm = textNoAmount.match(verbTrailRe);
    if (tm) {
      const cand = sanitizeMerchant(tm[1]);
      if (cand) return cand;
    }

    // (4) 남은 글에서 부가 표현을 걷어낸 뒤 가맹점으로 사용: "토스뱅크 이자 120원 입금" → "이자"
    let rest = textNoAmount;
    rest = rest.replace(/\[[^\]]*\]/g, ' ');
    rest = rest.replace(/(?:토스뱅크\s*체크카드|토스뱅크|토스페이먼츠|토스페이|토스카드|체크카드|토스)/g, ' ');
    rest = rest.replace(/(?:승인취소|결제취소|정기결제|자동이체|결제|승인|취소|입금|출금|이체|송금|구매|충전|완료|처리|되었어요|되었습니다|했습니다|했어요)/g, ' ');
    rest = rest.replace(/(?:님에게|님께|님이|님|으로|에서)/g, ' ');
    rest = rest.replace(/\s+/g, ' ').trim();
    rest = rest.replace(/^[\s,·|:\-]+/, '').replace(/[\s,·|:\-]+$/, '');
    if (rest) {
      const cand = sanitizeMerchant(rest);
      if (cand) return cand;
    }
    return '';
  }

  /* ------------------------------------------------------------------
   * 6. 빠른 한 줄 수동 입력: "커피 4500", "점심 12,000", "월급 +250000", "4500 스타벅스"
   * ------------------------------------------------------------------ */
  function tryQuickParse(text) {
    if (!text || text.length > 60) return null;
    if (/[\[\]]/.test(text)) return null;
    if (/(?:결제|승인|취소|입금|출금|이체|송금|보냈|받았|환불|정기결제|자동이체)/.test(text)) return null;

    let amount = null;
    let sign = 0;
    let rest = '';

    const amtRe = /(?:^|\s)([+\-])?(?:₩)?(\d{1,3}(?:,\d{3})+|\d+)\s*(원)?(?=\s|$)/;
    const m = text.match(amtRe);
    if (m) {
      amount = parseInt(m[2].replace(/,/g, ''), 10);
      sign = m[1] === '+' ? 1 : (m[1] === '-' ? -1 : 0);
      rest = (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).trim();
    } else {
      // "커피4500" 처럼 붙여 쓴 경우 (한글 뒤 숫자, 100원 이상만)
      const attached = text.match(/^(.+?[가-힣])\s*([+\-])?\s*(\d{1,3}(?:,\d{3})+|\d+)\s*(원)?$/);
      if (!attached) return null;
      amount = parseInt(attached[3].replace(/,/g, ''), 10);
      if (amount < 100) return null;
      sign = attached[2] === '+' ? 1 : (attached[2] === '-' ? -1 : 0);
      rest = attached[1].trim();
    }

    if (!amount || amount <= 0) return null;

    const merchant = sanitizeMerchant(rest);
    let type;
    if (sign > 0) type = 'income';
    else if (sign < 0) type = 'expense';
    else if (/(?:월급|급여|상여|보너스|성과급|이자|용돈|장학금|지원금|수당|배당|환급)/.test(merchant || text)) type = 'income';
    else type = 'expense';

    const category = type === 'income' ? '수입' : categorize(merchant || text, 'expense');
    const meta = TYPE_META[type];
    return {
      ok: true,
      ignored: false,
      type: type,
      amount: amount,
      signedAmount: meta.sign * amount,
      merchant: merchant,
      category: category,
      memo: '',
      raw: text,
      origin: 'quick'
    };
  }

  /* ------------------------------------------------------------------
   * 7. 메인 파서
   * ------------------------------------------------------------------ */
  function parseNotification(input, options) {
    const opts = options || {};
    const raw = String(input == null ? '' : input);
    const oneLine = normalizeText(raw);
    if (!oneLine) return ignoredResult('empty', raw);

    // 광고·혜택·포인트·안내 문구는 금액이 있어도 가계부에 넣지 않는다.
    if (PROMO_RE.test(oneLine)) return ignoredResult('promo', raw);

    // 맨 앞의 [토스뱅크] 같은 태그는 떼어 낸다.
    const tags = [];
    let text = oneLine;
    let tagMatch;
    const tagRe = /^\s*\[([^\]]{1,24})\]\s*/;
    while ((tagMatch = text.match(tagRe))) {
      tags.push(tagMatch[1].trim());
      text = text.slice(tagMatch[0].length);
    }
    text = text.trim();
    if (!text) return ignoredResult('empty', raw);

    let type = null;
    let personName = '';

    // (1) 결제 취소·환불
    if (/(?:결제\s*취소|결제취소|승인\s*취소|승인취소|취소\s*(?:완료|됨|되었|처리|접수)|부분\s*취소|환불|^취소(?:\s|$))/.test(text)) {
      type = 'refund';
    }

    // (2) 사람 간 송금·이체: "홍길동님이 50,000원 보냈어요", "김철수님께 10,000원 이체"
    if (!type) {
      const pm = text.match(/^([가-힣A-Za-z0-9._]{1,16})님(에게서|한테서|으로부터|께서|에게|한테|께|이)\s*/);
      if (pm) {
        const rest = text.slice(pm[0].length);
        const inParticle = /^(?:이|께서|에게서|한테서|으로부터)$/.test(pm[2]);
        const receiveVerb = /(?:받았|받음|받기|받으셨|입금되었|입금됐|들어왔|보내왔)/.test(rest);
        const sendVerb = /(?:보냈|보내셨|보내|송금|이체|입금|줬|주셨|보내줬)/.test(rest);
        if (receiveVerb) {
          type = 'transfer_in';
          personName = pm[1];
        } else if (sendVerb) {
          type = inParticle ? 'transfer_in' : 'transfer_out';
          personName = pm[1];
        }
      }
    }

    // (3) 수입: 급여·이자·입금
    if (!type) {
      const incomeKw = /(?:급여|월급|상여|보너스|성과급|이자|배당|장학금|지원금|보조금|용돈|수당|환급금)/;
      const incomeVerb = /(?:입금|들어왔|입금되었|입금됐|받았어요|받았습니다|받았어|받음|수취)/;
      const outgoing = /(?:출금|이체|송금|보냈|결제|승인)/;
      if (incomeKw.test(text) || (incomeVerb.test(text) && !outgoing.test(text))) type = 'income';
    }

    // (4) 출금·이체·송금 (자동이체는 결제로 본다)
    if (!type) {
      const withoutAuto = text.replace(/자동\s*이체/g, ' ');
      if (/(?:출금|이체|송금)/.test(withoutAuto) && !/입금/.test(withoutAuto)) type = 'transfer_out';
    }

    // (5) 결제·승인·정기결제·자동이체
    if (!type) {
      if (/(?:결제|승인|구매|충전|정기결제|자동이체|청구)/.test(text)) type = 'expense';
    }

    let amountInfo = findWonAmount(text);
    let baseText = text;
    if (!amountInfo) {
      amountInfo = findWonAmount(oneLine);
      baseText = oneLine;
    }

    // 거래 패턴을 못 찾았거나 '원' 금액이 없는 한 줄 입력("월급 +250000" 등)이면 빠른 한 줄 입력으로 시도
    if (!type || !amountInfo) {
      if (opts.quick !== false) {
        const quick = tryQuickParse(text);
        if (quick) return quick;
      }
    }
    if (!type) return ignoredResult(amountInfo ? 'unrelated' : 'no_amount', raw);

    if (!amountInfo || !(amountInfo.amount > 0)) return ignoredResult('no_amount', raw);

    const textNoAmount = baseText.replace(amountInfo.raw, ' ');
    const merchant = extractMerchant(text, textNoAmount, amountInfo, personName);
    let memo = '';
    if (!merchant) {
      if (/자동이체/.test(text)) memo = '자동이체';
      else if (/정기결제/.test(text)) memo = '정기결제';
    }
    // 사람 이름만 가맹점으로 뽑힌 송금·이체·입금이라도 원문에 저축·헌금 문구가 있으면 그 카테고리로
    const categorySource = (type === 'transfer_out' || type === 'transfer_in' || type === 'income')
      ? ((merchant ? merchant + ' ' : '') + text)
      : (merchant || text);
    const category = categorize(categorySource, type);
    const meta = TYPE_META[type];
    return {
      ok: true,
      ignored: false,
      type: type,
      amount: amountInfo.amount,
      signedAmount: meta.sign * amountInfo.amount,
      merchant: merchant,
      category: category,
      memo: memo,
      raw: oneLine,
      origin: 'notification'
    };
  }

  // 여러 줄을 한 번에 (붙여넣기 시트용). 빈 줄은 건너뛴다.
  function parseMany(input, options) {
    const lines = String(input == null ? '' : input).split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      out.push(parseNotification(line, options));
    }
    return out;
  }

  /* ------------------------------------------------------------------
   * 8. 중복 방지 · ID 생성
   * ------------------------------------------------------------------ */
  function hashString(str) {
    const s = String(str == null ? '' : str);
    let h = 5381;
    for (let i = 0; i < s.length; i++) {
      h = ((h * 33) + s.charCodeAt(i)) | 0;
    }
    return (h >>> 0).toString(36) + s.length.toString(36);
  }

  function normMerchant(m) {
    return String(m == null ? '' : m).trim().toLowerCase().replace(/\s+/g, ' ');
  }

  // 금액·유형·가맹점 기준 지문(같은 알림이 두 번 들어왔는지 비교하는 데 쓴다)
  function fingerprint(item) {
    const p = item || {};
    return [String(p.type || ''), Math.round(Number(p.amount) || 0), normMerchant(p.merchant)].join('|');
  }

  function makeId(nowMs, parsed) {
    const t = typeof nowMs === 'number' ? nowMs : Date.now();
    const seed = (parsed ? fingerprint(parsed) + '|' + (parsed.raw || '') : '') + '|' + t + '|' + Math.random();
    return 'tx_' + t.toString(36) + '_' + hashString(seed).slice(0, 8);
  }

  // 같은 알림 문구인지 비교 (청약 자동 이동처럼 저장 시 유형·가맹점이 바뀐 행도 찾아내기 위함)
  function sameRawText(a, b) {
    const x = normalizeText(a);
    const y = normalizeText(b);
    if (!x || !y) return false;
    return x === y || x.indexOf(y) !== -1 || y.indexOf(x) !== -1;
  }

  // 최근 windowMs(기본 2분) 안에 같은 금액·유형·가맹점 기록이 있으면 중복으로 본다.
  // 저장된 행의 원문이 같은 알림 문구를 품고 있고 금액도 같으면 중복으로 본다.
  function isDuplicate(list, candidate, nowMs, windowMs) {
    const win = typeof windowMs === 'number' ? windowMs : 120000;
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const fp = fingerprint(candidate);
    const candAmount = Math.round(Number(candidate && candidate.amount) || 0);
    const candRaw = candidate ? candidate.raw : '';
    const arr = list || [];
    for (let i = 0; i < arr.length; i++) {
      const tx = arr[i];
      if (!tx) continue;
      let created = typeof tx.createdAt === 'number' ? tx.createdAt : Date.parse(tx.createdAt || '');
      if (isNaN(created)) continue;
      if (Math.abs(now - created) > win) continue;
      if (fingerprint(tx) === fp) return true;
      if (Math.round(Number(tx.amount) || 0) === candAmount && sameRawText(tx.raw, candRaw)) return true;
    }
    return false;
  }

  /* ------------------------------------------------------------------
   * 9. 청약 자동 저축 — 토스 출금 → 청약 지갑 입금 짝
   * ------------------------------------------------------------------ */
  const SAVINGS_KEYWORD = '청약';
  const WALLET_SAVINGS = 'savings';
  const TRANSFER_RAW_PREFIX = '지갑 이동';

  function normWalletId(v) {
    return String(v == null ? '' : v).trim().toLowerCase() === WALLET_SAVINGS ? WALLET_SAVINGS : 'toss';
  }

  // 출금성 거래(expense·transfer_out)의 가맹점·메모·원문에 '청약'이 있으면 토스→청약 자동 이동으로 본다.
  // 환불·취소·입금성 거래, 청약 지갑에서 나가는 거래, 이미 지갑 이동으로 만든 거래는 제외한다.
  function isSavingsMoveSource(tx) {
    if (!tx) return false;
    const type = String(tx.type || '');
    if (type !== 'expense' && type !== 'transfer_out') return false;
    if (normWalletId(tx.wallet) === WALLET_SAVINGS) return false;
    const raw = String(tx.raw || '');
    if (raw.indexOf(TRANSFER_RAW_PREFIX) === 0) return false;
    const hay = [tx.merchant, tx.memo, tx.raw].join(' ');
    return hay.indexOf(SAVINGS_KEYWORD) !== -1;
  }

  // 청약 자동 이동으로 만든 짝 거래인지 (지갑 이동 원문 + 저축 카테고리)
  function isSavingsPairRow(tx) {
    if (!tx) return false;
    if (tx.category !== '저축') return false;
    if (tx.type !== 'transfer_out' && tx.type !== 'transfer_in') return false;
    return String(tx.raw || '').indexOf(TRANSFER_RAW_PREFIX) === 0;
  }

  // 이미 같은 청약 이동 짝이 있는지 (원문 일치 또는 같은 생성시각·금액, 2분 중복 포함)
  function hasSavingsPair(list, tx, nowMs, windowMs) {
    if (!tx) return false;
    const arr = list || [];
    const amount = Math.round(Number(tx.amount) || 0);
    const raw = String(tx.raw || '');
    const createdAt = Number(tx.createdAt) || 0;
    const win = typeof windowMs === 'number' ? windowMs : 120000;
    const now = typeof nowMs === 'number' ? nowMs : (createdAt || Date.now());
    for (let i = 0; i < arr.length; i++) {
      const o = arr[i];
      if (!o) continue;
      if (tx.id && o.id && o.id === tx.id) continue;
      if (!isSavingsPairRow(o)) continue;
      if (Math.round(Number(o.amount) || 0) !== amount) continue;
      if (raw && sameRawText(o.raw, raw)) return true;
      const oCreated = Number(o.createdAt) || 0;
      if (createdAt > 0 && oCreated === createdAt) return true;
      if (Math.abs(now - oCreated) <= win) return true;
    }
    return false;
  }

  // 출금성 거래 하나를 토스 출금(transfer_out) + 청약 입금(transfer_in) 짝으로 바꾼다.
  // 두 행은 생성시각·금액·원문이 같아 지갑 이동 짝 삭제(findTransferPair)와 호환된다.
  function buildSavingsPair(tx) {
    const amount = Math.round(Number(tx.amount) || 0);
    const createdAt = Number(tx.createdAt) || Date.now();
    const sourceRaw = String(tx.raw || '').trim();
    const raw = TRANSFER_RAW_PREFIX + ' · 토스 → 청약 ' + formatWon(amount) + (sourceRaw ? ' · ' + sourceRaw : '');
    const merchant = sanitizeMerchant(tx.merchant) || '청약';
    const out = Object.assign({}, tx, {
      type: 'transfer_out',
      amount: amount,
      merchant: merchant,
      category: '저축',
      wallet: 'toss',
      raw: raw,
      createdAt: createdAt
    });
    const inId = 'tx_sav_' + hashString('savings|' + String(tx.id || '') + '|' + amount).slice(0, 10);
    const inn = {
      id: inId,
      date: tx.date,
      time: tx.time,
      type: 'transfer_in',
      amount: amount,
      merchant: '토스에서 이동',
      category: '저축',
      memo: tx.memo || '',
      raw: raw,
      createdAt: createdAt,
      excludeBudget: true,
      wallet: 'savings'
    };
    return { out: out, inn: inn };
  }

  /* ------------------------------------------------------------------
   * 10. 내보내기
   * ------------------------------------------------------------------ */
  const api = {
    VERSION: VERSION,
    CATEGORIES: CATEGORIES,
    CATEGORY_META: CAT_MAP,
    TYPE_META: TYPE_META,
    parseNotification: parseNotification,
    parse: parseNotification,
    parseMany: parseMany,
    quickParse: function (text) {
      const q = tryQuickParse(normalizeText(text));
      return q || ignoredResult('unrelated', text);
    },
    categorize: categorize,
    isPromoText: isPromoText,
    normalizeText: normalizeText,
    findWonAmount: findWonAmount,
    fingerprint: fingerprint,
    isDuplicate: isDuplicate,
    sameRawText: sameRawText,
    isSavingsMoveSource: isSavingsMoveSource,
    isSavingsPairRow: isSavingsPairRow,
    hasSavingsPair: hasSavingsPair,
    buildSavingsPair: buildSavingsPair,
    makeId: makeId,
    hash: hashString,
    formatWon: formatWon
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.TossParser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);


/* ==================================================================
 * 심동섭 가계부 — Google Apps Script 서버 파트 (v2.0.1)
 * ------------------------------------------------------------------
 * · 위쪽의 TossParser(parser.js와 동일)를 그대로 사용합니다.
 * · 이 파일 하나만 Apps Script 편집기에 붙여넣고 저장하면 끝!
 * · 시트 이름: Transactions
 * · 열: id, date, time, type, amount, merchant, category, memo, raw, createdAt, excludeBudget, wallet
 * · 설정 시트: Meta (key, value, updatedAt) — 지갑 이름·기준 잔액과 고정 지출 목록을 JSON으로 보관
 *   - 기존 11열 시트는 자동으로 12열 wallet을 추가하고 비어 있는 칸을 'toss'로 채웁니다.
 * ================================================================== */

const SHEET_NAME = 'Transactions';
const HEADERS = ['id', 'date', 'time', 'type', 'amount', 'merchant', 'category', 'memo', 'raw', 'createdAt', 'excludeBudget', 'wallet'];
const WALLET_IDS = ['toss', 'savings'];
const WALLET_DEFAULT_NAMES = { toss: '토스', savings: '청약' };
const META_SHEET_NAME = 'Meta';
const META_HEADERS = ['key', 'value', 'updatedAt'];
// 보안 토큰을 직접 정하고 싶으면 아래 따옴표 안에 문자열을 넣으세요. (예: 'my-secret-1234')
// 비워 두면 setupSheet()를 실행했을 때 자동으로 만들어지는 토큰을 사용합니다.
const SECURITY_TOKEN = '';
const TOKEN_PROP_KEY = 'SIM_LEDGER_TOKEN';
const TIMEZONE = 'Asia/Seoul';
const DEDUPE_WINDOW_MS = 2 * 60 * 1000; // 최근 2분 이내 같은 금액·유형·가맹점은 중복으로 무시
const APP_NAME = '심동섭 가계부';

/* ------------------------------------------------------------------
 * 1. 진입점 — doGet / doPost / setupSheet
 * ------------------------------------------------------------------ */

/**
 * GET 요청
 *   ?action=ping&token=...                 → 연결 테스트
 *   ?action=list&month=2027-01&token=...   → 내역 조회 (month 생략 시 전체) + meta(지갑·고정 지출)
 *   ?action=meta&token=...                 → 지갑 이름·기준 잔액 · 고정 지출 설정만 조회
 */
function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    const action = String(params.action || 'ping').trim().toLowerCase();
    const auth = checkToken_(params.token);
    if (!auth.ok) return jsonOut_(auth.body);

    if (action === 'ping') {
      return jsonOut_({
        ok: true, pong: true, app: APP_NAME, version: TossParser.VERSION,
        serverTime: nowIso_(), sheet: SHEET_NAME, schema: HEADERS.length,
        features: ['wallet', 'meta', 'fixedExpenses']
      });
    }
    if (action === 'list') {
      return jsonOut_({
        ok: true, app: APP_NAME, serverTime: nowIso_(),
        transactions: listTransactions_(params.month || ''),
        meta: readMeta_()
      });
    }
    if (action === 'meta' || action === 'getmeta') {
      return jsonOut_({ ok: true, app: APP_NAME, serverTime: nowIso_(), meta: readMeta_() });
    }
    return jsonOut_({ ok: false, error: 'unknown_action', message: '알 수 없는 요청이에요: ' + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: 'server_error', message: errorMessage_(err) });
  }
}

/**
 * POST 요청 — 아이폰 단축어 / 앱 공용
 *   JSON 본문: { token, action, text, title, date, time, item, id, month }
 *   action 생략 시: item 이 있으면 add, text 가 있으면 notify
 *
 *   action = 'notify' : text(토스 알림 문구)를 파싱해 시트에 기록 (중복 2분 무시, 지갑은 기본 'toss')
 *   action = 'add'    : item(앱에서 만든 내역)을 그대로 기록 (id 중복이면 건너뜀)
 *   action = 'update' : item.id 행을 수정
 *   action = 'delete' : id 행을 삭제
 *   action = 'list'   : doGet list 와 동일 (내역 + meta)
 *   action = 'meta'   : 지갑·고정 지출 설정 조회
 *   action = 'saveMeta' : 앱의 지갑 이름·기준 잔액·고정 지출 목록을 Meta 시트에 저장
 *   action = 'ping'   : 연결 테스트
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    const payload = readPayload_(e);
    if (!payload) return jsonOut_({ ok: false, error: 'bad_request', message: '요청 본문을 JSON으로 읽을 수 없어요.' });

    const suppliedToken = payload.token != null ? payload.token : (e && e.parameter ? e.parameter.token : '');
    const auth = checkToken_(suppliedToken);
    if (!auth.ok) return jsonOut_(auth.body);

    let action = String(payload.action || '').trim().toLowerCase();
    if (!action) {
      if (payload.item && typeof payload.item === 'object') action = 'add';
      else if (payload.text != null) action = 'notify';
      else action = 'ping';
    }

    if (action === 'ping') {
      return jsonOut_({
        ok: true, pong: true, app: APP_NAME, version: TossParser.VERSION,
        serverTime: nowIso_(), sheet: SHEET_NAME, schema: HEADERS.length,
        features: ['wallet', 'meta', 'fixedExpenses']
      });
    }

    if (action === 'meta' || action === 'getmeta') {
      return jsonOut_({ ok: true, app: APP_NAME, serverTime: nowIso_(), meta: readMeta_() });
    }

    lock.waitLock(15000);
    locked = true;
    ensureSheet_();

    if (action === 'list') {
      return jsonOut_({
        ok: true, app: APP_NAME, serverTime: nowIso_(),
        transactions: listTransactions_(payload.month || ''),
        meta: readMeta_()
      });
    }
    if (action === 'savemeta') return jsonOut_(handleSaveMeta_(payload));
    if (action === 'notify') return jsonOut_(handleNotify_(payload));
    if (action === 'add') return jsonOut_(handleAdd_(payload));
    if (action === 'update') return jsonOut_(handleUpdate_(payload));
    if (action === 'delete') return jsonOut_(handleDelete_(payload));
    return jsonOut_({ ok: false, error: 'unknown_action', message: '알 수 없는 요청이에요: ' + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: 'server_error', message: errorMessage_(err) });
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (ignore) {} }
  }
}

/**
 * 첫 설정용 헬퍼.
 * Apps Script 편집기에서 이 함수를 한 번 실행하면
 *  1) Transactions 시트와 헤더(12개 열, wallet 포함) · Meta 시트가 자동으로 만들어지고
 *  2) 보안 토큰이 생성되어 [실행 로그]에 표시됩니다.
 * 실행 로그(Ctrl+Enter)에서 "심동섭 가계부 보안 토큰: ..." 줄을 복사해
 * 앱 설정과 단축어 JSON의 token 값에 넣어 주세요.
 */
function setupSheet() {
  const ss = getSpreadsheet_();
  if (!ss) throw new Error('스프레드시트에 연결할 수 없어요. 시트의 [확장 프로그램 → Apps Script]에서 열었는지 확인해 주세요.');
  try { ss.setSpreadsheetTimeZone(TIMEZONE); } catch (ignore) {}

  const sh = getSheet_();
  ensureSheet_();
  ensureMetaSheet_();
  try { sh.getRange('B:C').setNumberFormat('@'); } catch (ignore) {}

  let token = '';
  const fixed = String(SECURITY_TOKEN || '').trim();
  if (fixed) {
    token = fixed;
    Logger.log('SECURITY_TOKEN 상수에 직접 지정한 토큰을 사용합니다: ' + token);
  } else {
    const props = PropertiesService.getScriptProperties();
    token = String(props.getProperty(TOKEN_PROP_KEY) || '').trim();
    if (!token) {
      token = generateToken_();
      props.setProperty(TOKEN_PROP_KEY, token);
    }
    Logger.log('==============================================');
    Logger.log('심동섭 가계부 보안 토큰: ' + token);
    Logger.log('이 토큰을 앱 [설정 → 보안 토큰]과 단축어 JSON의 token 값에 넣어 주세요.');
    Logger.log('==============================================');
  }
  Logger.log('시트 준비 완료: ' + sh.getName() + ' (헤더 ' + HEADERS.length + '개)');
  return token;
}

/* ------------------------------------------------------------------
 * 2. action 처리기
 * ------------------------------------------------------------------ */

// 토스 알림 문구(text) → 파싱 → 시트 기록
function handleNotify_(payload) {
  const rawText = payload.text != null ? String(payload.text) : (payload.title != null ? String(payload.title) : '');
  if (!rawText.trim()) {
    return { ok: false, error: 'empty_text', message: '알림 문구(text)가 비어 있어요.' };
  }
  const lines = rawText.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const baseDate = normalizeDate_(payload.date) || Utilities.formatDate(nowDate, TIMEZONE, 'yyyy-MM-dd');
  const baseTime = normalizeTime_(payload.time) || Utilities.formatDate(nowDate, TIMEZONE, 'HH:mm');

  const added = [];
  const duplicates = [];
  const ignoredItems = [];
  const rows = readRows_();

  lines.forEach(function (line) {
    const parsed = TossParser.parseNotification(line, { quick: false });
    if (parsed.ignored) {
      ignoredItems.push({ raw: line, reason: parsed.reason });
      return;
    }
    // 중복 방지: 최근 2분 이내 같은 금액·유형·가맹점 기록이 있으면 무시
    // (청약 자동 이동처럼 저장하며 유형·가맹점이 바뀐 짝은 같은 원문·금액으로도 찾는다)
    const fp = TossParser.fingerprint(parsed);
    const parsedRaw = parsed.raw || line;
    const isDup = rows.some(function (row) {
      if (!row) return false;
      if (Math.abs(nowMs - (Number(row.createdAt) || 0)) > DEDUPE_WINDOW_MS) return false;
      if (TossParser.fingerprint(row) === fp) return true;
      return Number(row.amount) === Number(parsed.amount) && TossParser.sameRawText(row.raw, parsedRaw);
    });
    if (isDup) {
      duplicates.push({ raw: line, fingerprint: fp });
      return;
    }
    const item = {
      id: TossParser.makeId(nowMs, parsed),
      date: baseDate,
      time: baseTime,
      type: parsed.type,
      amount: parsed.amount,
      merchant: parsed.merchant || '',
      category: parsed.category || '기타',
      memo: parsed.memo || '',
      raw: parsed.raw || line,
      createdAt: nowMs,
      excludeBudget: false,
      wallet: normalizeWallet_(payload.wallet)
    };
    // 청약 자동 저축: '청약' 문구가 든 출금성 알림이면 토스 출금 + 청약 입금 짝으로 기록한다.
    if (TossParser.isSavingsMoveSource(item) && !TossParser.hasSavingsPair(rows, item, nowMs, DEDUPE_WINDOW_MS)) {
      const pair = TossParser.buildSavingsPair(item);
      appendRow_(pair.out);
      rows.push(pair.out);
      appendRow_(pair.inn);
      rows.push(pair.inn);
      added.push(pair.out, pair.inn);
      return;
    }
    appendRow_(item);
    rows.push(item);
    added.push(item);
  });

  const result = {
    ok: true,
    app: APP_NAME,
    added: added,
    transactions: added,
    transaction: added.length ? added[0] : null,
    duplicates: duplicates,
    ignoredItems: ignoredItems,
    duplicate: added.length === 0 && duplicates.length > 0,
    ignored: added.length === 0 && duplicates.length === 0,
    message: added.length
      ? added.length + '건을 기록했어요.'
      : (duplicates.length ? '최근 2분 안에 같은 알림이 이미 기록돼 있어요.' : '가계부에 기록할 내역이 아니에요.')
  };
  if (result.ignored && ignoredItems.length === 1) result.reason = ignoredItems[0].reason;
  return result;
}

// 앱에서 만든 내역(item)을 그대로 기록
function handleAdd_(payload) {
  const raw = (payload.item && typeof payload.item === 'object') ? payload.item : payload;
  const normalized = normalizeItem_(raw);
  if (!normalized.ok) return { ok: false, error: 'bad_item', message: normalized.message };
  const tx = normalized.item;

  const existing = findRowById_(tx.id);
  if (existing) {
    return { ok: true, added: false, duplicate: true, transaction: publicItem_(existing.item), message: '이미 저장된 내역이에요.' };
  }
  appendRow_(tx);
  return { ok: true, added: true, duplicate: false, transaction: tx, message: '저장했어요.' };
}

// item.id 행 수정
function handleUpdate_(payload) {
  const raw = (payload.item && typeof payload.item === 'object') ? payload.item : payload;
  const id = String(raw.id || payload.id || '').trim();
  if (!id) return { ok: false, error: 'bad_item', message: '수정할 내역 id가 필요해요.' };
  const found = findRowById_(id);
  if (!found) return { ok: true, updated: false, notFound: true, message: '시트에서 내역을 찾지 못했어요.' };

  const merged = Object.assign({}, publicItem_(found.item), raw, { id: id });
  const normalized = normalizeItem_(merged);
  if (!normalized.ok) return { ok: false, error: 'bad_item', message: normalized.message };
  const tx = normalized.item;
  tx.createdAt = found.item.createdAt || tx.createdAt;
  writeRow_(found.rowIndex, tx);
  return { ok: true, updated: true, transaction: tx, message: '수정했어요.' };
}

// id 행 삭제
function handleDelete_(payload) {
  const id = String((payload.item && payload.item.id) || payload.id || '').trim();
  if (!id) return { ok: false, error: 'bad_item', message: '삭제할 내역 id가 필요해요.' };
  const found = findRowById_(id);
  if (!found) return { ok: true, deleted: false, notFound: true, message: '이미 없거나 찾지 못한 내역이에요.' };
  getSheet_().deleteRow(found.rowIndex);
  return { ok: true, deleted: true, id: id, message: '삭제했어요.' };
}

/* ------------------------------------------------------------------
 * 3. 토큰 · 요청 파싱 · 응답
 * ------------------------------------------------------------------ */

function generateToken_() {
  const uuid = Utilities.getUuid().replace(/-/g, '');
  return 'sim_' + uuid.slice(0, 20);
}

function getConfiguredToken_() {
  const fixed = String(SECURITY_TOKEN || '').trim();
  if (fixed) return fixed;
  try {
    return String(PropertiesService.getScriptProperties().getProperty(TOKEN_PROP_KEY) || '').trim();
  } catch (ignore) {
    return '';
  }
}

// 토큰이 설정된 경우에만 검사한다.
function checkToken_(supplied) {
  const configured = getConfiguredToken_();
  if (!configured) return { ok: true };
  const got = String(supplied == null ? '' : supplied).trim();
  if (got && got === configured) return { ok: true };
  return {
    ok: false,
    body: {
      ok: false,
      error: 'unauthorized',
      tokenRequired: true,
      message: got
        ? '보안 토큰이 올바르지 않아요. 앱 설정의 토큰과 setupSheet() 로그의 토큰을 확인해 주세요.'
        : '보안 토큰이 필요해요. setupSheet() 실행 로그에서 확인한 토큰을 넣어 주세요.'
    }
  };
}

function readPayload_(e) {
  if (!e) return {};
  try {
    if (e.postData && typeof e.postData.contents === 'string' && e.postData.contents.trim()) {
      const raw = e.postData.contents.trim();
      try {
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object') ? parsed : null;
      } catch (jsonErr) {
        // application/x-www-form-urlencoded 본문 대응: token=..&text=..
        if (raw.indexOf('=') !== -1) {
          const out = {};
          raw.split('&').forEach(function (pair) {
            const idx = pair.indexOf('=');
            if (idx < 0) return;
            const key = decodeURIComponent(pair.slice(0, idx).replace(/\+/g, ' '));
            out[key] = decodeURIComponent(pair.slice(idx + 1).replace(/\+/g, ' '));
          });
          return out;
        }
        return null;
      }
    }
    if (e.parameter && typeof e.parameter === 'object') return e.parameter;
    return {};
  } catch (err) {
    return null;
  }
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function errorMessage_(err) {
  if (!err) return '알 수 없는 오류가 났어요.';
  return String(err.message || err);
}

function nowIso_() {
  return new Date().toISOString();
}

/* ------------------------------------------------------------------
 * 4. 값 정규화
 * ------------------------------------------------------------------ */

function pad2_(n) {
  n = Number(n);
  return (n < 10 ? '0' : '') + n;
}

function normalizeDate_(v) {
  if (v == null || v === '') return '';
  if (v instanceof Date && !isNaN(v.getTime())) return Utilities.formatDate(v, TIMEZONE, 'yyyy-MM-dd');
  const s = String(v).trim();
  let m = s.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/);
  if (m) {
    const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return y + '-' + pad2_(mo) + '-' + pad2_(d);
  }
  if (/^\d{8}$/.test(s)) return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
  const t = Date.parse(s);
  if (!isNaN(t)) return Utilities.formatDate(new Date(t), TIMEZONE, 'yyyy-MM-dd');
  return '';
}

function normalizeTime_(v) {
  if (v == null || v === '') return '';
  if (v instanceof Date && !isNaN(v.getTime())) return Utilities.formatDate(v, TIMEZONE, 'HH:mm');
  const s = String(v).trim();
  let m = s.match(/(\d{1,2})\s*[:시]\s*(\d{1,2})/);
  if (m) {
    const h = Number(m[1]); const mi = Number(m[2]);
    if (h >= 0 && h < 24 && mi >= 0 && mi < 60) return pad2_(h) + ':' + pad2_(mi);
  }
  m = s.match(/T(\d{2}):(\d{2})/);
  if (m) return m[1] + ':' + m[2];
  return '';
}

function parseCreatedAt_(v) {
  if (typeof v === 'number' && !isNaN(v)) return v;
  if (v instanceof Date && !isNaN(v.getTime())) return v.getTime();
  const s = String(v == null ? '' : v).trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Number(s);
  const t = Date.parse(s);
  return isNaN(t) ? 0 : t;
}

function formatCellDate_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return Utilities.formatDate(v, TIMEZONE, 'yyyy-MM-dd');
  const s = String(v == null ? '' : v).trim();
  const m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (m) return m[1] + '-' + pad2_(m[2]) + '-' + pad2_(m[3]);
  return s ? s.slice(0, 10) : '';
}

function formatCellTime_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return Utilities.formatDate(v, TIMEZONE, 'HH:mm');
  const s = String(v == null ? '' : v).trim();
  const m = s.match(/^(\d{1,2}):(\d{2})/);
  if (m) return pad2_(m[1]) + ':' + m[2];
  return s;
}

// 앱/단축어가 보낸 item을 시트에 넣을 수 있는 형태로 검증·정리
function normalizeItem_(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const type = String(src.type || '').trim();
  if (!TossParser.TYPE_META[type]) return { ok: false, message: '거래 유형(type)이 올바르지 않아요: ' + type };

  const amountNum = Number(String(src.amount == null ? '' : src.amount).replace(/[^\d.\-]/g, ''));
  const amount = Math.round(Math.abs(amountNum));
  if (!amount || amount <= 0) return { ok: false, message: '금액(amount)은 1원 이상이어야 해요.' };

  const now = new Date();
  const date = normalizeDate_(src.date) || Utilities.formatDate(now, TIMEZONE, 'yyyy-MM-dd');
  const time = normalizeTime_(src.time) || Utilities.formatDate(now, TIMEZONE, 'HH:mm');

  let category = String(src.category || '').trim();
  if (!TossParser.CATEGORY_META[category]) {
    category = TossParser.categorize(String(src.merchant || src.raw || ''), type);
  }

  let createdAt = parseCreatedAt_(src.createdAt);
  if (!createdAt) createdAt = Date.now();

  let id = String(src.id || '').trim();
  if (!id) {
    id = TossParser.makeId(Date.now(), {
      type: type, amount: amount, merchant: String(src.merchant || ''), raw: String(src.raw || '')
    });
  }

  return {
    ok: true,
    item: {
      id: id,
      date: date,
      time: time,
      type: type,
      amount: amount,
      merchant: String(src.merchant || '').trim().slice(0, 60),
      category: category,
      memo: String(src.memo || '').trim().slice(0, 200),
      raw: String(src.raw || '').slice(0, 500),
      createdAt: createdAt,
      excludeBudget: src.excludeBudget === true || String(src.excludeBudget).toUpperCase() === 'TRUE',
      wallet: normalizeWallet_(src.wallet)
    }
  };
}

/* ------------------------------------------------------------------
 * 5. Google 스프레드시트 읽기/쓰기
 * ------------------------------------------------------------------ */

function getSpreadsheet_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function getSheet_() {
  const ss = getSpreadsheet_();
  if (!ss) throw new Error('스프레드시트에 연결할 수 없어요. 시트의 [확장 프로그램 → Apps Script]에서 열었는지 확인해 주세요.');
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME);
  return sh;
}

// 첫 행에 헤더(id, date, ...)가 없으면 자동으로 만든다. v1.0(11열) 시트는 wallet 열을 추가해 마이그레이션한다.
function ensureSheet_() {
  const sh = getSheet_();
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    try {
      sh.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#E8F3FF');
      sh.setFrozenRows(1);
      sh.getRange('B:C').setNumberFormat('@');
    } catch (ignore) {}
    return sh;
  }
  const width = Math.max(sh.getLastColumn(), HEADERS.length);
  const headerRow = sh.getRange(1, 1, 1, width).getValues()[0];
  // 첫 칸이 'id'인 경우에만 헤더 줄로 인정한다. (데이터 첫 줄을 덮어쓰지 않기 위함)
  if (String(headerRow[0] || '').trim() === 'id') {
    const hadWalletHeader = !!String(headerRow[HEADERS.length - 1] || '').trim();
    for (let i = 0; i < HEADERS.length; i++) {
      if (!String(headerRow[i] || '').trim()) sh.getRange(1, i + 1).setValue(HEADERS[i]);
    }
    // v1.0(11열) 시트 자동 마이그레이션: 기존 행의 비어 있는 wallet 칸을 'toss'로 채운다.
    if (!hadWalletHeader) backfillWalletColumn_(sh);
  }
  return sh;
}

function backfillWalletColumn_(sh) {
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return;
  try {
    const range = sh.getRange(2, 1, lastRow - 1, HEADERS.length);
    const rows = range.getValues();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || [];
      if (!r[0] && !r[3] && !r[4]) continue; // 빈 줄은 그대로 둔다
      const cur = String(r[HEADERS.length - 1] || '').trim();
      rows[i][HEADERS.length - 1] = normalizeWallet_(cur);
    }
    range.setValues(rows);
  } catch (ignore) {}
}

function rowToItem_(row, rowIndex) {
  return {
    id: String(row[0] || ''),
    date: formatCellDate_(row[1]),
    time: formatCellTime_(row[2]),
    type: String(row[3] || 'expense'),
    amount: Math.round(Number(row[4]) || 0),
    merchant: String(row[5] || ''),
    category: String(row[6] || '기타'),
    memo: String(row[7] || ''),
    raw: String(row[8] || ''),
    createdAt: parseCreatedAt_(row[9]),
    excludeBudget: row[10] === true || String(row[10]).toUpperCase() === 'TRUE',
    wallet: normalizeWallet_(row[11]),
    _rowIndex: rowIndex
  };
}

function readRows_() {
  const sh = ensureSheet_();
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  const width = HEADERS.length;
  const values = sh.getRange(2, 1, lastRow - 1, width).getValues();
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    if (!row[0] && !row[3] && !row[4]) continue; // 빈 줄 건너뜀
    out.push(rowToItem_(row, i + 2));
  }
  return out;
}

function publicItem_(item) {
  return {
    id: item.id, date: item.date, time: item.time, type: item.type, amount: item.amount,
    merchant: item.merchant, category: item.category, memo: item.memo, raw: item.raw,
    createdAt: item.createdAt, excludeBudget: !!item.excludeBudget,
    wallet: normalizeWallet_(item.wallet)
  };
}

function listTransactions_(month) {
  const m = String(month || '').trim();
  const rows = readRows_();
  const out = [];
  rows.forEach(function (row) {
    if (m && String(row.date || '').slice(0, 7) !== m) return;
    out.push(publicItem_(row));
  });
  out.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    if (a.time !== b.time) return a.time < b.time ? 1 : -1;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
  return out;
}

function itemRow_(item) {
  return [
    item.id, item.date, item.time || '', item.type, item.amount, item.merchant || '',
    item.category || '', item.memo || '', item.raw || '', item.createdAt || Date.now(),
    item.excludeBudget === true, normalizeWallet_(item.wallet)
  ];
}

function appendRow_(item) {
  const sh = ensureSheet_();
  sh.appendRow(itemRow_(item));
}

function writeRow_(rowIndex, item) {
  const sh = getSheet_();
  sh.getRange(rowIndex, 1, 1, HEADERS.length).setValues([itemRow_(item)]);
}

function findRowById_(id) {
  const rows = readRows_();
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].id === id) return { item: rows[i], rowIndex: rows[i]._rowIndex };
  }
  return null;
}

/* ------------------------------------------------------------------
 * 6. 지갑·고정 지출 설정(Meta 시트)
 * ------------------------------------------------------------------ */

function normalizeWallet_(v) {
  return String(v == null ? '' : v).trim().toLowerCase() === 'savings' ? 'savings' : 'toss';
}

function toWonInt_(v) {
  const n = Number(String(v == null ? '' : v).replace(/[^\d.\-]/g, ''));
  return isFinite(n) ? Math.round(n) : 0;
}

function normalizeMetaWallets_(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const out = {};
  WALLET_IDS.forEach(function (id) {
    const w = (src[id] && typeof src[id] === 'object') ? src[id] : {};
    let name = String(w.name == null ? '' : w.name).trim().slice(0, 20);
    if (!name) name = WALLET_DEFAULT_NAMES[id];
    let init = toWonInt_(w.initialBalance);
    if (Math.abs(init) > 1000000000000) init = 0;
    out[id] = { name: name, initialBalance: init };
  });
  return out;
}

function normalizeMetaFixed_(list) {
  const arr = Array.isArray(list) ? list : [];
  const out = [];
  arr.slice(0, 80).forEach(function (raw) {
    if (!raw || typeof raw !== 'object') return;
    const name = String(raw.name == null ? '' : raw.name).trim().slice(0, 30);
    const amount = Math.abs(toWonInt_(raw.amount));
    if (!name || amount <= 0) return;
    let day = Math.round(Number(raw.day) || 0);
    if (day < 1) day = 1;
    if (day > 31) day = 31;
    let category = String(raw.category || '').trim();
    if (!TossParser.CATEGORY_META[category]) category = '기타';
    out.push({
      id: String(raw.id || ('fx_' + Date.now().toString(36) + '_' + out.length)).slice(0, 60),
      name: name,
      amount: amount,
      day: day,
      category: category,
      wallet: normalizeWallet_(raw.wallet),
      memo: String(raw.memo == null ? '' : raw.memo).trim().slice(0, 100),
      createdAt: parseCreatedAt_(raw.createdAt) || Date.now()
    });
  });
  return out;
}

function normalizeMeta_(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  return {
    wallets: normalizeMetaWallets_(src.wallets),
    fixedExpenses: normalizeMetaFixed_(src.fixedExpenses),
    updatedAt: Math.max(0, Number(src.updatedAt) || 0)
  };
}

function getMetaSheet_(create) {
  const ss = getSpreadsheet_();
  if (!ss) throw new Error('스프레드시트에 연결할 수 없어요.');
  let sh = ss.getSheetByName(META_SHEET_NAME);
  if (!sh && create) sh = ss.insertSheet(META_SHEET_NAME);
  return sh;
}

function ensureMetaSheet_() {
  let sh = getMetaSheet_(false);
  if (!sh) sh = getMetaSheet_(true);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, META_HEADERS.length).setValues([META_HEADERS]);
    try {
      sh.getRange(1, 1, 1, META_HEADERS.length).setFontWeight('bold').setBackground('#E8F3FF');
      sh.setFrozenRows(1);
    } catch (ignore) {}
  }
  return sh;
}

function readMeta_() {
  const sh = getMetaSheet_(false);
  const empty = { wallets: normalizeMetaWallets_(null), fixedExpenses: [], updatedAt: 0 };
  if (!sh) return empty;
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return empty;
  let values = [];
  try { values = sh.getRange(2, 1, lastRow - 1, META_HEADERS.length).getValues(); } catch (ignore) { return empty; }
  let walletsRaw = null;
  let fixedRaw = null;
  let updatedAt = 0;
  for (let i = 0; i < values.length; i++) {
    const row = values[i] || [];
    const key = String(row[0] || '').trim();
    if (!key) continue;
    let val = row[1];
    if (typeof val === 'string') {
      try { val = JSON.parse(val); } catch (ignore) { val = null; }
    }
    const at = parseCreatedAt_(row[2]);
    if (at > updatedAt) updatedAt = at;
    if (key === 'wallets') walletsRaw = val;
    else if (key === 'fixedExpenses') fixedRaw = val;
  }
  return {
    wallets: normalizeMetaWallets_(walletsRaw),
    fixedExpenses: normalizeMetaFixed_(fixedRaw),
    updatedAt: updatedAt
  };
}

function writeMeta_(rawMeta) {
  const meta = normalizeMeta_(rawMeta);
  const updatedAt = meta.updatedAt || Date.now();
  meta.updatedAt = updatedAt;
  const sh = ensureMetaSheet_();
  const existing = {};
  const lastRow = sh.getLastRow();
  if (lastRow >= 2) {
    const keys = sh.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < keys.length; i++) {
      const k = String((keys[i] || [])[0] || '').trim();
      if (k) existing[k] = i + 2;
    }
  }
  const rows = [
    ['wallets', JSON.stringify(meta.wallets), updatedAt],
    ['fixedExpenses', JSON.stringify(meta.fixedExpenses), updatedAt]
  ];
  rows.forEach(function (r) {
    if (existing[r[0]]) sh.getRange(existing[r[0]], 1, 1, META_HEADERS.length).setValues([r]);
    else sh.appendRow(r);
  });
  return meta;
}

function handleSaveMeta_(payload) {
  const src = (payload && payload.meta && typeof payload.meta === 'object') ? payload.meta : payload;
  const meta = writeMeta_(src);
  return { ok: true, app: APP_NAME, meta: meta, message: '지갑·고정 지출 설정을 저장했어요.' };
}


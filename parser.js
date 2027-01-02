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

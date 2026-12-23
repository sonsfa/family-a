/* ==========================================================
   우리집 AI — 서버 없이 동작하는 가족용 채팅 앱 (PWA)
   - 이 기기에서 Claude API를 직접 호출합니다.
   - 사용 키와 대화 기록은 이 기기(브라우저 저장소)에만 저장합니다.
   ========================================================== */
'use strict';
(() => {

  /* ===== 1. 설정값: 바꾸고 싶은 것은 대부분 여기 있습니다 ===== */
  const APP_VERSION = '1.0.0';
  const API_URL = 'https://api.anthropic.com/v1/messages';
  const API_VERSION = '2026-10-21';     // anthropic-version 헤더
  const MAX_TOKENS = 16000;             // 답변 한 번의 최대 길이(토큰). 쓴 만큼만 과금됩니다.
  const HISTORY_LIMIT = 40;             // API로 보내는 최근 메시지 수 (긴 대화의 비용 관리)
  const HISTORY_STEP = 10;              // 오래된 메시지를 10개 단위로 잘라 캐시가 유지되게 함
  const IMAGE_MAX_EDGE = 1568;          // 사진 긴 변(px). 보내기 전에 이 크기로 줄입니다.
  const IMAGE_QUALITY = 0.85;
  const MAX_IMAGES = 4;                 // 메시지 한 번에 붙일 수 있는 사진 수

  // 답변 방식(모델). 가격은 100만 토큰당 달러이며 사용량 추정에만 씁니다.
  const MODELS = [
    { id: 'claude-haiku-5-5',  name: '빠르게',   desc: '간단한 질문에 좋아요. 가장 저렴해요.',     inPrice: 0.10, outPrice: 0.50 },
    { id: 'claude-sonnet-5-6', name: '균형 있게', desc: '대부분의 대화에 알맞아요.',               inPrice: 2,    outPrice: 10 },
    { id: 'claude-opus-5-6',   name: '꼼꼼하게', desc: '어려운 문제에 써요. 비용이 가장 높아요.', inPrice: 4,    outPrice: 20 },
  ];
  const DEFAULT_MODEL = 'claude-sonnet-5-6';
  const KEY_CHECK_MODEL = 'claude-haiku-5-5';   // 키 확인용(가장 저렴한 모델로 한 번 호출)

  const IDEAS = [
    '오늘 저녁 메뉴 세 가지만 추천해 줘',
    '이 문장을 자연스러운 영어로 바꿔 줘: ',
    '사진 속 문제를 풀이와 함께 설명해 줘',
    '자기소개서 첫 문단을 같이 다듬어 줘',
  ];

  // AI에게 주는 기본 지침
  function buildSystem() {
    const d = new Date();
    const day = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const lines = [
      '당신은 한 가족이 함께 쓰는 개인용 AI 도우미입니다.',
      '- 기본은 한국어로 답하고, 사용자가 다른 언어로 쓰면 그 언어로 답합니다.',
      '- 결론을 먼저 말하고 필요한 만큼만 설명합니다. 휴대폰 화면에서 읽기 쉽게 짧은 문단과 목록을 씁니다.',
      '- 수식은 LaTeX 문법 대신 일반 글자와 유니코드 기호(×, ÷, √, ², π 등)로 씁니다.',
      '- 실시간 검색은 할 수 없습니다. 뉴스·가격·일정처럼 바뀌는 정보는 최신이 아닐 수 있다고 알리고, 모르는 것은 모른다고 말합니다.',
      `오늘 날짜: ${date} (${day}요일)`,
    ];
    if (settings.nick) lines.push(`사용자의 호칭: ${settings.nick}`);
    return lines.join('\n');
  }

  /* ===== 2. 작은 도구들 ===== */
  const $ = (id) => document.getElementById(id);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // DOM 요소 만들기. 사용자·AI가 쓴 글은 항상 text(textContent)로만 넣습니다.
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids) if (kid != null) el.append(kid);
    return el;
  }

  const ICONS = {
    menu: '<path d="M4 7h16M4 12h11M4 17h16"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    image: '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 15.5 16.5 11 7 19"/>',
    send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
    trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5"/>',
    sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path d="M15.5 8.5v-2A2.5 2.5 0 0 0 13 4H6.5A2.5 2.5 0 0 0 4 6.5V13a2.5 2.5 0 0 0 2.5 2.5h2"/>',
    redo: '<path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5"/>',
  };
  function icon(name) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    s.classList.add('ic');
    if (name === 'stop') s.classList.add('solid');
    s.innerHTML = ICONS[name] || '';      // 고정된 아이콘 문자열만 사용
    return s;
  }

  // "**굵게**" 표시가 섞인 안내 문장을 안전하게 요소로 바꿉니다.
  function rich(text) {
    const frag = document.createDocumentFragment();
    text.split('**').forEach((part, i) => { if (part) frag.append(i % 2 ? h('b', { text: part }) : part); });
    return frag;
  }

  let toastTimer = 0;
  function toast(text) {
    const t = $('toast');
    const host = document.querySelector('dialog[open]') || document.body;   // 시트가 열려 있으면 그 위에 표시
    if (t.parentNode !== host) host.append(t);
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      try {
        const ta = h('textarea', { class: 'vh' });
        ta.value = text;
        document.body.append(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch { return false; }
    }
  }

  /* ===== 3. 실행 환경 ===== */
  const ua = navigator.userAgent || '';
  const env = {
    ios: /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
    android: /Android/i.test(ua),
    kakao: /KAKAOTALK/i.test(ua),
    inApp: /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\/|DaumApps|everytimeApp/i.test(ua),
    standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
    coarse: matchMedia('(pointer: coarse)').matches,
    wide: matchMedia('(min-width: 900px)'),
  };
  env.mobile = env.ios || env.android;

  /* ===== 4. 저장소 ===== */
  // (1) 설정과 사용량: localStorage
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  };
  const settings = Object.assign(
    { apiKey: '', model: DEFAULT_MODEL, nick: '', theme: 'auto', font: 'normal', tipHidden: false },
    store.get('fa.settings', {}),
  );
  if (!MODELS.some((m) => m.id === settings.model)) settings.model = DEFAULT_MODEL;
  const saveSettings = () => store.set('fa.settings', settings);

  // (2) 대화 기록: IndexedDB (사진이 들어가서 용량이 큼). 쓸 수 없으면 메모리에만 보관.
  const DB = (() => {
    const mem = new Map();
    let opening = null;
    function open() {
      if (!opening) {
        opening = new Promise((resolve) => {
          let req;
          try { req = indexedDB.open('family-ai', 1); } catch { resolve(null); return; }
          req.onupgradeneeded = () => { req.result.createObjectStore('convs', { keyPath: 'id' }); };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
        });
      }
      return opening;
    }
    async function run(mode, work) {
      const db = await open();
      if (!db) { const r = work(null); return r ? r.result : undefined; }   // 메모리 보관
      return new Promise((resolve, reject) => {
        const tx = db.transaction('convs', mode);
        const req = work(tx.objectStore('convs'));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
    return {
      all: () => run('readonly', (s) => (s ? s.getAll() : { result: [...mem.values()] })),
      put: (c) => run('readwrite', (s) => (s ? s.put(c) : void mem.set(c.id, c))),
      del: (id) => run('readwrite', (s) => (s ? s.delete(id) : void mem.delete(id))),
      clear: () => run('readwrite', (s) => (s ? s.clear() : void mem.clear())),
    };
  })();

  let warnedSave = false;
  function persist(conv) {
    const copy = {
      id: conv.id, title: conv.title, createdAt: conv.createdAt, updatedAt: conv.updatedAt,
      messages: conv.messages.map((m) => ({
        id: m.id, role: m.role, text: m.text || '', images: m.images || [], ts: m.ts,
        stopped: !!m.stopped, stopReason: m.stopReason || null, error: m.error || null,
      })),
    };
    DB.put(copy).catch(() => {
      if (!warnedSave) { warnedSave = true; toast('저장 공간이 부족해 대화를 저장하지 못했어요'); }
    });
  }

  // (3) 이번 달 사용량(추정)
  const monthKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  function recordUsage(modelId, u) {
    const m = MODELS.find((x) => x.id === modelId);
    if (!m || !u) return;
    const usd = ((u.input_tokens || 0) * m.inPrice
      + (u.cache_creation_input_tokens || 0) * m.inPrice * 1.25   // 캐시 쓰기
      + (u.cache_read_input_tokens || 0) * m.inPrice * 0.1        // 캐시 읽기
      + (u.output_tokens || 0) * m.outPrice) / 1e6;
    const all = store.get('fa.usage', {});
    const cur = all[monthKey()] || { usd: 0, turns: 0 };
    cur.usd += usd;
    cur.turns += 1;
    store.set('fa.usage', { [monthKey()]: cur });   // 이번 달 것만 보관
  }

  /* ===== 5. 마크다운 → 안전한 HTML ===== */
  marked.setOptions({ gfm: true, breaks: true });
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
  function renderMarkdown(text) {
    return DOMPurify.sanitize(marked.parse(text), {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['img', 'picture', 'video', 'audio', 'style', 'form', 'input', 'button', 'textarea', 'select', 'iframe'],
      FORBID_ATTR: ['style', 'class', 'id', 'name'],
    });
  }
  // 표는 가로 스크롤, 코드에는 복사 버튼
  function decorate(root) {
    root.querySelectorAll('table').forEach((t) => {
      const wrap = h('div', { class: 'table-wrap' });
      t.replaceWith(wrap);
      wrap.append(t);
    });
    root.querySelectorAll('pre').forEach((p) => {
      const wrap = h('div', { class: 'code' });
      p.replaceWith(wrap);
      wrap.append(p, h('button', { class: 'code-copy', type: 'button', text: '복사' }));
    });
  }

  /* ===== 6. Claude API 호출 ===== */
  class ApiError extends Error {
    constructor(status, type, message) {
      super(message || type || 'API error');
      this.status = status;
      this.type = type || '';
    }
  }

  async function callApi({ model, system, messages, maxTokens, stream, signal, onEvent }) {
    const body = { model, max_tokens: maxTokens || MAX_TOKENS, messages };
    if (system) body.system = system;
    if (stream) {
      body.stream = true;
      body.cache_control = { type: 'ephemeral' };   // 자동 프롬프트 캐싱: 이어지는 대화의 입력 비용을 줄임
    }
    const res = await fetch(API_URL, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': settings.apiKey,
        'anthropic-version': API_VERSION,
        'anthropic-dangerous-direct-browser-access': 'true',   // 브라우저에서 직접 호출할 때 필요한 헤더
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let type = '', message = '';
      try { const j = await res.json(); type = j?.error?.type || ''; message = j?.error?.message || ''; } catch { /* 본문 없음 */ }
      throw new ApiError(res.status, type, message);
    }
    if (!stream) return res.json();

    // 스트리밍(SSE) 읽기: 빈 줄로 구분된 이벤트의 data: 줄을 JSON으로 해석
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf = (buf + dec.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let cut;
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        const data = chunk.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
        if (!data) continue;
        let ev;
        try { ev = JSON.parse(data); } catch { continue; }
        if (ev.type === 'error') throw new ApiError(0, ev.error?.type, ev.error?.message);
        onEvent(ev);
      }
    }
    return null;
  }

  // 오류를 사용자가 이해할 말로 바꿉니다. (무슨 일인지 + 어떻게 하면 되는지)
  function explainError(err) {
    if (!(err instanceof ApiError)) {
      return { kind: 'net', title: '인터넷 연결을 확인해 주세요', detail: '연결이 끊겨 답변을 받지 못했어요.', raw: '' };
    }
    const s = err.status, t = err.type, raw = err.message || '', low = raw.toLowerCase();
    const out = (kind, title, detail) => ({ kind, title, detail, raw: raw ? `${s || ''} ${raw}`.trim() : '' });
    if (s === 401 && low.includes('cors')) return out('org', '이 키는 앱에서 바로 쓸 수 없게 막혀 있어요', '키를 준 사람에게 조직의 데이터 보존 설정을 확인해 달라고 하세요.');
    if (s === 401 || t === 'authentication_error') return out('key', '키가 맞지 않아요', '키가 바뀌었거나 삭제됐을 수 있어요. 새 키를 받아 다시 입력해 주세요.');
    if (s === 402 || t === 'billing_error' || low.includes('credit balance') || low.includes('usage limit') || low.includes('spend limit')) {
      return out('credit', '이번 달 사용 한도를 다 썼어요', '키를 준 사람에게 알려 주세요.');
    }
    if (s === 403 || t === 'permission_error') return out('key', '이 키로는 사용할 수 없어요', '키를 준 사람에게 키 권한을 확인해 달라고 하세요.');
    if (s === 404 || t === 'not_found_error') return out('model', '선택한 답변 방식을 지금 쓸 수 없어요', '설정에서 다른 답변 방식을 골라 주세요.');
    if (s === 413 || t === 'request_too_large') return out('size', '보낸 내용이 너무 커요', '사진 수를 줄이거나 새 대화에서 다시 보내 주세요.');
    if (s === 429 || t === 'rate_limit_error') return out('busy', '요청이 잠시 몰렸어요', '조금 뒤에 다시 시도해 주세요.');
    if (s === 400 || t === 'invalid_request_error') return out('bad', '요청을 처리하지 못했어요', '새 대화에서 다시 시도해 주세요.');
    return out('busy', 'AI 서버가 혼잡해요', '조금 뒤에 다시 시도해 주세요.');
  }

  // 화면의 대화 기록 → API 형식
  function buildApiMessages(conv, upto) {
    const end = conv.messages.indexOf(upto);
    let list = conv.messages.slice(0, end < 0 ? conv.messages.length : end)
      .filter((m) => (m.role === 'user' ? (m.text?.trim() || m.images?.length) : m.text?.trim()));
    if (list.length > HISTORY_LIMIT) {
      const drop = Math.ceil((list.length - HISTORY_LIMIT) / HISTORY_STEP) * HISTORY_STEP;
      list = list.slice(drop);
    }
    while (list.length && list[0].role !== 'user') list.shift();
    const out = [];
    for (const m of list) {
      const blocks = [];
      if (m.role === 'user') {
        for (const im of m.images || []) blocks.push({ type: 'image', source: { type: 'base64', media_type: im.type, data: im.data } });
        if (m.text?.trim()) blocks.push({ type: 'text', text: m.text });
      } else {
        blocks.push({ type: 'text', text: m.text.trim() });
      }
      const last = out[out.length - 1];
      if (last && last.role === m.role) last.content.push(...blocks);   // 같은 쪽이 연달아 나오면 합침
      else out.push({ role: m.role, content: blocks });
    }
    return out;
  }

  /* ===== 7. 상태 ===== */
  const state = {
    convs: [],        // 전체 대화
    cur: null,        // 지금 보고 있는 대화 (null이면 아직 시작 안 한 새 대화)
    pending: [],      // 보내기 전 첨부 사진
    stream: null,     // 답변을 받는 중이면 { ctrl, conv, m }
  };
  const els = new Map();   // 메시지 id → 화면 요소
  let pinned = true;       // 맨 아래를 보고 있는지 (새 글이 올 때 따라 내려갈지)

  /* ===== 8. 대화 화면 ===== */
  function hello() {
    const hr = new Date().getHours();
    const base = hr < 5 ? '늦은 밤이에요' : hr < 11 ? '좋은 아침이에요' : hr < 17 ? '안녕하세요' : hr < 22 ? '좋은 저녁이에요' : '늦은 밤이에요';
    return settings.nick ? `${settings.nick}님, ${base}` : base;
  }

  function renderIdeas() {
    const ul = $('ideas');
    ul.textContent = '';
    for (const text of IDEAS) {
      ul.append(h('li', null, h('button', {
        class: 'idea', type: 'button', text: text.trim(),
        onclick: () => {
          const input = $('input');
          input.value = text;
          autosize();
          updateSend();
          input.focus();
          input.setSelectionRange(text.length, text.length);
        },
      })));
    }
  }

  function renderChat() {
    const list = $('msgs');
    list.textContent = '';
    els.clear();
    const conv = state.cur;
    const has = !!conv && conv.messages.length > 0;
    $('empty').hidden = has;
    $('hello').textContent = hello();
    $('title').textContent = conv ? conv.title : '새 대화';
    if (has) for (const m of conv.messages) list.append(buildMsg(m));
    maybeTip();
    pinned = true;
    stickBottom();
  }

  function buildMsg(m) {
    const li = h('li', { class: 'msg ' + (m.role === 'user' ? 'user' : 'ai') });
    els.set(m.id, li);
    paintMsg(m);
    return li;
  }

  function paintMsg(m) {
    const li = els.get(m.id);
    if (!li) return;
    li.textContent = '';
    if (m.role === 'user') paintUser(li, m);
    else paintAi(li, m);
  }

  function paintUser(li, m) {
    const bubble = h('div', { class: 'bubble' });
    if (m.images?.length) {
      const box = h('div', { class: 'imgs' });
      for (const im of m.images) box.append(h('img', { src: `data:${im.type};base64,${im.data}`, alt: '보낸 사진' }));
      bubble.append(box);
    }
    if (m.text) bubble.append(h('div', { class: 'bubble-text', text: m.text }));
    li.append(bubble);
  }

  function paintAi(li, m) {
    const conv = state.cur;
    const isLast = !!conv && conv.messages[conv.messages.length - 1] === m;

    if (m.text) {
      const md = h('div', { class: 'md' });
      md.innerHTML = renderMarkdown(m.text);   // DOMPurify로 걸러낸 HTML만 들어갑니다
      decorate(md);
      li.append(md);
    }
    if (m.pending) {
      if (!m.text || m.thinking) {
        li.append(h('div', { class: 'status' },
          h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
          h('span', { text: m.thinking ? '생각하는 중' : '답변을 준비하는 중' })));
      }
      return;
    }

    const note = (text) => li.append(h('p', { class: 'note-line', text }));
    if (m.error) li.append(errorBox(m, isLast));
    else if (m.stopped) note(m.text ? '답변을 멈췄어요.' : '답변을 받지 못했어요.');
    else if (m.stopReason === 'max_tokens') note('답변이 길어서 여기서 끊겼어요.');
    else if (m.stopReason === 'refusal') note('이 요청에는 답변하지 않았어요.');
    else if (!m.text) note('답변이 비어 있어요.');

    const acts = h('div', { class: 'acts' });
    const act = (name, label, fn) => acts.append(h('button', { class: 'act', type: 'button', onclick: fn }, icon(name), h('span', { text: label })));
    if (m.text) act('copy', '복사', async () => toast((await copyText(m.text)) ? '복사했어요' : '복사하지 못했어요'));
    if (isLast && !m.error) {
      if (m.stopReason === 'max_tokens') act('down', '이어서 쓰기', () => send('이어서 계속 써 주세요.'));
      act('redo', '다시 생성', () => regenerate(m));
    }
    if (acts.childNodes.length) li.append(acts);
  }

  function errorBox(m, isLast) {
    const e = m.error;
    const box = h('div', { class: 'err', role: 'alert' },
      h('p', { class: 'err-title', text: e.title }),
      h('p', { class: 'err-detail', text: e.detail }));
    if (e.raw) box.append(h('p', { class: 'err-raw', text: e.raw }));
    const acts = h('div', { class: 'err-acts' });
    if (isLast && e.kind !== 'key' && e.kind !== 'org') acts.append(h('button', { class: 'btn', type: 'button', text: '다시 시도', onclick: () => regenerate(m) }));
    if (e.kind === 'key') acts.append(h('button', { class: 'btn', type: 'button', text: '키 다시 입력', onclick: () => showWelcome(true) }));
    if (e.kind === 'model') acts.append(h('button', { class: 'btn ghost', type: 'button', text: '설정 열기', onclick: openSettings }));
    if (acts.childNodes.length) box.append(acts);
    return box;
  }

  // 받는 중인 답변은 화면 주사율에 맞춰 한 번씩만 다시 그립니다.
  let raf = 0;
  function schedulePaint(m) {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; paintMsg(m); stickBottom(); });
  }

  function stickBottom() {
    if (!pinned) return;
    const sc = $('scroll');
    sc.scrollTop = sc.scrollHeight;
  }

  /* ===== 9. 보내기 / 받기 ===== */
  function makeTitle(text, images) {
    const first = (text || '').split('\n').find((l) => l.trim()) || '';
    if (!first) return images.length ? '사진 대화' : '새 대화';
    const t = first.trim();
    return t.length > 28 ? t.slice(0, 28) + '…' : t;
  }

  async function send(preset) {
    if (state.stream) return;
    const input = $('input');
    const text = (preset != null ? preset : input.value).trim();
    const images = preset != null ? [] : state.pending;
    if (!text && !images.length) return;
    if (!settings.apiKey) { showWelcome(false); return; }

    let conv = state.cur;
    if (!conv) {
      conv = { id: uid(), title: makeTitle(text, images), createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
      state.convs.unshift(conv);
      state.cur = conv;
    }
    const prevLast = conv.messages[conv.messages.length - 1];
    const userMsg = { id: uid(), role: 'user', text, images: images.slice(), ts: Date.now() };
    const aiMsg = { id: uid(), role: 'assistant', text: '', ts: Date.now() };
    conv.messages.push(userMsg, aiMsg);
    conv.updatedAt = Date.now();

    if (preset == null) {
      input.value = '';
      state.pending = [];
      autosize();
      renderAttach();
    }
    $('empty').hidden = true;
    $('tip').hidden = true;
    $('title').textContent = conv.title;
    $('msgs').append(buildMsg(userMsg), buildMsg(aiMsg));
    if (prevLast) paintMsg(prevLast);      // 이전 답변의 '다시 생성' 버튼을 치움
    pinned = true;
    stickBottom();
    renderList();
    await run(conv, aiMsg);
  }

  function regenerate(m) {
    if (state.stream || !state.cur) return;
    run(state.cur, m);
  }

  async function run(conv, m) {
    const ctrl = new AbortController();
    const model = settings.model;
    let usage = null;
    Object.assign(m, { text: '', pending: true, thinking: false, error: null, stopped: false, stopReason: null });
    state.stream = { ctrl, conv, m };
    updateSend();
    paintMsg(m);
    persist(conv);

    try {
      await callApi({
        model,
        system: buildSystem(),
        messages: buildApiMessages(conv, m),
        stream: true,
        signal: ctrl.signal,
        onEvent(ev) {
          switch (ev.type) {
            case 'message_start':
              usage = { ...(ev.message?.usage || {}) };
              break;
            case 'content_block_start': {
              const type = ev.content_block?.type || '';
              m.thinking = type.includes('thinking');
              schedulePaint(m);
              break;
            }
            case 'content_block_delta':
              if (ev.delta?.type === 'text_delta') {
                m.text += ev.delta.text || '';
                m.thinking = false;
                schedulePaint(m);
              }
              break;
            case 'message_delta':
              if (ev.delta?.stop_reason) m.stopReason = ev.delta.stop_reason;
              if (ev.usage) usage = { ...(usage || {}), ...ev.usage };
              break;
            default:   // ping, content_block_stop, message_stop, 새로 생긴 이벤트는 무시
          }
        },
      });
      if (!m.stopReason) m.stopReason = 'end_turn';
    } catch (err) {
      if (err?.name === 'AbortError') m.stopped = true;
      else m.error = explainError(err);
    } finally {
      if (usage) recordUsage(model, usage);
      m.pending = false;
      m.thinking = false;
      state.stream = null;
      conv.updatedAt = Date.now();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      updateSend();
      paintMsg(m);
      stickBottom();
      persist(conv);
      renderList();
    }
  }

  function stopStream() {
    if (state.stream) state.stream.ctrl.abort();
  }

  /* ===== 10. 입력창 ===== */
  function autosize() {
    const input = $('input');
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 160) + 'px';
    stickBottom();
  }

  function updateSend() {
    const btn = $('btnSend');
    const busy = !!state.stream;
    btn.textContent = '';
    btn.append(icon(busy ? 'stop' : 'send'));
    btn.classList.toggle('stop', busy);
    btn.setAttribute('aria-label', busy ? '답변 멈추기' : '보내기');
    btn.disabled = !busy && !($('input').value.trim() || state.pending.length);
  }

  // 사진은 보내기 전에 줄여서(JPEG) 용량과 비용을 아낍니다.
  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, IMAGE_MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
          const w = Math.max(1, Math.round(img.naturalWidth * scale));
          const hgt = Math.max(1, Math.round(img.naturalHeight * scale));
          const c = document.createElement('canvas');
          c.width = w;
          c.height = hgt;
          const g = c.getContext('2d');
          g.fillStyle = '#fff';
          g.fillRect(0, 0, w, hgt);
          g.drawImage(img, 0, 0, w, hgt);
          const dataUrl = c.toDataURL('image/jpeg', IMAGE_QUALITY);
          resolve({ type: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1) });
        } catch (e) { reject(e); } finally { URL.revokeObjectURL(url); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
      img.src = url;
    });
  }

  async function addImages(files) {
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      if (state.pending.length >= MAX_IMAGES) { toast(`사진은 한 번에 ${MAX_IMAGES}장까지 보낼 수 있어요`); break; }
      try { state.pending.push(await shrinkImage(f)); }
      catch { toast('이 사진은 열 수 없어요'); }
    }
    renderAttach();
    updateSend();
  }

  function renderAttach() {
    const row = $('attach');
    row.textContent = '';
    row.hidden = state.pending.length === 0;
    state.pending.forEach((im, i) => {
      row.append(h('div', { class: 'thumb' },
        h('img', { src: `data:${im.type};base64,${im.data}`, alt: `첨부한 사진 ${i + 1}` }),
        h('button', {
          type: 'button', 'aria-label': `사진 ${i + 1} 빼기`,
          onclick: () => { state.pending.splice(i, 1); renderAttach(); updateSend(); },
        }, icon('close'))));
    });
    stickBottom();
  }

  /* ===== 11. 대화 목록(서랍) ===== */
  function when(ts) {
    const d = new Date(ts), now = new Date();
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86400000);
    if (diff === 0) return d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
    if (diff === 1) return '어제';
    return `${d.getMonth() + 1}월 ${d.getDate()}일`;
  }

  function renderList() {
    const ul = $('convList');
    ul.textContent = '';
    state.convs.sort((a, b) => b.updatedAt - a.updatedAt);
    if (!state.convs.length) {
      ul.append(h('li', { class: 'list-empty', text: '아직 대화가 없어요.' }));
      return;
    }
    for (const c of state.convs) {
      ul.append(h('li', { class: 'conv' + (c === state.cur ? ' on' : '') },
        h('button', { class: 'conv-open', type: 'button', onclick: () => openConv(c) },
          h('span', { class: 'conv-title', text: c.title }),
          h('span', { class: 'conv-date', text: when(c.updatedAt) })),
        h('button', { class: 'conv-del', type: 'button', 'aria-label': `'${c.title}' 대화 지우기`, onclick: () => deleteConv(c) }, icon('trash'))));
    }
  }

  function openConv(c) {
    stopStream();
    state.cur = c;
    renderChat();
    renderList();
    closeLayer();
  }

  function newChat() {
    stopStream();
    state.cur = null;
    renderChat();
    renderList();
    closeLayer();
    if (!env.coarse) $('input').focus();
  }

  async function deleteConv(c) {
    if (!confirm(`'${c.title}' 대화를 지울까요?`)) return;
    if (state.stream?.conv === c) stopStream();
    state.convs = state.convs.filter((x) => x !== c);
    if (state.cur === c) { state.cur = null; renderChat(); }
    renderList();
    try { await DB.del(c.id); } catch { /* 이미 없음 */ }
  }

  /* ===== 12. 서랍·시트 열고 닫기 (안드로이드 뒤로가기 버튼으로도 닫힘) ===== */
  let layer = null;   // 'drawer' 또는 열린 dialog 요소

  function setDrawer(open) {
    document.body.classList.toggle('drawer-open', open);
    $('drawer').inert = !open && !env.wide.matches;
  }
  function openLayer(x) {
    if (layer) closeLayerNow();
    layer = x;
    if (x === 'drawer') setDrawer(true); else x.showModal();
    if (history.state?.layer) history.replaceState({ layer: true }, '');   // 남아 있던 기록 재사용
    else history.pushState({ layer: true }, '');
  }
  function closeLayerNow() {
    const x = layer;
    layer = null;
    if (x === 'drawer') setDrawer(false);
    else if (x && x.open) x.close();
  }
  function closeLayer() {
    if (!layer) return;
    if (history.state?.layer) history.back();   // popstate에서 실제로 닫힘
    else closeLayerNow();
  }
  window.addEventListener('popstate', closeLayerNow);

  /* ===== 13. 설정 ===== */
  function applyLook() {
    const root = document.documentElement;
    if (settings.theme === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', settings.theme);
    root.setAttribute('data-font', settings.font);
    const dark = settings.theme === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    $('metaTheme').setAttribute('content', dark ? '#0F1613' : '#F2F4F1');
  }

  function paintSettings() {
    const list = $('modelList');
    list.textContent = '';
    for (const m of MODELS) {
      list.append(h('button', {
        class: 'choice', type: 'button', role: 'radio', 'aria-checked': String(m.id === settings.model),
        onclick: () => { settings.model = m.id; saveSettings(); paintSettings(); },
      }, h('span', { class: 'choice-dot' }), h('span', null, h('span', { class: 'choice-name', text: m.name }), h('span', { class: 'choice-desc', text: m.desc }))));
    }
    for (const [id, key] of [['segTheme', 'theme'], ['segFont', 'font']]) {
      $(id).querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === settings[key])));
    }
    $('nick').value = settings.nick;
    const u = store.get('fa.usage', {})[monthKey()];
    $('usage').textContent = u && u.turns ? `약 ${u.usd.toFixed(2)}달러, 답변 ${u.turns}회` : '아직 사용 기록이 없어요';
    const k = settings.apiKey;
    $('keyMask').textContent = k ? `${k.slice(0, 10)}…${k.slice(-4)}` : '입력한 키가 없어요';
    $('ver').textContent = `우리집 AI ${APP_VERSION}`;
  }

  function openSettings() {
    paintSettings();
    openLayer($('dlgSettings'));
  }

  /* ===== 14. 홈 화면에 추가(설치) 안내 ===== */
  let installEvt = null;   // 안드로이드 Chrome이 주는 '설치' 기회
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvt = e;
    paintInstall();
  });
  window.addEventListener('appinstalled', () => {
    installEvt = null;
    $('tip').hidden = true;
    paintInstall();
    toast('홈 화면에 추가했어요');
  });

  function installSteps() {
    if (env.ios) return [
      '화면 아래나 주소창 옆의 **공유** 버튼을 누릅니다. 네모에서 화살표가 위로 나온 모양이고, 안 보이면 **⋯** 안에 있어요.',
      '목록을 내려 **홈 화면에 추가**를 누릅니다.',
      '오른쪽 위 **추가**를 누릅니다.',
    ];
    if (env.android) return [
      'Chrome 오른쪽 위 **⋮** 메뉴를 누릅니다.',
      '**앱 설치** 또는 **홈 화면에 추가**를 누릅니다.',
      '**설치**를 누릅니다.',
    ];
    return [
      '주소창 오른쪽의 **설치** 아이콘을 누릅니다. 없으면 브라우저 메뉴에서 **앱 설치**를 찾습니다.',
      '**설치**를 누릅니다.',
    ];
  }

  function paintInstall() {
    for (const id of ['wInstallSteps', 'insSteps']) {
      const ol = $(id);
      ol.textContent = '';
      ol.hidden = !!installEvt;                       // 버튼 한 번으로 설치할 수 있으면 단계 설명은 숨김
      for (const s of installSteps()) ol.append(h('li', null, rich(s)));
    }
    $('btnInstallNow').hidden = !installEvt;
    $('btnInstallNow2').hidden = !installEvt;
  }

  async function installNow() {
    if (!installEvt) return;
    const evt = installEvt;
    installEvt = null;
    evt.prompt();
    try { await evt.userChoice; } catch { /* 닫음 */ }
    paintInstall();
  }

  // 카카오톡 등 메신저 안에서 열렸을 때 기본 브라우저로 넘기기
  function openExternal() {
    const url = location.href.split('#')[0];
    if (env.kakao) { location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(url); return; }
    if (env.android) { location.href = 'intent://' + url.replace(/^https?:\/\//, '') + '#Intent;scheme=https;package=com.android.chrome;end'; return; }
    copyText(url).then((ok) => toast(ok ? '주소를 복사했어요. Safari 주소창에 붙여넣어 주세요.' : '메뉴에서 "기본 브라우저로 열기"를 눌러 주세요.'));
  }

  // 안내 띠는 대화를 시작하기 전(빈 화면)에만 보여 줍니다.
  function maybeTip() {
    const chatting = !!state.cur && state.cur.messages.length > 0;
    $('tip').hidden = chatting || !settings.apiKey || !(env.mobile && !env.standalone && !settings.tipHidden && !env.inApp);
  }

  /* ===== 15. 첫 화면: 키 입력 ===== */
  let skipInstall = false;

  function showWelcome(changing) {
    if (layer) closeLayerNow();
    stopStream();
    const needInstall = env.mobile && !env.standalone && !env.inApp && !changing;
    // iPhone은 Safari와 홈 화면 앱의 저장소가 서로 달라서, 추가한 앱 안에서 키를 넣어야 한 번에 끝납니다.
    // 메신저 안 브라우저도 저장소가 따로라서 같은 이유로 키 입력을 뒤로 미룹니다.
    const keyLater = !changing && !skipInstall && ((needInstall && env.ios) || env.inApp);
    $('wInApp').hidden = !env.inApp || changing;
    $('wInstall').hidden = !needInstall || skipInstall;
    $('wInstallAfter').hidden = !env.ios;
    $('btnSkipInstall').hidden = !keyLater;
    $('wKey').hidden = keyLater;
    $('wKeyTitle').textContent = changing ? '새 키를 붙여넣으세요' : '받은 키를 붙여넣으세요';
    $('btnKeyCancel').hidden = !changing || !settings.apiKey;
    $('keyInput').value = '';
    showKeyErr('');
    paintInstall();
    $('welcome').hidden = false;
    $('app').inert = true;
    $('drawer').inert = true;
  }

  function hideWelcome() {
    $('welcome').hidden = true;
    $('app').inert = false;
    $('drawer').inert = !env.wide.matches && !document.body.classList.contains('drawer-open');
    maybeTip();
  }

  function showKeyErr(text) {
    const p = $('keyErr');
    p.textContent = text;
    p.hidden = !text;
  }

  async function submitKey() {
    const key = $('keyInput').value.replace(/\s+/g, '');
    if (!key) { showKeyErr('키를 붙여넣어 주세요.'); return; }
    const btn = $('btnStart');
    const prev = settings.apiKey;
    settings.apiKey = key;
    btn.disabled = true;
    btn.textContent = '키 확인 중';
    showKeyErr('');
    let problem = null;
    try {
      // 가장 저렴한 모델로 아주 짧게 한 번 호출해서 키가 맞는지 확인합니다.
      await callApi({ model: KEY_CHECK_MODEL, messages: [{ role: 'user', content: '안녕' }], maxTokens: 8, stream: false });
    } catch (err) {
      problem = explainError(err);
    } finally {
      btn.disabled = false;
      btn.textContent = '시작하기';
    }
    if (problem && ['key', 'org', 'net'].includes(problem.kind)) {
      settings.apiKey = prev;
      showKeyErr(`${problem.title}. ${problem.detail}`);
      return;
    }
    saveSettings();
    hideWelcome();
    if (problem) toast(problem.title);   // 한도 초과 등: 키는 맞으므로 저장은 함
    else toast('준비됐어요');
  }

  /* ===== 16. 화면 높이 맞추기 (키보드가 올라올 때) ===== */
  function fitViewport() {
    const vv = window.visualViewport;
    if (!vv || Math.abs(vv.scale - 1) > 0.01) return;   // 확대 중에는 건드리지 않음
    const root = document.documentElement;
    root.style.setProperty('--app-h', vv.height + 'px');
    root.style.setProperty('--vv-top', vv.offsetTop + 'px');
    stickBottom();
  }

  /* ===== 17. 이벤트 연결 ===== */
  function bind() {
    const input = $('input');

    input.addEventListener('input', () => { autosize(); updateSend(); });
    input.addEventListener('keydown', (e) => {
      // PC: Enter로 보내기, Shift+Enter로 줄바꿈. 한글 조합 중(isComposing)에는 보내지 않음.
      // 휴대폰: Enter는 줄바꿈, 보내기는 버튼으로.
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !env.coarse) {
        e.preventDefault();
        send();
      }
    });
    input.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); addImages(files); }
    });
    input.addEventListener('focus', () => { pinned = true; setTimeout(stickBottom, 250); });

    $('btnSend').addEventListener('click', () => (state.stream ? stopStream() : send()));
    $('btnAttach').addEventListener('click', () => $('file').click());
    $('file').addEventListener('change', (e) => { addImages([...e.target.files]); e.target.value = ''; });

    const sc = $('scroll');
    sc.addEventListener('scroll', () => {
      pinned = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80;
      $('btnDown').hidden = pinned;
    }, { passive: true });
    $('btnDown').addEventListener('click', () => { pinned = true; stickBottom(); $('btnDown').hidden = true; });

    // 코드 블록의 '복사' 버튼
    $('msgs').addEventListener('click', async (e) => {
      const btn = e.target.closest('.code-copy');
      if (!btn) return;
      const code = btn.parentNode.querySelector('pre');
      const ok = await copyText(code ? code.textContent : '');
      btn.textContent = ok ? '복사됨' : '실패';
      setTimeout(() => { btn.textContent = '복사'; }, 1500);
    });

    // 서랍
    $('btnMenu').addEventListener('click', () => openLayer('drawer'));
    $('btnDrawerClose').addEventListener('click', closeLayer);
    $('scrim').addEventListener('click', closeLayer);
    $('btnNew').addEventListener('click', newChat);
    $('btnNewSide').addEventListener('click', newChat);
    $('btnSettings').addEventListener('click', openSettings);
    env.wide.addEventListener('change', () => {
      if (env.wide.matches && layer === 'drawer') closeLayer();
      $('drawer').inert = !env.wide.matches && !document.body.classList.contains('drawer-open');
    });

    // 시트 공통: 닫기 버튼, 바깥 누르기, Esc
    document.querySelectorAll('dialog').forEach((dlg) => {
      dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeLayer));
      dlg.addEventListener('click', (e) => { if (e.target === dlg) closeLayer(); });
      dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeLayer(); });
    });

    // 설정
    $('segTheme').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      settings.theme = b.dataset.v;
      saveSettings(); applyLook(); paintSettings();
    });
    $('segFont').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      settings.font = b.dataset.v;
      saveSettings(); applyLook(); paintSettings();
    });
    $('nick').addEventListener('input', (e) => {
      settings.nick = e.target.value.trim();
      saveSettings();
      $('hello').textContent = hello();
    });
    $('btnKeyChange').addEventListener('click', () => showWelcome(true));
    $('btnWipe').addEventListener('click', async () => {
      if (!confirm('이 기기에 저장된 모든 대화를 지울까요? 되돌릴 수 없어요.')) return;
      stopStream();
      state.convs = [];
      state.cur = null;
      try { await DB.clear(); } catch { /* 무시 */ }
      renderChat();
      renderList();
      toast('모든 대화를 지웠어요');
    });
    $('btnHow').addEventListener('click', () => { paintInstall(); openLayer($('dlgInstall')); });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyLook);

    // 설치 안내
    $('tipHow').addEventListener('click', () => { paintInstall(); openLayer($('dlgInstall')); });
    $('tipClose').addEventListener('click', () => { settings.tipHidden = true; saveSettings(); $('tip').hidden = true; });
    $('btnInstallNow').addEventListener('click', installNow);
    $('btnInstallNow2').addEventListener('click', installNow);
    $('btnExternal').addEventListener('click', openExternal);
    $('btnSkipInstall').addEventListener('click', () => { skipInstall = true; showWelcome(false); });

    // 키 입력
    $('btnStart').addEventListener('click', submitKey);
    $('keyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitKey(); });
    $('btnPaste').addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) $('keyInput').value = text.trim();
      } catch {
        toast('입력 칸을 길게 눌러 붙여넣어 주세요');
        $('keyInput').focus();
      }
    });
    $('btnKeyCancel').addEventListener('click', hideWelcome);

    // 앱이 뒤로 갈 때: 받는 중이던 답변을 저장해 둠
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && state.stream) persist(state.stream.conv);
    });

    if (window.visualViewport) {
      visualViewport.addEventListener('resize', fitViewport);
      visualViewport.addEventListener('scroll', fitViewport);
    }
  }

  /* ===== 18. 시작 ===== */
  async function init() {
    document.querySelectorAll('[data-icon]').forEach((el) => el.prepend(icon(el.dataset.icon)));
    if (history.state?.layer) history.replaceState(null, '');
    applyLook();
    bind();
    fitViewport();
    renderIdeas();
    updateSend();
    setDrawer(false);

    let saved = [];
    try { saved = (await DB.all()) || []; } catch { saved = []; }
    for (const c of saved) {
      for (const m of c.messages || []) {
        // 받는 도중에 앱이 꺼졌던 답변은 '멈춤'으로 표시
        if (m.role === 'assistant' && !m.stopReason && !m.error) m.stopped = true;
      }
    }
    state.convs = saved.filter((c) => c && c.id && Array.isArray(c.messages));
    renderList();
    renderChat();

    if (!settings.apiKey) showWelcome(false);
    else maybeTip();

    try { navigator.storage?.persist?.(); } catch { /* 지원 안 함 */ }

    // 오프라인에서도 화면이 열리도록 서비스워커 등록 (https 또는 localhost에서만)
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || local)) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  init();
})();

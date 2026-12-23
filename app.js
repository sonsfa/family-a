/* ==========================================================
   우리집 AI — 서버 없이 동작하는 가족용 채팅 앱 (PWA)
   - 이 기기에서 Claude API와 ChatGPT(OpenAI) API를 직접 호출합니다.
   - 사용 키와 대화 기록은 이 기기(브라우저 저장소)에만 저장합니다.
   ========================================================== */
'use strict';
(() => {

  /* ===== 1. 설정값: 바꾸고 싶은 것은 대부분 여기 있습니다 ===== */
  const APP_VERSION = '1.1.0';
  const HISTORY_LIMIT = 40;             // API로 보내는 최근 메시지 수 (긴 대화의 비용 관리)
  const HISTORY_STEP = 10;              // 오래된 메시지를 10개 단위로 잘라 캐시가 유지되게 함
  const IMAGE_MAX_EDGE = 1568;          // 사진 긴 변(px). 보내기 전에 이 크기로 줄입니다.
  const IMAGE_QUALITY = 0.85;
  const MAX_IMAGES = 4;                 // 메시지 한 번에 붙일 수 있는 사진 수

  // AI 서비스 두 곳. 키는 서비스마다 따로 넣고, 키를 넣은 쪽의 답변 방식만 고를 수 있습니다.
  const PROVIDERS = {
    anthropic: {
      name: 'Claude',
      url: 'https://api.anthropic.com/v1/messages',
      apiVersion: '2026-10-21',         // anthropic-version 헤더
      keyField: 'apiKey',               // 기기에 저장되는 이름 (v1.0.0과 같게 유지)
      keyHint: 'sk-ant-…',
      maxTokens: 16000,                 // 답변 한 번의 최대 길이(토큰). 쓴 만큼만 과금됩니다.
      checkModel: 'claude-haiku-5-5',   // 키 확인용: 가장 저렴한 모델로 아주 짧게 한 번 호출
      defaultModel: 'claude-sonnet-5-6',
    },
    openai: {
      name: 'ChatGPT',
      url: 'https://api.openai.com/v1/responses',
      keyField: 'openaiKey',
      keyHint: 'sk-…',
      maxTokens: 32000,                 // 생각(추론)에 쓰는 토큰도 여기에 포함되므로 넉넉하게
      checkModel: 'gpt-6-luna',
      defaultModel: 'gpt-6.2-sol',
    },
  };
  const PROVIDER_ORDER = ['anthropic', 'openai'];   // 설정 화면에 보이는 순서

  // 답변 방식(모델). 가격은 100만 토큰당 달러이며 사용량 추정에만 씁니다.
  // inPrice: 입력, readPrice: 캐시에서 읽은 입력, outPrice: 출력. 캐시에 쓰는 입력은 두 서비스 모두 입력의 1.25배.
  const MODELS = [
    { id: 'claude-haiku-5-5',  provider: 'anthropic', name: '빠르게',   desc: '간단한 질문에 좋아요. 가장 저렴해요.',     inPrice: 0.10, readPrice: 0.01, outPrice: 0.50 },
    { id: 'claude-sonnet-5-6', provider: 'anthropic', name: '균형 있게', desc: '대부분의 대화에 알맞아요.',               inPrice: 2,    readPrice: 0.10, outPrice: 10 },
    { id: 'claude-opus-5-6',   provider: 'anthropic', name: '꼼꼼하게', desc: '어려운 문제에 써요. 비용이 가장 높아요.', inPrice: 4,    readPrice: 0.20, outPrice: 20 },
    { id: 'gpt-6-luna',        provider: 'openai',    name: '빠르게',   desc: '간단한 질문에 좋아요. 가장 저렴해요.',     inPrice: 0.10, readPrice: 0.01, outPrice: 0.50 },
    { id: 'gpt-6.2-sol',       provider: 'openai',    name: '균형 있게', desc: '대부분의 대화에 알맞아요.',               inPrice: 2,    readPrice: 0.10, outPrice: 10 },
    { id: 'gpt-6.3-astra',     provider: 'openai',    name: '꼼꼼하게', desc: '어려운 문제에 써요. 비용이 가장 높아요.', inPrice: 8,    readPrice: 0.40, outPrice: 40 },
  ];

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
    { apiKey: '', openaiKey: '', model: PROVIDERS.anthropic.defaultModel, nick: '', theme: 'auto', font: 'normal', tipHidden: false },
    store.get('fa.settings', {}),
  );
  const saveSettings = () => store.set('fa.settings', settings);

  const modelOf = (id) => MODELS.find((m) => m.id === id);
  const keyOf = (p) => settings[PROVIDERS[p].keyField] || '';
  const hasAnyKey = () => PROVIDER_ORDER.some((p) => keyOf(p));
  const labelOf = (id) => { const m = modelOf(id); return m ? `${PROVIDERS[m.provider].name} ${m.name}` : ''; };

  // 고른 답변 방식의 키가 없으면(또는 없어진 모델이면) 키가 있는 서비스의 기본 방식으로 바꿉니다.
  function ensureModel() {
    const cur = modelOf(settings.model);
    if (cur && keyOf(cur.provider)) return;
    const p = PROVIDER_ORDER.find((x) => keyOf(x));
    if (p) settings.model = PROVIDERS[p].defaultModel;
    else if (!cur) settings.model = PROVIDERS.anthropic.defaultModel;
    else return;        // 키가 하나도 없으면 고른 방식을 그대로 둠
    saveSettings();
  }
  ensureModel();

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
        stopped: !!m.stopped, stopReason: m.stopReason || null, error: m.error || null, model: m.model || null,
      })),
    };
    DB.put(copy).catch(() => {
      if (!warnedSave) { warnedSave = true; toast('저장 공간이 부족해 대화를 저장하지 못했어요'); }
    });
  }

  // (3) 이번 달 사용량(추정). 서비스별로 따로 셉니다.
  const monthKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  function readUsage() {
    const cur = store.get('fa.usage', {})[monthKey()] || {};
    if (typeof cur.usd === 'number') return { anthropic: { usd: cur.usd, turns: cur.turns || 0 } };   // v1.0.0 형식
    return cur;
  }
  // u: { fresh: 새 입력, write: 캐시에 쓴 입력, read: 캐시에서 읽은 입력, out: 출력 } (토큰 수)
  function recordUsage(modelId, u) {
    const m = modelOf(modelId);
    if (!m || !u) return;
    const usd = (u.fresh * m.inPrice + u.write * m.inPrice * 1.25 + u.read * m.readPrice + u.out * m.outPrice) / 1e6;
    const month = readUsage();
    const cur = month[m.provider] || { usd: 0, turns: 0 };
    cur.usd += usd;
    cur.turns += 1;
    month[m.provider] = cur;
    store.set('fa.usage', { [monthKey()]: month });   // 이번 달 것만 보관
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

  /* ===== 6. AI 호출 (Claude, ChatGPT) ===== */
  class ApiError extends Error {
    constructor(status, type, message, code, param) {
      super(message || type || code || 'API error');
      this.status = status;
      this.type = type || '';
      this.code = code || '';
      this.param = param || '';
      this.detail = message || '';
    }
  }

  // 서비스마다 다른 인증 헤더. 키는 자기 서비스로만 보냅니다.
  const AUTH = {
    anthropic: (key) => ({
      'x-api-key': key,
      'anthropic-version': PROVIDERS.anthropic.apiVersion,
      'anthropic-dangerous-direct-browser-access': 'true',   // 브라우저에서 직접 호출할 때 필요한 헤더
    }),
    openai: (key) => ({ authorization: `Bearer ${key}` }),
  };

  async function post(provider, key, body, signal) {
    const res = await fetch(PROVIDERS[provider].url, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', ...AUTH[provider](key) },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let e = {};
      try { e = (await res.json())?.error || {}; } catch { /* 본문 없음 */ }
      throw new ApiError(res.status, e.type, e.message, e.code, e.param);
    }
    return res;
  }

  // 스트리밍(SSE) 읽기: 빈 줄로 구분된 이벤트의 data: 줄을 JSON으로 해석해 onEvent로 넘깁니다.
  async function readSSE(res, onEvent) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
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
          onEvent(ev);
        }
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  // 아래 두 함수는 같은 약속을 따릅니다.
  //   req: { key, model, system, turns, signal, onText(글 조각), onThinking(생각 중인지) }
  //   out: { usage, stopReason } 을 채워 줍니다. 문제가 생기면 ApiError를 던집니다.

  // --- Claude (Anthropic Messages API) ---
  async function chatAnthropic(req, out) {
    const res = await post('anthropic', req.key, {
      model: req.model,
      max_tokens: PROVIDERS.anthropic.maxTokens,
      system: req.system,
      messages: req.turns.map((t) => ({
        role: t.role,
        content: t.parts.map((p) => (p.kind === 'image'
          ? { type: 'image', source: { type: 'base64', media_type: p.type, data: p.data } }
          : { type: 'text', text: p.text })),
      })),
      stream: true,
      cache_control: { type: 'ephemeral' },   // 자동 프롬프트 캐싱: 이어지는 대화의 입력 비용을 줄임
    }, req.signal);

    let raw = {};
    let finished = false;
    const usage = () => {
      out.usage = {
        fresh: raw.input_tokens || 0,
        write: raw.cache_creation_input_tokens || 0,
        read: raw.cache_read_input_tokens || 0,
        out: raw.output_tokens || 0,
      };
    };
    await readSSE(res, (ev) => {
      switch (ev.type) {
        case 'error':
          throw new ApiError(0, ev.error?.type, ev.error?.message);
        case 'message_start':
          raw = { ...(ev.message?.usage || {}) };
          usage();
          break;
        case 'content_block_start':
          req.onThinking((ev.content_block?.type || '').includes('thinking'));
          break;
        case 'content_block_delta':
          if (ev.delta?.type === 'text_delta') req.onText(ev.delta.text || '');
          break;
        case 'message_delta':
          if (ev.delta?.stop_reason) { out.stopReason = ev.delta.stop_reason; finished = true; }
          if (ev.usage) { raw = { ...raw, ...ev.usage }; usage(); }
          break;
        case 'message_stop':
          finished = true;
          break;
        default:   // ping, content_block_stop, 새로 생긴 이벤트는 무시
      }
    });
    if (!finished) throw new ApiError(0, 'stream_cut');
  }

  // --- ChatGPT (OpenAI Responses API) ---
  async function chatOpenAI(req, out) {
    const body = {
      model: req.model,
      instructions: req.system,
      input: req.turns.map((t) => (t.role === 'assistant'
        ? { role: 'assistant', content: t.parts.map((p) => p.text).join('\n\n') }
        : {
          role: 'user',
          content: t.parts.map((p) => (p.kind === 'image'
            ? { type: 'input_image', image_url: `data:${p.type};base64,${p.data}` }
            : { type: 'input_text', text: p.text })),
        })),
      max_output_tokens: PROVIDERS.openai.maxTokens,
      store: false,          // 대화 내용을 OpenAI 쪽에 보관하지 않음
      stream: true,
    };

    let res;
    try {
      res = await post('openai', req.key, body, req.signal);
    } catch (err) {
      // 조직 인증 전에는 일부 모델의 실시간 표시(스트리밍)가 막혀 있습니다. 그때는 한 번에 받아서 보여 줍니다.
      if (!(err instanceof ApiError) || err.status !== 400 || err.param !== 'stream') throw err;
      const whole = await (await post('openai', req.key, { ...body, stream: false }, req.signal)).json();
      finishOpenAI(whole, req, out, true);
      return;
    }

    let finished = false;
    await readSSE(res, (ev) => {
      switch (ev.type) {
        case 'error':
          throw new ApiError(0, '', ev.message, ev.code, ev.param);
        case 'response.output_item.added':
          if (ev.item?.type === 'reasoning') req.onThinking(true);
          break;
        case 'response.output_text.delta':
        case 'response.refusal.delta':
          req.onText(ev.delta || '');
          break;
        case 'response.completed':
        case 'response.incomplete':
          finishOpenAI(ev.response, req, out, false);
          finished = true;
          break;
        case 'response.failed':
          finishOpenAI(ev.response, req, out, false);   // 여기서 오류를 던집니다
          break;
        default:   // 그 밖의 이벤트는 무시
      }
    });
    if (!finished) throw new ApiError(0, 'stream_cut');
  }

  // 끝난 응답에서 사용량과 종료 이유를 읽습니다. showText가 참이면 본문도 화면에 내보냅니다.
  function finishOpenAI(response, req, out, showText) {
    const r = response || {};
    const u = r.usage;
    if (u) {
      const read = u.input_tokens_details?.cached_tokens || 0;
      const write = u.input_tokens_details?.cache_write_tokens || 0;
      out.usage = { fresh: Math.max(0, (u.input_tokens || 0) - read - write), write, read, out: u.output_tokens || 0 };
    }
    if (r.status === 'failed') throw new ApiError(0, '', r.error?.message, r.error?.code);
    if (showText) {
      for (const item of r.output || []) {
        if (item.type !== 'message') continue;
        for (const part of item.content || []) req.onText(part.text || part.refusal || '');
      }
    }
    const why = r.incomplete_details?.reason;
    out.stopReason = r.status !== 'incomplete' ? 'end_turn'
      : why === 'max_output_tokens' ? 'max_tokens'
        : why === 'content_filter' ? 'refusal' : 'cut';
  }

  const CHAT = { anthropic: chatAnthropic, openai: chatOpenAI };

  // 키 확인: 아주 짧게 한 번 호출해 봅니다. 문제가 있으면 ApiError를 던집니다.
  async function checkKey(provider, key) {
    const model = PROVIDERS[provider].checkModel;
    const body = provider === 'anthropic'
      ? { model, max_tokens: 8, messages: [{ role: 'user', content: '안녕' }] }
      : { model, input: '안녕', max_output_tokens: 16, store: false };
    await post(provider, key, body);
  }

  // 오류를 사용자가 이해할 말로 바꿉니다. (무슨 일인지 + 어떻게 하면 되는지)
  const CREDIT_CODES = ['credit_balance_exhausted', 'insufficient_quota', 'organization_spend_limit_exceeded',
    'project_spend_limit_exceeded', 'api_key_spend_limit_exceeded', 'organization_usage_limit_exceeded'];

  function explainError(err, provider) {
    const pname = PROVIDERS[provider].name;
    if (!(err instanceof ApiError)) {
      // 요청이 서버에 닿지 못한 경우 (오프라인이거나, 서비스 쪽에서 앱의 직접 연결을 받지 않는 경우)
      return navigator.onLine === false
        ? { kind: 'net', title: '인터넷 연결을 확인해 주세요', detail: '연결이 끊겨 답변을 받지 못했어요.', raw: '' }
        : { kind: 'net', title: `${pname}에 연결하지 못했어요`, detail: '인터넷 연결을 확인하고 조금 뒤에 다시 시도해 주세요.', raw: '' };
    }
    const s = err.status, t = err.type, c = err.code, raw = err.detail, low = raw.toLowerCase();
    const out = (kind, title, detail) => ({ kind, title, detail, raw: raw ? `${s || ''} ${raw}`.trim() : '' });
    const other = PROVIDER_ORDER.find((p) => p !== provider && keyOf(p));
    const swap = other ? ` 설정에서 ${PROVIDERS[other].name}로 바꾸면 계속 쓸 수 있어요.` : '';

    if (t === 'stream_cut') return out('net', '답변이 중간에 끊겼어요', '다시 시도해 주세요.');
    if (low.includes('must be verified')) return out('verify', '조직 인증이 필요한 답변 방식이에요', '키를 준 사람에게 OpenAI 조직 인증을 부탁하거나, 설정에서 다른 답변 방식을 골라 주세요.');
    if (s === 401 && low.includes('cors')) return out('org', '이 키는 앱에서 바로 쓸 수 없게 막혀 있어요', '키를 준 사람에게 조직의 데이터 보존 설정을 확인해 달라고 하세요.');
    if (s === 401 || t === 'authentication_error' || c === 'invalid_api_key') return out('key', `${pname} 키가 맞지 않아요`, '키가 바뀌었거나 삭제됐을 수 있어요. 새 키를 받아 다시 입력해 주세요.');
    if (s === 402 || t === 'billing_error' || t === 'insufficient_quota' || CREDIT_CODES.includes(c)
      || low.includes('credit balance') || low.includes('usage limit') || low.includes('spend limit')) {
      return out('credit', `${pname} 사용 한도를 다 썼어요`, `키를 준 사람에게 알려 주세요.${swap}`);
    }
    if (s === 403 && low.includes('country')) return out('region', '이 지역에서는 쓸 수 없어요', `${pname}가 지원하지 않는 지역의 인터넷으로 접속했어요.`);
    if (s === 404 || t === 'not_found_error' || c === 'model_not_found') return out('model', '선택한 답변 방식을 지금 쓸 수 없어요', '설정에서 다른 답변 방식을 골라 주세요.');
    if (s === 403 || t === 'permission_error') return out('key', `이 ${pname} 키로는 사용할 수 없어요`, '키를 준 사람에게 키 권한을 확인해 달라고 하세요.');
    if (s === 413 || t === 'request_too_large' || c === 'context_length_exceeded') return out('size', '보낸 내용이 너무 커요', '사진 수를 줄이거나 새 대화에서 다시 보내 주세요.');
    if (s === 429 || t === 'rate_limit_error') return out('busy', '요청이 잠시 몰렸어요', '조금 뒤에 다시 시도해 주세요.');
    if (s === 400 || t === 'invalid_request_error') return out('bad', '요청을 처리하지 못했어요', '새 대화에서 다시 시도해 주세요.');
    return out('busy', `${pname} 서버가 혼잡해요`, '조금 뒤에 다시 시도해 주세요.');
  }

  // 화면의 대화 기록 → 두 서비스에 공통인 형태 [{ role, parts: [{ kind: 'image' | 'text', ... }] }]
  // 대화 도중에 서비스를 바꿔도, 앞선 대화가 그대로 새 서비스에 전달됩니다.
  function buildTurns(conv, upto) {
    const end = conv.messages.indexOf(upto);
    let list = conv.messages.slice(0, end < 0 ? conv.messages.length : end)
      .filter((m) => (m.role === 'user' ? (m.text?.trim() || m.images?.length) : m.text?.trim()));
    if (list.length > HISTORY_LIMIT) {
      const drop = Math.ceil((list.length - HISTORY_LIMIT) / HISTORY_STEP) * HISTORY_STEP;
      list = list.slice(drop);
    }
    while (list.length && list[0].role !== 'user') list.shift();
    const turns = [];
    for (const m of list) {
      const parts = [];
      if (m.role === 'user') {
        for (const im of m.images || []) parts.push({ kind: 'image', type: im.type, data: im.data });
        if (m.text?.trim()) parts.push({ kind: 'text', text: m.text });
      } else {
        parts.push({ kind: 'text', text: m.text.trim() });
      }
      const last = turns[turns.length - 1];
      if (last && last.role === m.role) last.parts.push(...parts);   // 같은 쪽이 연달아 나오면 합침
      else turns.push({ role: m.role, parts });
    }
    return turns;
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
    else if (m.stopReason === 'cut') note('답변이 여기서 끊겼어요.');
    else if (!m.text) note('답변이 비어 있어요.');

    const acts = h('div', { class: 'acts' });
    const act = (name, label, fn) => acts.append(h('button', { class: 'act', type: 'button', onclick: fn }, icon(name), h('span', { text: label })));
    if (m.text) act('copy', '복사', async () => toast((await copyText(m.text)) ? '복사했어요' : '복사하지 못했어요'));
    if (isLast && !m.error) {
      if (m.stopReason === 'max_tokens') act('down', '이어서 쓰기', () => send('이어서 계속 써 주세요.'));
      act('redo', '다시 생성', () => regenerate(m));
    }
    if (acts.childNodes.length) {
      const by = labelOf(m.model);   // 어느 서비스의 어떤 방식이 답했는지
      if (by) acts.append(h('span', { class: 'by', text: by }));
      li.append(acts);
    }
  }

  function errorBox(m, isLast) {
    const e = m.error;
    const box = h('div', { class: 'err', role: 'alert' },
      h('p', { class: 'err-title', text: e.title }),
      h('p', { class: 'err-detail', text: e.detail }));
    if (e.raw) box.append(h('p', { class: 'err-raw', text: e.raw }));
    const acts = h('div', { class: 'err-acts' });
    if (isLast && e.kind !== 'key' && e.kind !== 'org') acts.append(h('button', { class: 'btn', type: 'button', text: '다시 시도', onclick: () => regenerate(m) }));
    if (e.kind === 'key') acts.append(h('button', { class: 'btn', type: 'button', text: '키 다시 입력', onclick: () => showWelcome((modelOf(m.model) || modelOf(settings.model)).provider) }));
    const canSwap = PROVIDER_ORDER.filter((p) => keyOf(p)).length > 1;
    if (e.kind === 'model' || e.kind === 'verify' || (e.kind === 'credit' && canSwap)) acts.append(h('button', { class: 'btn ghost', type: 'button', text: '설정 열기', onclick: openSettings }));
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

  // 지금 고른 답변 방식에 쓸 키가 있는지 확인하고, 하나도 없으면 키 입력 화면을 엽니다.
  function readyToAsk() {
    ensureModel();
    if (keyOf(modelOf(settings.model).provider)) return true;
    showWelcome(null);
    return false;
  }

  async function send(preset) {
    if (state.stream) return;
    const input = $('input');
    const text = (preset != null ? preset : input.value).trim();
    const images = preset != null ? [] : state.pending;
    if (!text && !images.length) return;
    if (!readyToAsk()) return;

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
    if (state.stream || !state.cur || !readyToAsk()) return;
    run(state.cur, m);
  }

  async function run(conv, m) {
    const model = modelOf(settings.model);    // 설정에서 고른 답변 방식
    const provider = model.provider;
    const ctrl = new AbortController();
    const out = { usage: null, stopReason: null };
    Object.assign(m, { text: '', pending: true, thinking: false, error: null, stopped: false, stopReason: null, model: model.id });
    state.stream = { ctrl, conv, m };
    updateSend();
    paintMsg(m);
    persist(conv);

    try {
      await CHAT[provider]({
        key: keyOf(provider),
        model: model.id,
        system: buildSystem(),
        turns: buildTurns(conv, m),
        signal: ctrl.signal,
        onText(delta) { m.text += delta; m.thinking = false; schedulePaint(m); },
        onThinking(on) { m.thinking = on; schedulePaint(m); },
      }, out);
      m.stopReason = out.stopReason || 'end_turn';
    } catch (err) {
      if (err?.name === 'AbortError') m.stopped = true;
      else m.error = explainError(err, provider);
    } finally {
      if (out.usage) recordUsage(model.id, out.usage);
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

  const maskKey = (k) => `${k.slice(0, 10)}…${k.slice(-4)}`;

  function paintSettings() {
    // 답변 방식: 서비스별로 묶어서 보여 줍니다. 키가 없는 서비스에는 '키 넣기' 버튼만 둡니다.
    const list = $('modelList');
    list.textContent = '';
    for (const p of PROVIDER_ORDER) {
      const name = PROVIDERS[p].name;
      const group = h('div', { class: 'group', role: 'group', 'aria-label': name }, h('p', { class: 'group-name', text: name }));
      if (!keyOf(p)) {
        group.append(h('button', { class: 'btn ghost wide', type: 'button', text: `${name} 키 넣기`, onclick: () => showWelcome(p, true) }));
      } else {
        for (const m of MODELS.filter((x) => x.provider === p)) {
          group.append(h('button', {
            class: 'choice', type: 'button', role: 'radio', 'aria-checked': String(m.id === settings.model),
            onclick: () => { settings.model = m.id; saveSettings(); paintSettings(); },
          }, h('span', { class: 'choice-dot' }), h('span', null, h('span', { class: 'choice-name', text: m.name }), h('span', { class: 'choice-desc', text: m.desc }))));
        }
      }
      list.append(group);
    }

    for (const [id, key] of [['segTheme', 'theme'], ['segFont', 'font']]) {
      $(id).querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === settings[key])));
    }
    $('nick').value = settings.nick;

    // 이번 달 사용량: 서비스별 한 줄
    const usage = readUsage();
    const box = $('usage');
    box.textContent = '';
    const used = PROVIDER_ORDER.filter((p) => usage[p] && usage[p].turns);
    if (!used.length) box.append(h('p', { class: 'usage-row', text: '아직 사용 기록이 없어요' }));
    for (const p of used) {
      box.append(h('p', { class: 'usage-row' },
        h('span', { class: 'usage-name', text: PROVIDERS[p].name }),
        h('span', { class: 'usage-value', text: `약 ${usage[p].usd.toFixed(2)}달러, 답변 ${usage[p].turns}회` })));
    }

    // 사용 키: 서비스별로 넣기·바꾸기
    const keys = $('keyList');
    keys.textContent = '';
    for (const p of PROVIDER_ORDER) {
      const k = keyOf(p);
      const name = PROVIDERS[p].name;
      const verb = k ? '바꾸기' : '넣기';
      keys.append(h('div', { class: 'key-item' },
        h('div', { class: 'key-info' },
          h('span', { class: 'key-name', text: name }),
          h('span', { class: 'mono key-mask', text: k ? maskKey(k) : '키 없음' })),
        h('button', { class: 'btn ghost', type: 'button', text: verb, 'aria-label': `${name} 키 ${verb}`, onclick: () => showWelcome(p, true) })));
    }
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
    $('tip').hidden = chatting || !hasAnyKey() || !(env.mobile && !env.standalone && !settings.tipHidden && !env.inApp);
  }

  /* ===== 15. 키 입력 화면 (처음 실행, 키 추가·교체) ===== */
  let skipInstall = false;
  let backToSettings = false;   // 설정에서 왔으면, 끝난 뒤 설정으로 돌아갑니다

  // 키 앞머리로 어느 서비스의 키인지 알아냅니다.
  function detectProvider(key) {
    if (key.startsWith('sk-ant-')) return 'anthropic';
    if (key.startsWith('sk-')) return 'openai';
    return null;
  }

  // target: 넣으려는 서비스('anthropic' | 'openai'). null이면 처음 실행.
  function showWelcome(target, fromSettings) {
    if (layer) closeLayerNow();
    stopStream();
    backToSettings = !!fromSettings;
    const changing = !!target;
    const needInstall = env.mobile && !env.standalone && !env.inApp && !changing;
    // iPhone은 Safari와 홈 화면 앱의 저장소가 서로 달라서, 추가한 앱 안에서 키를 넣어야 한 번에 끝납니다.
    // 메신저 안 브라우저도 저장소가 따로라서 같은 이유로 키 입력을 뒤로 미룹니다.
    const keyLater = !changing && !skipInstall && ((needInstall && env.ios) || env.inApp);
    $('wInApp').hidden = !env.inApp || changing;
    $('wInstall').hidden = !needInstall || skipInstall;
    $('wInstallAfter').hidden = !env.ios;
    $('btnSkipInstall').hidden = !keyLater;
    $('wKey').hidden = keyLater;
    $('wKeyTitle').textContent = target ? `${PROVIDERS[target].name} 키를 붙여넣으세요` : '받은 키를 붙여넣으세요';
    $('wKeyNote').hidden = changing;
    $('keyInput').placeholder = target ? PROVIDERS[target].keyHint : 'sk-…';
    $('keyInput').value = '';
    $('btnStart').textContent = changing ? '키 저장' : '시작하기';
    $('btnKeyCancel').hidden = !changing || !hasAnyKey();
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
    if (backToSettings) { backToSettings = false; openSettings(); }
  }

  function showKeyErr(text) {
    const p = $('keyErr');
    p.textContent = text;
    p.hidden = !text;
  }

  async function submitKey() {
    const key = $('keyInput').value.replace(/\s+/g, '');
    if (!key) { showKeyErr('키를 붙여넣어 주세요.'); return; }
    const provider = detectProvider(key);
    if (!provider) { showKeyErr('키는 sk-로 시작해요. 처음부터 끝까지 복사했는지 확인해 주세요.'); return; }
    const name = PROVIDERS[provider].name;
    const first = !hasAnyKey();
    const btn = $('btnStart');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = `${name} 키 확인 중`;
    showKeyErr('');
    let problem = null;
    try {
      await checkKey(provider, key);
    } catch (err) {
      problem = explainError(err, provider);
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
    if (problem && ['key', 'org', 'net', 'region'].includes(problem.kind)) {
      showKeyErr(`${problem.title}. ${problem.detail}`);
      return;
    }
    settings[PROVIDERS[provider].keyField] = key;
    ensureModel();      // 처음 넣은 키가 ChatGPT 키면 ChatGPT 답변 방식으로 맞춥니다
    saveSettings();
    hideWelcome();
    if (problem && problem.kind === 'credit') toast(problem.title);   // 키는 맞지만 한도를 다 쓴 상태
    else toast(first ? '준비됐어요' : `${name} 키를 저장했어요`);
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
    $('btnSkipInstall').addEventListener('click', () => { skipInstall = true; showWelcome(null); });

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
    // 화면(index.html)과 코드(app.js)의 버전이 다르면 업데이트가 일부만 받아진 것이므로, 한 번 새로 받아 옵니다.
    if (document.documentElement.dataset.app !== APP_VERSION) {
      let retried = true;
      try { retried = !!sessionStorage.getItem('fa.reloaded'); sessionStorage.setItem('fa.reloaded', '1'); } catch { /* 저장 불가 */ }
      if (!retried) { location.reload(); return; }
    }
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

    if (!hasAnyKey()) showWelcome(null);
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

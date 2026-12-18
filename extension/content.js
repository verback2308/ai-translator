// Injected on demand from the popup. Never touches the network itself: all calls go through background.js.

function fmtMoney(value, currency) {
  const d = value < 100 ? 2 : 0;
  return new Intl.NumberFormat('en', { style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(value);
}

// Hint text for the amounts found in one text node: "≈ €12.80 / $13.90". rates = units per 1 USD, targets = ['EUR', 'USD'] etc.
// Amounts already in a target currency are not converted to that same currency.
function hintText(amounts, rates, targets) {
  const hints = [];
  for (const a of amounts || []) {
    const cur = String(a.currency).toUpperCase();
    if (!rates[cur] || !Number.isFinite(a.amount)) continue;
    const parts = targets.filter(t => t !== cur && rates[t]).map(t => fmtMoney((a.amount / rates[cur]) * rates[t], t));
    if (parts.length) hints.push(`≈ ${parts.join(' / ')}`);
  }
  return hints.join('; ');
}

// Cheap pre-check for currency-only mode: a currency symbol or code nearby. Keeps dates and counters away from the model.
const MONEY = /\p{Sc}|(?<!\p{L})(Ft|HUF|EUR|USD|GBP|CHF|PLN|CZK|SEK|NOK|DKK|RON|BGN|RSD|UAH|RUB|kr|zł|Kč|lei|лв|руб|грн|forint)(?!\p{L})/iu;
const looksLikeMoney = (text, context) => /\d/.test(text) && MONEY.test(context);

// Page language from <html lang>, sanity-checked against the text for en/ru: sites sometimes declare the wrong one
// (a Hungarian page with lang="en"). English text has almost no non-ASCII letters (<0.5% even with foreign names),
// Hungarian ~10-14%. Returns '' when the declaration is not believable.
function pageLang(declared, text) {
  const lang = (declared || '').slice(0, 2).toLowerCase();
  const letters = text.slice(0, 5000).match(/\p{L}/gu) || [];
  const share = re => letters.filter(c => re.test(c)).length / (letters.length || 1);
  const cyr = share(/\p{Script=Cyrillic}/u), nonAscii = share(/[^a-z]/i);
  // Trust the declaration unless the text contradicts it (Hungarian pages declaring lang="en").
  if (lang === 'en' ? nonAscii <= 0.03 : lang === 'ru' ? cyr >= 0.5 : lang) return lang;
  // Missing or wrong declaration: guess from the text.
  return letters.length < 50 ? '' : textLang(text);
}

// The two languages plain text can tell apart: only Latin without diacritics is English, mostly Cyrillic is Russian
// (a few English words inside are fine). '' for anything else or too little text.
function textLang(text) {
  const letters = text.slice(0, 5000).match(/\p{L}/gu) || [];
  if (letters.length < 20) return '';
  const share = re => letters.filter(c => re.test(c)).length / letters.length;
  if (share(/\p{Script=Cyrillic}/u) >= 0.5) return 'ru';
  return share(/[^a-z]/i) <= 0.03 ? 'en' : '';
}

// Feeds a streamed {"items":[{...},{...}]} answer piece by piece and calls onItem for every item as soon as it is complete.
function itemScanner(onItem) {
  let buf = '', pos = 0, depth = 0, inStr = false, esc = false, start = -1;
  return piece => {
    buf += piece;
    for (; pos < buf.length; pos++) {
      const c = buf[pos];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{' || c === '[') {
        if (++depth === 3) start = pos; // root object = 1, items array = 2, item = 3
      } else if (c === '}' || c === ']') {
        if (depth-- === 3 && start >= 0) onItem(JSON.parse(buf.slice(start, pos + 1)));
      }
    }
  };
}

if (typeof module !== 'undefined') {
  module.exports = { hintText, itemScanner, looksLikeMoney, pageLang, textLang };
} else if (!document.documentElement.hasAttribute('data-ai-translator')) {
  // The guard lives in the DOM: Safari may run the manifest content script and the popup's executeScript copy in
  // separate worlds, and two copies would both translate and add hints.
  document.documentElement.setAttribute('data-ai-translator', '');
  const api = globalThis.browser || chrome;
  const originals = new Map(); // text node -> original nodeValue
  const SKIP = 'script,style,noscript,textarea,input,select,code,pre';
  const CHUNK_CHARS = 1500; // small chunks: latency is dominated by output tokens, so more parallel requests win
  const PARALLEL = 8;
  const applied = new Map(); // text node -> value we wrote, to tell our writes from page re-renders
  // Currency hints live in their own small element right after the text node: putting them into the text itself
  // made big no-wrap prices (shop cards) much wider and broke the layout.
  const hints = new Map(); // text node -> hint element
  const setHint = (node, text) => {
    hints.get(node)?.remove();
    hints.delete(node);
    if (!text) return;
    const el = document.createElement('span');
    el.dataset.aiTrHint = '';
    el.textContent = `(${text})`;
    el.style.cssText = 'font-size:.6em;font-weight:400;white-space:normal;opacity:.75;margin:0 .3em;letter-spacing:0;text-decoration:none';
    node.after(el);
    hints.set(node, el);
  };
  let hinted = new WeakMap(); // text node -> value already checked for money, so re-scans skip it
  let busy = false, active = null, timer;
  // ponytail: any DOM change re-scans after a pause; a page with a ticking text (countdown) costs a request per tick.
  let quick; // texts the page renders late (framework menus) get cached translations at once, without the pause
  const ours = n => applied.get(n) === n.nodeValue && applied.has(n) || n.id === '__ai_tr_status' || n.dataset?.aiTrHint === '';
  const observer = new MutationObserver(records => {
    if (records.every(m => ours(m.target) || (m.addedNodes.length && [...m.addedNodes].every(ours)))) return;
    if (active === 'translate') quick ||= setTimeout(() => {
      quick = 0;
      if (active === 'translate') pass('translate', [], true);
    }, 300);
    clearTimeout(timer);
    timer = setTimeout(function again() {
      if (!active) return;
      if (busy) timer = setTimeout(again, 1500);
      else start(active);
    }, 1500);
  });

  const ask = async (msg, retries = 2) => {
    const res = await api.runtime.sendMessage(msg).catch(() => undefined);
    // Safari may unload the background page mid-request and drop the reply: resend.
    if (!res && retries) return new Promise(r => setTimeout(r, 500)).then(() => ask(msg, retries - 1));
    if (!res?.ok) throw new Error(res?.error || 'No response from background');
    return res.r;
  };

  // Streams one chunk through background.js; onItem fires per translated item. Retries if Safari drops the port.
  const streamChunk = (payload, onItem, retries = 1) => new Promise((resolve, reject) => {
    const port = api.runtime.connect({ name: 'chunk' });
    const feed = itemScanner(onItem);
    let finished = false;
    port.onMessage.addListener(m => {
      if (m.delta) return feed(m.delta);
      finished = true;
      port.disconnect();
      m.error ? reject(new Error(m.error)) : resolve();
    });
    port.onDisconnect.addListener(() => {
      if (finished) return;
      if (retries) streamChunk(payload, onItem, retries - 1).then(resolve, reject);
      else reject(new Error('No response from background'));
    });
    port.postMessage(payload);
  });

  const status = text => {
    let el = document.getElementById('__ai_tr_status');
    if (!text) return el?.remove();
    if (!el) {
      el = document.createElement('div');
      el.id = '__ai_tr_status';
      el.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;padding:6px 10px;border-radius:6px;background:#222;color:#fff;font:12px system-ui;opacity:.9;pointer-events:none';
      document.documentElement.appendChild(el);
    }
    el.textContent = text;
  };

  // Split prices keep the symbol a few levels away ("72 750" in a span, "Ft" next to its grandparent):
  // climb up to 4 ancestors while their text stays short. Returns that ancestor's text (without our hints) or ''.
  const nearMoney = (text, el) => {
    for (let i = 0; el && i < 4; i++, el = el.parentElement) {
      const t = el.textContent.replace(/\(≈[^)]*\)/g, '');
      if (t.length > 300) return '';
      if (looksLikeMoney(text, t)) return t.replace(/\s+/g, ' ').trim();
    }
    return '';
  };

  // Auto mode skips text blocks in these languages (en/ru are told apart per block), so a feed mixing languages
  // (Reddit: Russian UI, posts in English, Hungarian, Japanese...) translates only the foreign posts.
  let keepPlain = [], pageLanguage = '';
  const blockLang = el => {
    let t = el.textContent;
    for (let i = 0; i < 5 && el.parentElement && (t.match(/\p{L}/gu) || []).length < 40; i++) {
      const up = el.parentElement.textContent;
      if (up.length > 1000) break;
      el = el.parentElement, t = up;
    }
    // Too short to tell (a folder name in a GitHub file list): it is most likely in the page's language.
    return (t.match(/\p{L}/gu) || []).length < 20 ? pageLanguage : textLang(t);
  };

  function collect(kind) {
    const nodes = [];
    const done = kind === 'translate'
      ? n => applied.get(n) === n.nodeValue
      : n => hinted.has(n) && (hinted.get(n) === n.nodeValue || applied.get(n) === n.nodeValue);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!n.nodeValue.trim() || done(n) || !p || p.closest(SKIP) || p.closest('[data-ai-tr-hint]') || p.isContentEditable || p.id === '__ai_tr_status') return NodeFilter.FILTER_REJECT;
        // Screen-reader-only text (1x1 px clip) often duplicates a visible price ("Ár 19990Ft"); a hint there is invisible.
        const r = p.getBoundingClientRect();
        if (r.width > 0 && r.width <= 1 && r.height <= 1) return NodeFilter.FILTER_REJECT;
        if (kind === 'translate' && keepPlain.length && keepPlain.includes(blockLang(p))) return NodeFilter.FILTER_REJECT;
        if (kind === 'currency' && !(/\d/.test(n.nodeValue) && nearMoney(n.nodeValue, p))) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  }

  // Per-site translation cache: header, menus and buttons repeat across pages of a site.
  // Keyed by language + deployment + host, so switching models compares fresh output. "tr4": bump when the entry format or prompt changes.
  const CACHE_MAX = 5000; // ponytail: per-host cap, hosts themselves are never pruned
  let cache, cacheKey, cacheReady;
  async function loadCache() {
    const s = await api.storage.local.get(['lang', 'deployment']);
    cacheKey = `tr4|${s.lang || 'Russian'}|${s.deployment}|${location.hostname}`;
    cache = new Map((await api.storage.local.get(cacheKey))[cacheKey] || []);
  }

  // Merged with the stored copy: several tabs of one site share it.
  async function saveCache() {
    const stored = (await api.storage.local.get(cacheKey))[cacheKey] || [];
    await api.storage.local.set({ [cacheKey]: [...new Map([...stored, ...cache])].slice(-CACHE_MAX) });
  }

  // Translation and money detection are separate requests: asked to do both at once, the model attached
  // amounts to the wrong items. The money request only gets nodes that look like prices, so it is small and quick.
  // cachedOnly: apply what the cache has and send nothing.
  async function pass(kind, errors, cachedOnly) {
    const nodes = collect(kind); // only new or re-rendered nodes on repeated runs
    if (!nodes.length) return;
    const raw = nodes.map(n => n.nodeValue);
    const translate = kind === 'translate';
    // The symbol of a split price ("104 990" + "Ft") goes along, so the model need not guess the currency.
    // Read before the first await: the translation running in parallel changes the text around.
    const context = translate ? [] : nodes.map(n => nearMoney(n.nodeValue, n.parentElement));
    await (cacheReady ||= loadCache());
    const fresh = new Set(nodes);

    const apply = (id, text) => {
      const node = nodes[id], orig = raw[id];
      if (!active) return;
      // Frameworks sometimes re-render a text into a sibling node, leaving our translated copy behind
      // ("ТоварыТовары"): drop the stale copy from an earlier run.
      // ponytail: same-parent + same-original heuristic; a repeated separator added later could be blanked.
      for (const sib of node.parentNode?.childNodes || []) {
        if (sib !== node && !fresh.has(sib) && applied.get(sib) === sib.nodeValue && originals.get(sib)?.trim() === orig.trim()) {
          sib.nodeValue = '';
          setHint(sib, '');
          originals.delete(sib);
          applied.delete(sib);
        }
      }
      originals.set(node, orig);
      node.nodeValue = orig.match(/^\s*/)[0] + text + orig.match(/\s*$/)[0];
      applied.set(node, node.nodeValue);
    };

    let hint;
    if (!translate) {
      const s = await api.storage.local.get('currencies');
      const targets = s.currencies === 'EUR' ? ['EUR'] : s.currencies === 'USD' ? ['USD'] : ['EUR', 'USD'];
      const rates = await ask({ cmd: 'rates' });
      hint = (id, amounts) => active && setHint(nodes[id], hintText(amounts, rates, targets));
    }

    // Amounts are cached, not hints: the rates change daily.
    const moneyKey = it => `$|${it.text}|${it.context}`;
    const items = [];
    raw.forEach((v, id) => {
      const it = translate ? { id, text: v.trim() } : { id, text: v.trim(), context: context[id] };
      const hit = cache.get(translate ? it.text : moneyKey(it));
      if (!hit) items.push(it);
      else if (translate) apply(id, hit.t);
      else hint(id, hit.a), hinted.set(nodes[id], v);
    });
    if (cachedOnly) return;

    const chunks = [];
    let cur = [], size = 0;
    for (const it of items) {
      if (cur.length && size + it.text.length > CHUNK_CHARS) chunks.push(cur), (cur = []), (size = 0);
      cur.push(it);
      size += it.text.length;
    }
    if (cur.length) chunks.push(cur);
    if (!chunks.length) return;

    let next = 0, done = 0;
    if (translate) status(`AI Translator: 0/${chunks.length}`);
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (next < chunks.length) {
        const chunk = chunks[next++];
        try {
          await streamChunk({ mode: kind, title: document.title, host: location.hostname, items: chunk }, r => {
            const it = chunk.find(c => c.id === r.id);
            if (!it) return; // ignore ids not in this chunk
            if (!translate) return cache.set(moneyKey(it), { a: r.amounts }), hint(r.id, r.amounts);
            const text = typeof r.text === 'string' ? r.text : it.text;
            cache.delete(it.text);
            cache.set(it.text, { t: text });
            apply(r.id, text);
          });
          if (!translate) for (const c of chunk) {
            hinted.set(nodes[c.id], raw[c.id]);
            if (!cache.has(moneyKey(c))) cache.set(moneyKey(c), { a: [] }); // not money
          }
          saveCache().catch(() => {}); // after every chunk: a reload halfway keeps what is done
        } catch (e) {
          // Azure's content filter blocked something in this chunk: retry the halves, give up on single items.
          if (e.message === 'FILTERED') {
            if (chunk.length > 1) chunks.push(chunk.slice(0, chunk.length >> 1), chunk.slice(chunk.length >> 1));
            else (translate ? applied : hinted).set(nodes[chunk[0].id], raw[chunk[0].id]); // left as is, not re-sent on re-scans
            continue;
          }
          errors.push(e.message);
        }
        if (translate) status(`AI Translator: ${++done}/${chunks.length}`);
      }
    }));
  }

  async function run(mode) {
    for (const [n, el] of hints) if (!n.isConnected) el.remove(), hints.delete(n); // the page dropped the text node
    const errors = [];
    // Currency first: it must read the original text. Translation does not wait for the exchange rates.
    await Promise.all([pass('currency', errors).catch(e => errors.push(e.message)), mode === 'translate' && pass('translate', errors)]);
    status(errors.length ? `AI Translator error: ${errors[0]}` : '');
    if (errors.length) setTimeout(() => status(''), 8000);
  }

  function restore() {
    active = null;
    observer.disconnect();
    clearTimeout(timer);
    for (const [node, value] of originals) if (applied.get(node) === node.nodeValue) node.nodeValue = value;
    for (const el of hints.values()) el.remove();
    hints.clear();
    hinted = new WeakMap();
    originals.clear();
    applied.clear();
  }

  const start = mode => {
    if (!active) observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    active = mode;
    busy = true;
    run(mode).catch(e => status(`AI Translator error: ${e.message}`)).finally(() => (busy = false));
  };

  api.runtime.onMessage.addListener(msg => {
    if (msg.cmd !== 'toggle') return;
    if (active) return restore(); // second press returns the original text
    keepPlain = []; // the button translates everything
    if (!busy) start(msg.mode);
  });

  // On load: translate, or only add currency hints, depending on the page language and the list.
  // Frames too (size charts, widgets from other sites), but not tiny or hidden ones: ads and trackers.
  if (window.top === window || (innerWidth > 300 && innerHeight > 150)) {
    ask({ cmd: 'settings' }).then(s => {
      const lang = pageLang(document.documentElement.lang, document.body.innerText);
      const list = (s.keepLangs ?? 'ru').toLowerCase().split(/[\s,]+/).filter(Boolean);
      let translate = list.includes(lang);
      if (s.langMode !== 'only') {
        keepPlain = list.filter(l => l === 'en' || l === 'ru');
        pageLanguage = lang;
        // A page in a kept en/ru still runs translation, which skips en/ru blocks: other languages in it get translated.
        translate = !translate || keepPlain.includes(lang);
      }
      if (s.auto && !active) start(translate ? 'translate' : 'currency');
    });
  }
}

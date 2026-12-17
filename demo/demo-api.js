// Demo backend for GitHub Pages (built by build_demo.py): answers the frontend's /api/... calls in the
// browser, so the unchanged frontend runs without a server. It mirrors the rules and responses of api/*.py
// (roles, the 409 conflicts, optimistic concurrency, rich text, meanings and cross-references, homographs
// and duplicate entry, the dictionary entry and Word exports, the word list, the word queue, users and
// progress) on a small sample (demo/data.json). Changes are saved in this browser's localStorage and are
// pushed to the app's other open tabs, as the real server's /api/events does.
(() => {
'use strict';

const SCRIPT_URL = document.currentScript.src;
const STATE_KEY = 'prakdemo.state';     // the changed and added rows, see save()
const REV_KEY = 'prakdemo.rev';         // bumped on every save, so other tabs know to reload
const SESSION_KEY = 'prakdemo.session'; // the logged-in user's id (the real app's session cookie)
const realFetch = window.fetch.bind(window);
const RealEventSource = window.EventSource;

// ---------------------------------------------------------------- storage (never required)
const store = {
  get(k){ try { return localStorage.getItem(k); } catch(e){ return null; } },
  set(k, v){ try { localStorage.setItem(k, v); return true; } catch(e){ return false; } },
  remove(k){ try { localStorage.removeItem(k); } catch(e){} },
};
let memorySession = null;   // when localStorage is unavailable
const getSession = () => { const v = store.get(SESSION_KEY); return v ? Number(v) : memorySession; };
function setSession(id){
  memorySession = id;
  if (id == null) store.remove(SESSION_KEY); else store.set(SESSION_KEY, String(id));
}

// ---------------------------------------------------------------- IAST (api/iast.py)
const V_INDEP = {'अ':'a','आ':'ā','इ':'i','ई':'ī','उ':'u','ऊ':'ū','ऋ':'ṛ','ॠ':'ṝ','ऌ':'ḷ','ॡ':'ḹ','ए':'e','ऐ':'ai','ओ':'o','औ':'au'};
const V_SIGN = {'ा':'ā','ि':'i','ी':'ī','ु':'u','ू':'ū','ृ':'ṛ','ॄ':'ṝ','ॢ':'ḷ','ॣ':'ḹ','े':'e','ै':'ai','ो':'o','ौ':'au'};
const CONS = {'क':'k','ख':'kh','ग':'g','घ':'gh','ङ':'ṅ','च':'c','छ':'ch','ज':'j','झ':'jh','ञ':'ñ',
  'ट':'ṭ','ठ':'ṭh','ड':'ḍ','ढ':'ḍh','ण':'ṇ','त':'t','थ':'th','द':'d','ध':'dh','न':'n',
  'प':'p','फ':'ph','ब':'b','भ':'bh','म':'m','य':'y','र':'r','ल':'l','ळ':'ḻ','व':'v','श':'ś','ष':'ṣ','स':'s','ह':'h'};
const OTHER_SIGNS = {'ं':'ṃ','ः':'ḥ','ँ':'m̐','ऽ':"'",'ॐ':'oṃ','।':'.','॥':'..',
  '०':'0','१':'1','२':'2','३':'3','४':'4','५':'5','६':'6','७':'7','८':'8','९':'9'};
const VIRAMA = '्', NUKTA = '़';
const NUKTA_CONS = {'क':'q','ख':'k͟h','ग':'ġ','ज':'z','ड':'r̤','ढ':'r̤h','फ':'f','य':'ẏ'};   // क़ ख़ ग़ ज़ ड़ ढ़ फ़ य़

function toIast(word){
  const s = [...word.normalize('NFC')];
  let out = '';
  for (let i = 0; i < s.length; i++){
    const c = s[i];
    if (CONS[c] !== undefined){
      let j = i + 1;
      if (s[j] === NUKTA && NUKTA_CONS[c]){ out += NUKTA_CONS[c]; j++; } else out += CONS[c];
      if (s[j] === VIRAMA){ i = j; continue; }
      if (V_SIGN[s[j]] !== undefined){ out += V_SIGN[s[j]]; i = j; continue; }
      out += 'a';
      i = j - 1;
    } else if (V_INDEP[c] !== undefined) out += V_INDEP[c];
    else if (OTHER_SIGNS[c] !== undefined) out += OTHER_SIGNS[c];
    else if (V_SIGN[c] !== undefined) out += V_SIGN[c];
    else if (c === NUKTA || c === VIRAMA) continue;
    else out += c;
  }
  return out.normalize('NFC');
}

// IAST -> Devanagari, longest match first ("candra" -> चन्द्र).
const I_CONS = Object.fromEntries([...Object.entries(CONS), ...Object.entries(NUKTA_CONS).map(([d, l]) => [d + NUKTA, l])]
  .map(([d, l]) => [l, d]));
const I_VOW = Object.fromEntries(Object.entries(V_INDEP).map(([d, l]) => [l, d]));
const I_SIGN = Object.fromEntries(Object.entries(V_SIGN).map(([d, l]) => [l, d]));
const I_OTHER = {'ṃ':'ं','ṁ':'ं','ḥ':'ः','~':'ँ',"'":'ऽ','0':'०','1':'१','2':'२','3':'३','4':'४','5':'५','6':'६','7':'७','8':'८','9':'९'};
function fromIast(text){
  const s = text.toLowerCase().normalize('NFC').replaceAll('m̐', '~');
  if (s === 'om' || s === 'oṃ') return 'ॐ';
  const take = (i, table) => {
    for (const n of [3, 2, 1]){ const t = s.slice(i, i + n); if (t.length === n && table[t] !== undefined) return t; }
    return null;
  };
  let out = '', afterCons = false;
  for (let i = 0; i < s.length;){
    const c = take(i, I_CONS), v = take(i, I_VOW);
    if (c){
      if (afterCons) out += VIRAMA;
      out += I_CONS[c]; afterCons = true; i += c.length;
    } else if (v){
      out += afterCons ? (v === 'a' ? '' : I_SIGN[v]) : I_VOW[v];
      afterCons = false; i += v.length;
    } else {
      if (afterCons) out += VIRAMA;
      afterCons = false;
      out += I_OTHER[s[i]] ?? s[i];
      i++;
    }
  }
  if (afterCons) out += VIRAMA;
  return out.normalize('NFC');
}
const fold = t => t.normalize('NFD').toLowerCase().replace(/[^a-z0-9]/g, '');
const hasLatin = t => /[a-z]/i.test(t.normalize('NFD'));
const cpLen = s => [...s].length;

// ---------------------------------------------------------------- data
let seed = null;        // demo/data.json as loaded
let db = null;          // the live tables, see build()
let state = null;       // {version, rows: {users, words, occurrences}}: changed or added rows by id
let loadedRev = null;

function fromTable(t){
  return t.rows.map(r => Object.fromEntries(t.cols.map((c, i) => [c, r[i]])));
}

// Seed timestamps move with the clock, so "completed today" stays today whenever the demo is opened.
function shiftTimes(rows, ms){
  for (const r of rows){
    for (const k in r){
      if (k.endsWith('_at') && typeof r[k] === 'string') r[k] = new Date(Date.parse(r[k]) + ms).toISOString();
    }
  }
}

function build(){
  const raw = store.get(STATE_KEY);
  state = null;
  try { state = raw && JSON.parse(raw); } catch(e){}
  if (!state || state.version !== seed.built_at) state = {version: seed.built_at, rows: {}};
  for (const t of ['users', 'words', 'occurrences', 'assignments']) state.rows[t] = state.rows[t] || {};
  loadedRev = store.get(REV_KEY);

  const shift = Date.now() - Date.parse(seed.built_at);
  const users = seed.users.map(u => ({...u}));
  const words = fromTable(seed.words);
  const occs = fromTable(seed.occurrences);
  const assignments = fromTable(seed.assignments);
  shiftTimes(users, shift); shiftTimes(words, shift); shiftTimes(occs, shift); shiftTimes(assignments, shift);

  const merge = (rows, changed) => {
    const m = new Map(rows.map(r => [r.id, r]));
    for (const r of Object.values(changed)) m.set(r.id, r);
    return m;
  };
  db = {
    users: merge(users, state.rows.users),
    words: merge(words, state.rows.words),
    occs: merge(occs, state.rows.occurrences),
    assignments: merge(assignments, state.rows.assignments),
    books: new Map(fromTable(seed.books).map(b => [b.id, b])),
    lines: new Map(fromTable(seed.lines).map(l => [l.id, l])),
    reviews: new Map(Object.entries(seed.reviews)),
  };
  db.bookList = [...db.books.values()];
  db.pageLines = new Map();
  for (const l of db.lines.values()){
    const k = l.pdf_name + '#' + l.page_number;
    if (!db.pageLines.has(k)) db.pageLines.set(k, []);
    db.pageLines.get(k).push(l);
  }
  for (const lst of db.pageLines.values()) lst.sort((a, b) => a.line_number - b.line_number);
  reindex();
}

// Indexes that change when words or occurrences are added.
function reindex(){
  db.sorted = [...db.words.values()].sort(wordOrder);
  db.pos = new Map(db.sorted.map((w, i) => [w.id, i]));
  db.bySpelling = new Map();   // spelling -> its words (homographs) in creation (id) order
  for (const w of db.sorted){
    if (!db.bySpelling.has(w.word)) db.bySpelling.set(w.word, []);
    db.bySpelling.get(w.word).push(w);
  }
  db.byWord = new Map();
  for (const o of db.occs.values()){
    if (!db.byWord.has(o.word_id)) db.byWord.set(o.word_id, []);
    db.byWord.get(o.word_id).push(o);
  }
  db.nextOcc = Math.max(...db.occs.keys()) + 1;
  db.nextWord = Math.max(...db.words.keys()) + 1;
  db.nextUser = Math.max(...db.users.keys()) + 1;
  db.nextAssignment = Math.max(0, ...db.assignments.keys()) + 1;
}

const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;   // code-point order, as the server's ORDER BY word (nearly)
const wordOrder = (a, b) => cmp(a.word, b.word) || a.id - b.id;   // ORDER BY word, id

// The homograph number (wordlist.py HOMOGRAPH_SQL): the word's place in creation order among the
// visible words of its spelling, only when two or more are visible; null for a hidden word.
function homographOf(w){
  if (w.is_hidden) return null;
  const vis = (db.bySpelling.get(w.word) || []).filter(x => !x.is_hidden);
  return vis.length > 1 ? vis.filter(x => x.id <= w.id).length : null;
}
const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const headwordText = (word, h) => word + (h ? String(h).replace(/\d/g, d => SUPERSCRIPT[d]) : '');

// Saves the given rows (changed or new) and tells the other tabs.
function save(table, ...rows){
  for (const r of rows) state.rows[table][r.id] = r;
  const rev = String(Date.now()) + Math.random().toString(36).slice(2, 6);
  if (store.set(STATE_KEY, JSON.stringify(state))){
    store.set(REV_KEY, rev);
    loadedRev = rev;
  } else if (!save.warned){
    save.warned = true;
    console.warn('Demo: this browser does not let the page save, so changes last until the page is closed.');
  }
}

function syncFromOtherTabs(){
  if (store.get(REV_KEY) !== loadedRev) build();
}

let ready = null;
function whenReady(){
  if (!ready){
    ready = realFetch(new URL('data.json', SCRIPT_URL)).then(r => {
      if (!r.ok) throw new Error('demo data missing (' + r.status + ')');
      return r.json();
    }).then(d => { seed = d; build(); });
  }
  return ready;
}

// ---------------------------------------------------------------- helpers
class HttpError extends Error {
  constructor(status, detail){ super(detail); this.status = status; }
}
const ROLE_RANK = {viewer: 1, editor: 2, chief_editor: 3, admin: 4};   // as api/auth.py
const nowIso = () => new Date().toISOString();
const userName = id => (id != null && db.users.get(id)?.display_name) || null;
const normalize = t => (t || '').split(/\s+/).filter(Boolean).join(' ') || null;

// ---------------------------------------------------------------- rich text (api/richtext.py)
// Bold/italic only, as HTML with <b>/<i> and escaped text; the same cleaning as app.js richClean.
const escText = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const collapse = s => s.replace(/ /g, ' ').split(/\s+/).filter(Boolean).join(' ');
function collapseRich(s){
  s = collapse(s);
  for (;;){
    const t = collapse(s.replace(/<b><\/b>|<i><\/i>/g, '').replace(/<(b|i)> /g, ' <$1>').replace(/ <\/(b|i)>/g, '</$1> '));
    if (t === s) return s;
    s = t;
  }
}
function sanitize(html){
  const tpl = document.createElement('template');
  tpl.innerHTML = html || '';
  const out = [], open = [];
  const TAGS = {B: 'b', STRONG: 'b', I: 'i', EM: 'i'}, BREAKS = new Set(['BR', 'DIV', 'P', 'LI', 'TR', 'TD']);
  (function walk(node){
    for (const n of node.childNodes){
      if (n.nodeType === Node.TEXT_NODE){ out.push(escText(n.nodeValue)); continue; }
      if (n.nodeType !== Node.ELEMENT_NODE || n.tagName === 'SCRIPT' || n.tagName === 'STYLE') continue;
      const t = TAGS[n.tagName];
      if (t && !open.includes(t)){
        open.push(t); out.push(`<${t}>`); walk(n); out.push(`</${t}>`); open.pop();
      } else {
        if (BREAKS.has(n.tagName)) out.push(' ');
        walk(n);
        if (BREAKS.has(n.tagName)) out.push(' ');
      }
    }
  })(tpl.content);
  const s = collapseRich(out.join(''));
  return plain(s) ? s : null;
}
// The text without markup.
function plain(rich){
  if (!rich) return '';
  const tpl = document.createElement('template');
  tpl.innerHTML = rich;
  return collapse(tpl.content.textContent);
}
const escapePlain = t => t ? collapseRich(escText(t)) : t;   // plain text (an OCR line) in the rich-text form

function currentUser(){
  const u = db.users.get(getSession());
  if (!u || !u.is_active){ setSession(null); throw new HttpError(401, 'Not logged in'); }
  return u;
}
function requireRole(role){
  const u = currentUser();
  if (ROLE_RANK[u.role] < ROLE_RANK[role]) throw new HttpError(403, `Requires role '${role}' or higher`);
  return u;
}
const publicUser = u => ({id: u.id, username: u.username, display_name: u.display_name, role: u.role});

function getWord(id){
  const w = db.words.get(Number(id));
  if (!w) throw new HttpError(404, 'Word not found');
  return w;
}

function wordRow(w){
  return {id: w.id, word: w.word, iast: w.iast, derivedfrom_iast: w.derivedfrom_iast,
    alternative_forms: w.alternative_forms ?? null, grammar: w.grammar ?? null, is_hidden: w.is_hidden,
    hidden_changed_at: w.hidden_changed_at, hidden_changed_by_name: userName(w.hidden_changed_by),
    is_complete: w.is_complete, completed_at: w.completed_at, completed_by_name: userName(w.completed_by),
    iast_edited_at: w.iast_edited_at ?? null, iast_edited_by_name: userName(w.iast_edited_by),
    homograph: homographOf(w)};
}

function wordDetail(w){
  const i = db.pos.get(w.id);
  let hidden = 0;
  for (const x of db.words.values()) if (x.is_hidden) hidden++;
  return {...wordRow(w), hidden_total: hidden, prev_id: db.sorted[i - 1]?.id ?? null,
    next_id: db.sorted[i + 1]?.id ?? null, total: db.words.size, meanings: meaningsOf(w)};
}

// A word's numbered meanings (api/words.py _meanings). Kept on the word row as
// [{id, meaning, crossrefs: [{id, crossref}]}], so they are saved with it; meaning ids are unique
// across words (occurrences point to them), and so are cross-reference ids.
function meaningsOf(w){
  return (w.meanings || []).map((m, i) => ({id: m.id, meaning: m.meaning, number: i + 1,
    occ_count: occsOf(w.id).filter(o => o.meaning_id === m.id).length,
    crossrefs: (m.crossrefs || []).map(x => ({id: x.id, crossref: x.crossref}))}));
}
function nextCrossrefId(){
  let max = 0;
  for (const w of db.words.values()) for (const m of w.meanings || []) for (const x of m.crossrefs || []) max = Math.max(max, x.id);
  return max + 1;
}
function nextMeaningId(){
  let max = 0;
  for (const w of db.words.values()) for (const m of w.meanings || []) max = Math.max(max, m.id);
  return max + 1;
}
function meaningWord(id){
  id = Number(id);
  for (const w of db.words.values()) if ((w.meanings || []).some(m => m.id === id)) return w;
  throw new HttpError(404, 'This meaning no longer exists');
}

const occsOf = wordId => db.byWord.get(wordId) || [];
const occCount = wordId => occsOf(wordId).length;   // words.occ_count

// Every entry of the PDF whose page ranges cover the page, as OCC_SELECT's lateral join.
function entriesOf(o){
  const b = db.books.get(o.book_id);
  const xs = db.bookList.filter(x => x.pdf_name === b.pdf_name
    && (x.id === b.id || x.ranges.some(([lo, hi]) => lo <= o.page_number && o.page_number < hi)))
    .sort((p, q) => p.id - q.id);
  const distinct = k => [...new Set(xs.map(x => x[k]).filter(v => v != null))].sort(cmp).join('; ') || null;
  return {abbreviation: xs.map(x => x.abbreviation).join('; '), dialect: distinct('dialect'),
    citation_style: distinct('citation_style')};
}

// Filled in by an editor (api/words.py OCC_FILLED).
const isFilled = o => o.context != null || o.meaning_id != null || o.specification != null;

// OCC_ORDER; with filledFirst, OCC_LIST_ORDER (the word card's list: filled-in visible ones first).
function occOrderKey(o, filledFirst){
  const b = db.books.get(o.book_id), l = db.lines.get(o.line_id);
  return [o.is_hidden ? 1 : 0, filledFirst && !isFilled(o) ? 1 : 0, b.sort_order ?? Infinity, b.is_fallback ? 1 : 0, b.pdf_name, o.page_number,
    l.line_number, o.word_number_in_line];
}
function sortOccs(list, filledFirst = false){
  const keyed = list.map(o => [occOrderKey(o, filledFirst), o]);
  keyed.sort((a, b) => {
    for (let i = 0; i < a[0].length; i++){ const c = cmp(a[0][i], b[0][i]); if (c) return c; }
    return 0;
  });
  return keyed.map(k => k[1]);
}

const pdfUrl = name => new URL('pdfs/' + encodeURIComponent(name), SCRIPT_URL).href;
const box = (r, angle) => r.x_min == null ? null
  : {x_min: r.x_min, y_min: r.y_min, x_max: r.x_max, y_max: r.y_max, angle: angle || 0};

function entryJson(o){
  return {context: o.context, meaning_id: o.meaning_id ?? null, specification: o.specification,
    edited_at: o.edited_at, edited_by_name: userName(o.edited_by), is_locked: o.is_locked,
    locked_at: o.locked_at, locked_by_name: userName(o.locked_by)};
}

function occJson(o){
  const l = db.lines.get(o.line_id), b = db.books.get(o.book_id);
  const src = o.copied_from != null ? db.occs.get(o.copied_from) : null;
  return {id: o.id, ...entriesOf(o), pdf_name: b.pdf_name, pdf_url: pdfUrl(b.pdf_name),
    pdf_available: seed.pdfs.includes(b.pdf_name), page_number: o.page_number, line_number: l.line_number,
    word_number_in_line: o.word_number_in_line, line_text: l.text, bbox: box(o, o.angle),
    line_bbox: box(l, l.angle), confidence: o.confidence, is_hidden: o.is_hidden,
    hidden_changed_at: o.hidden_changed_at, hidden_changed_by_name: userName(o.hidden_changed_by),
    copied_from_word: src ? db.words.get(src.word_id)?.word ?? null : null, copied_at: o.copied_at,
    copied_by_name: userName(o.copied_by), word_id: o.word_id, ...entryJson(o)};
}

// ---------------------------------------------------------------- live updates (/api/events)
const listeners = new Set();
let channel = null;
try {
  channel = new BroadcastChannel('prakdemo-events');
  channel.onmessage = e => { syncFromOtherTabs(); deliver(e.data); };
} catch(e){}

function deliver(ev){
  const data = JSON.stringify(ev);
  for (const es of listeners) es._emit('message', {data});
}
function publish(ev){
  setTimeout(() => deliver(ev), 0);
  if (channel) channel.postMessage(ev);
}

class DemoEventSource extends EventTarget {
  constructor(url){
    super();
    this.url = url;
    this.readyState = 0;
    this.onopen = this.onmessage = this.onerror = null;
    whenReady().then(() => {
      if (this.readyState === 2) return;
      try { currentUser(); } catch(e){ this.readyState = 2; this._emit('error', {}); return; }
      this.readyState = 1;
      listeners.add(this);
      this._emit('open', {});
    });
  }
  _emit(type, init){
    const ev = type === 'message' ? new MessageEvent('message', init) : new Event(type);
    this.dispatchEvent(ev);
    const h = this['on' + type];
    if (typeof h === 'function') h.call(this, ev);
  }
  close(){ this.readyState = 2; listeners.delete(this); }
}
DemoEventSource.CONNECTING = 0; DemoEventSource.OPEN = 1; DemoEventSource.CLOSED = 2;

function EventSourceShim(url, opts){
  if (String(url).includes('/api/')) return new DemoEventSource(url);
  return new RealEventSource(url, opts);
}
EventSourceShim.CONNECTING = 0; EventSourceShim.OPEN = 1; EventSourceShim.CLOSED = 2;
window.EventSource = EventSourceShim;

// ---------------------------------------------------------------- routes: auth
const routes = [];
const route = (method, pattern, fn) => routes.push({method, re: new RegExp('^' + pattern + '$'), fn});

route('POST', '/api/login', ({body}) => {
  const name = String(body.username || '').trim().toLowerCase();
  const u = [...db.users.values()].find(x => x.username.toLowerCase() === name);
  if (!u || !u.is_active || u.password !== body.password) throw new HttpError(401, 'Invalid username or password');
  u.last_login_at = nowIso();
  save('users', u);
  setSession(u.id);
  return publicUser(u);
});
route('POST', '/api/logout', () => { setSession(null); return {ok: true}; });
route('GET', '/api/me', () => publicUser(currentUser()));
route('GET', '/api/health', () => ({status: 'ok'}));

// ---------------------------------------------------------------- routes: words
const COUNT_CAP = 10000, IAST_MIN_CHARS = 3, TRIGRAM_MIN_CHARS = 3;

route('GET', '/api/words', ({q: params}) => {
  currentUser();
  let q = (params.get('q') || '').trim();
  let mode = params.get('mode') || 'substring';
  const limit = Math.min(500, Math.max(1, Number(params.get('limit') || 200)));
  const offset = Math.max(0, Number(params.get('offset') || 0));
  let col = 'word';
  if (q && hasLatin(q)){
    col = 'iast_ascii'; q = fold(q);
    if (cpLen(q) < IAST_MIN_CHARS) return {total: 0, total_capped: false, items: [], too_short: IAST_MIN_CHARS};
  }
  const prefixOnly = !!q && col === 'word' && mode === 'substring' && cpLen(q) < TRIGRAM_MIN_CHARS;
  if (prefixOnly) mode = 'prefix';
  const test = !q ? () => true
    : mode === 'exact' ? w => w[col] === q
    : mode === 'prefix' ? w => (w[col] || '').startsWith(q)
    : w => (w[col] || '').includes(q);
  const all = db.sorted.filter(test);
  const capped = !!q && all.length > COUNT_CAP;
  return {total: capped ? COUNT_CAP : all.length, total_capped: capped, prefix_only: prefixOnly,
    items: all.slice(offset, offset + limit).map(w => ({id: w.id, word: w.word, homograph: homographOf(w),
      iast: w.iast, is_hidden: w.is_hidden, is_complete: w.is_complete}))};
});

route('GET', '/api/words/first', () => {
  currentUser();
  if (!db.sorted.length) throw new HttpError(404, 'No words');
  return wordDetail(db.sorted[0]);
});

route('GET', '/api/words/lookup', ({q}) => {
  currentUser();
  // With homographs, the first visible one (links to the others carry their id as well).
  const w = [...(db.bySpelling.get(q.get('word') || '') || [])].sort((a, b) => a.is_hidden - b.is_hidden || a.id - b.id)[0];
  if (!w) throw new HttpError(404, 'Word not found');
  return wordDetail(w);
});

route('GET', '/api/words/(\\d+)', ({m}) => { currentUser(); return wordDetail(getWord(m[1])); });

route('GET', '/api/words/(\\d+)/occurrences', ({m, q}) => {
  currentUser();
  const w = getWord(m[1]);
  const pageSize = Math.min(200, Math.max(1, Number(q.get('page_size') || 50)));
  const list = occsOf(w.id);
  const counts = {total: list.length, hidden: 0, locked: 0, unlocked: 0};
  for (const o of list){
    if (o.is_locked) counts.locked++;
    if (o.is_hidden){ counts.hidden++; continue; }
    if (!o.is_locked) counts.unlocked++;
  }
  // Locked occurrences are listed separately, above (the route below).
  const open = list.filter(o => !o.is_locked);
  const pages = Math.max(1, Math.ceil(open.length / pageSize));
  const page = Math.min(Math.max(1, Number(q.get('page') || 1)), pages);
  const items = sortOccs(open, true).slice((page - 1) * pageSize, page * pageSize).map(occJson);
  return {...counts, visible: counts.total - counts.hidden, listed: open.length, page, pages, page_size: pageSize, items};
});

route('GET', '/api/words/(\\d+)/occurrences/locked', ({m}) => {
  currentUser();
  const w = getWord(m[1]);
  const locked = sortOccs(occsOf(w.id).filter(o => o.is_locked));
  return {total: locked.length, items: locked.slice(0, 1000).map(occJson)};
});

function setHidden(kind, row, hidden, user){
  if (kind === 'word'){
    if (hidden && row.is_complete) throw new HttpError(409, 'A completed word cannot be hidden; reopen it first');
  } else {
    const w = db.words.get(row.word_id);
    if (w.is_hidden || w.is_complete) throw new HttpError(409, 'Occurrences of a hidden or completed word cannot be changed');
  }
  // Hiding an occurrence deletes what editors filled in (as api/words.py _set_hidden).
  const cleared = kind === 'occurrence' && hidden ? (row.meaning_id ?? null) : null;
  if (kind === 'occurrence' && hidden){
    Object.assign(row, {context: null, meaning_id: null, specification: null, edited_by: null, edited_at: null,
      is_locked: false, locked_by: null, locked_at: null});
  }
  Object.assign(row, {is_hidden: hidden, hidden_changed_by: user.id, hidden_changed_at: nowIso()});
  save(kind === 'word' ? 'words' : 'occurrences', row);
  // The word queue: nobody works on a hidden word, so its open assignment is released.
  const released = kind === 'word' && hidden && closeAssignment(row.id, 'released', user);
  if (released) publish({kind: 'word_assignment', word_id: row.id, by_id: user.id});
  const result = {id: row.id, word_id: kind === 'word' ? row.id : row.word_id, is_hidden: hidden,
    hidden_changed_at: row.hidden_changed_at, hidden_changed_by_name: user.display_name};
  if (kind === 'word') result.word = row.word;   // hiding renumbers its homographs on other pages
  if (kind === 'occurrence') result.cleared_meaning_id = cleared;
  publish({kind, ...result, by_id: user.id});
  return result;
}

route('PUT', '/api/words/(\\d+)/hidden', ({m, body}) => {
  const user = requireRole('editor');
  return setHidden('word', getWord(m[1]), !!body.hidden, user);
});

route('PUT', '/api/occurrences/(\\d+)/hidden', ({m, body}) => {
  const user = requireRole('editor');
  const o = db.occs.get(Number(m[1]));
  if (!o) throw new HttpError(404, 'Not found');
  return setHidden('occurrence', o, !!body.hidden, user);
});

function editConflict(o){
  const w = db.words.get(o.word_id);
  if (w.is_complete) throw new HttpError(409, 'This word is marked complete; reopen it to change its occurrences');
  if (w.is_hidden) throw new HttpError(409, 'This word is hidden; unhide it to change its occurrences');
  if (o.is_hidden) throw new HttpError(409, 'This occurrence is hidden; unhide it to change it');
  if (o.is_locked) throw new HttpError(409, 'This occurrence is locked; unlock it to edit it');
  throw new HttpError(409, 'Someone else edited this occurrence in the meantime; review their version and try again');
}
const editable = o => { const w = db.words.get(o.word_id); return !o.is_hidden && !w.is_hidden && !w.is_complete; };
const entryState = o => ({id: o.id, word_id: o.word_id, ...entryJson(o)});
const ENTRY_FIELDS = ['context', 'specification'];
const MAX_LEN = {context: 20000, specification: 500};

function getOcc(id){
  const o = db.occs.get(Number(id));
  if (!o) throw new HttpError(404, 'Not found');
  return o;
}

route('PUT', '/api/occurrences/(\\d+)/entry', ({m, body}) => {
  const user = requireRole('editor');
  const o = getOcc(m[1]);
  for (const k of ENTRY_FIELDS){
    if (typeof body[k] !== 'string') throw new HttpError(422, `${k}: a text value is required`);
    if (body[k].length > MAX_LEN[k]) throw new HttpError(422, `${k}: at most ${MAX_LEN[k]} characters`);
  }
  const expected = body.expected_edited_at ?? null;
  const sameStamp = (o.edited_at ?? null) === expected
    || (o.edited_at && expected && Date.parse(o.edited_at) === Date.parse(expected));
  if (o.is_locked || !sameStamp || !editable(o)) editConflict(o);
  // Context and specification are rich text (bold/italic).
  const next = Object.fromEntries(ENTRY_FIELDS.map(k => [k, sanitize(body[k])]));
  if (o.context == null && next.context === escapePlain(normalize(db.lines.get(o.line_id).text))) next.context = null;
  next.meaning_id = body.meaning_id ?? null;
  if (next.meaning_id != null && !(db.words.get(o.word_id).meanings || []).some(x => x.id === next.meaning_id)){
    throw new HttpError(409, "That meaning is not one of this word's meanings (it may have been deleted)");
  }
  if (next.meaning_id === (o.meaning_id ?? null) && ENTRY_FIELDS.every(k => next[k] === sanitize(o[k]))){
    return {...entryState(o), changed: false};
  }
  Object.assign(o, next, {edited_by: user.id, edited_at: nowIso()});
  save('occurrences', o);
  publish({kind: 'occurrence_entry', action: 'edit', ...entryState(o), by_id: user.id});
  return {...entryState(o), changed: true};
});

route('PUT', '/api/occurrences/(\\d+)/lock', ({m, body}) => {
  const user = requireRole('editor');
  const o = getOcc(m[1]);
  if (!editable(o)) editConflict(o);
  const locked = !!body.locked;
  if (locked){   // locking needs a meaning chosen and a specification (as api/words.py)
    const missing = [o.meaning_id == null && 'a meaning', o.specification == null && 'a specification'].filter(Boolean);
    if (missing.length) throw new HttpError(409, `This occurrence needs ${missing.join(' and ')} before it can be locked`);
  }
  Object.assign(o, {is_locked: locked, locked_by: user.id, locked_at: nowIso(),
    context: o.context ?? (locked ? escText(db.lines.get(o.line_id).text) : null)});   // the rich-text form
  save('occurrences', o);
  publish({kind: 'occurrence_entry', action: 'lock', ...entryState(o), by_id: user.id});
  return {...entryState(o), changed: true};
});

// ---------------------------------------------------------------- the word's numbered meanings
function editableWord(w){
  if (w.is_complete) throw new HttpError(409, 'This word is marked complete; reopen it to change its meanings');
  if (w.is_hidden) throw new HttpError(409, 'This word is hidden; unhide it to change its meanings');
}
function meaningText(body){
  const raw = String(body.meaning ?? '');
  if (raw.length > 5000) throw new HttpError(422, 'meaning: at most 5000 characters');
  const value = sanitize(raw);   // rich text (bold/italic)
  if (value == null) throw new HttpError(422, 'Type the meaning');
  return value;
}
function publishMeanings(w, user){
  const result = {id: w.id, meanings: meaningsOf(w)};
  publish({kind: 'word_meanings', ...result, by_name: user.display_name, by_id: user.id});
  return result;
}

route('POST', '/api/words/(\\d+)/meanings', ({m, body}) => {
  const user = requireRole('editor');
  const w = getWord(m[1]);
  const value = meaningText(body);
  editableWord(w);
  const id = nextMeaningId();
  w.meanings = [...(w.meanings || []), {id, meaning: value, crossrefs: []}];
  save('words', w);
  return {...publishMeanings(w, user), added_id: id};
});

route('PUT', '/api/meanings/(\\d+)', ({m, body}) => {
  const user = requireRole('editor');
  const value = meaningText(body);
  const w = meaningWord(m[1]);
  editableWord(w);
  const x = w.meanings.find(y => y.id === Number(m[1]));
  if (x.meaning === value) return {id: w.id, meanings: meaningsOf(w), changed: false};
  x.meaning = value;
  save('words', w);
  return {...publishMeanings(w, user), changed: true};
});

route('DELETE', '/api/meanings/(\\d+)', ({m}) => {
  const user = requireRole('editor');
  const w = meaningWord(m[1]);
  editableWord(w);
  const id = Number(m[1]);
  const used = occsOf(w.id).filter(o => o.meaning_id === id).length;
  if (used) throw new HttpError(409, `${used} occurrence(s) use this meaning; choose another meaning for them first`);
  w.meanings = w.meanings.filter(y => y.id !== id);
  save('words', w);
  return publishMeanings(w, user);
});

// Cross-references of a meaning: optional free text, any number per meaning; same rights and freeze.
route('POST', '/api/meanings/(\\d+)/crossrefs', ({m, body}) => {
  const user = requireRole('editor');
  const raw = String(body.crossref ?? '');
  if (raw.length > 1000) throw new HttpError(422, 'crossref: at most 1000 characters');
  const value = normalize(raw);
  if (value == null) throw new HttpError(422, 'Type the cross-reference');
  const w = meaningWord(m[1]);
  editableWord(w);
  const x = w.meanings.find(y => y.id === Number(m[1]));
  x.crossrefs = [...(x.crossrefs || []), {id: nextCrossrefId(), crossref: value}];
  save('words', w);
  return publishMeanings(w, user);
});

route('DELETE', '/api/crossrefs/(\\d+)', ({m}) => {
  const user = requireRole('editor');
  const id = Number(m[1]);
  let w = null, mean = null;
  for (const x of db.words.values()){
    mean = (x.meanings || []).find(y => (y.crossrefs || []).some(c => c.id === id));
    if (mean){ w = x; break; }
  }
  if (!w) throw new HttpError(404, 'This cross-reference no longer exists');
  editableWord(w);
  mean.crossrefs = mean.crossrefs.filter(c => c.id !== id);
  save('words', w);
  return publishMeanings(w, user);
});

// Hand-written text fields of a word (api/words.py _set_word_text): path -> [column, event kind, max length].
// The grammar is rich text (bold/italic); the others are plain text.
const WORD_TEXT_FIELDS = {'derived-from': ['derivedfrom_iast', 'word_derived', 500],
  'alternative-forms': ['alternative_forms', 'word_alternative_forms', 2000], 'grammar': ['grammar', 'word_grammar', 500]};
const RICH_WORD_FIELDS = new Set(['grammar']);
route('PUT', '/api/words/(\\d+)/(derived-from|alternative-forms|grammar)', ({m, body}) => {
  const user = requireRole('editor');
  const w = getWord(m[1]);
  const [col, kind, max] = WORD_TEXT_FIELDS[m[2]];
  const raw = String(body[col] ?? '');
  if (raw.length > max) throw new HttpError(422, `${col}: at most ${max} characters`);
  if (w.is_complete) throw new HttpError(409, 'This word is marked complete; reopen it to change it');
  if (w.is_hidden) throw new HttpError(409, 'This word is hidden; unhide it to change it');
  const value = RICH_WORD_FIELDS.has(col) ? sanitize(raw) : normalize(raw);
  const result = {id: w.id, [col]: value};
  if ((w[col] ?? null) === value) return {...result, changed: false};
  w[col] = value;
  save('words', w);
  publish({kind, ...result, by_name: user.display_name, by_id: user.id});
  return {...result, changed: true};
});

// The word's IAST, corrected by hand; empty (or the generated text) restores the generated IAST.
route('PUT', '/api/words/(\\d+)/iast', ({m, body}) => {
  const user = requireRole('editor');
  const w = getWord(m[1]);
  const raw = String(body.iast ?? '');
  if (raw.length > 500) throw new HttpError(422, 'iast: at most 500 characters');
  if (w.is_complete) throw new HttpError(409, 'This word is marked complete; reopen it to change it');
  if (w.is_hidden) throw new HttpError(409, 'This word is hidden; unhide it to change it');
  const generated = toIast(w.word);
  let value = normalize(raw), edited = true;
  if (value == null || value === generated){ value = generated; edited = false; }
  const fields = () => ({id: w.id, iast: w.iast, iast_edited_at: w.iast_edited_at ?? null,
                         iast_edited_by_name: userName(w.iast_edited_by)});
  if (w.iast === value && (w.iast_edited_at != null) === edited) return {...fields(), changed: false};
  Object.assign(w, {iast: value, iast_ascii: fold(value), iast_edited_by: edited ? user.id : null,
                    iast_edited_at: edited ? new Date().toISOString() : null});
  save('words', w);
  publish({kind: 'word_iast', ...fields(), by_name: user.display_name, by_id: user.id});
  return {...fields(), changed: true};
});

route('PUT', '/api/words/(\\d+)/complete', ({m, body}) => {
  const user = requireRole('chief_editor');
  const w = getWord(m[1]);
  const complete = !!body.complete;
  if (complete){
    const problems = completionProblems(w);
    if (problems[0] === HIDDEN_PROBLEM) throw new HttpError(409, 'A hidden word cannot be completed; unhide it first');
    if (problems.length) throw new HttpError(409, problems.join('; ') + '; fix these before completing the word');
  }
  Object.assign(w, {is_complete: complete, completed_by: user.id, completed_at: nowIso()});
  save('words', w);
  // The word queue: the word's open assignment (being edited, or in review) is done.
  const closed = complete && closeAssignment(w.id, 'done', user);
  const result = {id: w.id, is_complete: complete, completed_at: w.completed_at, completed_by_name: user.display_name};
  publish({kind: 'word_complete', ...result, by_id: user.id});
  if (closed) publish({kind: 'word_assignment', word_id: w.id, by_id: user.id});
  return result;
});

// Why the word can't be completed yet (empty when it can), as api/words.py completion_problems: the
// Prakrit IAST, the grammar, at least one meaning, at least one locked occurrence, and every meaning
// chosen by a locked occurrence. The Sanskrit IAST is optional; unlocked occurrences don't block it.
const HIDDEN_PROBLEM = 'The word is hidden';
function completionProblems(w){
  if (w.is_hidden) return [HIDDEN_PROBLEM];
  const locked = occsOf(w.id).filter(o => o.is_locked);
  const unused = (w.meanings || []).map((m, i) => locked.some(o => o.meaning_id === m.id) ? null : String(i + 1)).filter(Boolean);
  const problems = [];
  if (!w.iast) problems.push('The Prakrit IAST is empty');
  if (w.grammar == null) problems.push('The grammar is empty');
  if (!(w.meanings || []).length) problems.push('The word has no meanings');
  if (!locked.length) problems.push('No occurrence is locked');
  if (unused.length) problems.push(`Meaning${unused.length > 1 ? 's' : ''} ${unused.join(', ')} `
    + `${unused.length > 1 ? 'have' : 'has'} no locked occurrence`);
  return problems;
}

// ---------------------------------------------------------------- duplicate entry
const HEADWORD_RE = /^[ऀ-ॿ꣠-ꣿ‌‍]+$/;

function headword(text){
  text = String(text || '').trim().normalize('NFC');
  if (!text) return [null, 'Type the new headword'];
  if (hasLatin(text)) text = fromIast(text);
  if (!HEADWORD_RE.test(text))
    return [null, 'The headword must be a single Devanagari word (or IAST, which is converted to Devanagari)'];
  return [text, null];
}

// What duplicating the word to `text` would do (api/words.py _duplicate_plan). Without merge, a
// separate word is always made (a homograph when the spelling exists, even the word's own); with
// merge, the occurrences go into an existing word of that spelling (targetId when there are several).
function duplicatePlan(src, text, merge = false, targetId = null){
  const visibleSrc = occsOf(src.id).filter(o => !o.is_hidden);
  const [word, problem] = headword(text);
  const plan = {word, iast: word && toIast(word), source_visible: visibleSrc.length, existing: [], exists: false,
    merge: false, target_id: null, target_homograph: null, target_occurrence_count: 0, new_homograph: null,
    to_add: 0, already_there: 0, problem};
  if (problem) return plan;
  if (!visibleSrc.length) return {...plan, problem: 'This word has no visible occurrences to copy'};
  const existing = (db.bySpelling.get(word) || []).map(e => ({id: e.id, is_hidden: e.is_hidden,
    is_complete: e.is_complete, occ_count: occCount(e.id), homograph: homographOf(e),
    first_meaning: plain(e.meanings?.[0]?.meaning) || null}));
  Object.assign(plan, {existing, exists: existing.length > 0});
  const candidates = existing.filter(e => e.id !== src.id);
  if (!merge || !candidates.length){
    if (merge) return {...plan, problem: 'The only word with this spelling is this word itself; untick merge to make a separate word'};
    const visible = existing.filter(e => !e.is_hidden).length;
    return {...plan, new_homograph: visible ? visible + 1 : null, to_add: visibleSrc.length};
  }
  const target = candidates.find(e => e.id === targetId) || (candidates.length === 1 ? candidates[0] : null);
  if (!target) return {...plan, merge: true, problem: `Choose which ${word} to merge into`};
  const have = new Set(occsOf(target.id).map(o => o.line_id + ':' + o.word_number_in_line));
  const already = visibleSrc.filter(o => have.has(o.line_id + ':' + o.word_number_in_line)).length;
  const p = {...plan, to_add: visibleSrc.length - already, already_there: already, merge: true,
    target_id: target.id, target_homograph: target.homograph, target_occurrence_count: target.occ_count};
  const name = headwordText(word, target.homograph);
  if (target.is_complete) p.problem = `${name} is marked complete; reopen it before adding occurrences to it`;
  else if (target.is_hidden) p.problem = `${name} is hidden; unhide it before adding occurrences to it`;
  else if (!p.to_add) p.problem = `${name} already has all ${p.already_there} of these occurrences`;
  return p;
}

route('GET', '/api/words/(\\d+)/duplicate-preview', ({m, q}) => {
  currentUser();
  const target = q.get('target_id');
  return duplicatePlan(getWord(m[1]), q.get('word') || '', q.get('merge') === 'true', target ? Number(target) : null);
});

route('POST', '/api/words/(\\d+)/duplicate', ({m, body}) => {
  const user = requireRole('editor');
  const src = getWord(m[1]);
  const [word, problem] = headword(body.word);
  if (problem) throw new HttpError(422, problem);
  const plan = duplicatePlan(src, word, !!body.merge, body.target_id ?? null);
  if (plan.problem) throw new HttpError(409, plan.problem);
  const created = !plan.merge;
  let target;
  if (created){
    const iast = toIast(word);
    target = {id: db.nextWord, word, iast, iast_ascii: fold(iast), derivedfrom_iast: null, alternative_forms: null,
      grammar: null, meanings: [], is_hidden: false, hidden_changed_by: null, hidden_changed_at: null,
      is_complete: false, completed_by: null, completed_at: null};
    db.words.set(target.id, target);
    reindex();
  } else target = db.words.get(plan.target_id);
  const have = new Set(occsOf(target.id).map(o => o.line_id + ':' + o.word_number_in_line));
  const copies = [];
  const at = nowIso();
  for (const o of occsOf(src.id)){
    if (o.is_hidden || have.has(o.line_id + ':' + o.word_number_in_line)) continue;
    copies.push({...o, id: db.nextOcc + copies.length, word_id: target.id, is_hidden: false,
      hidden_changed_by: null, hidden_changed_at: null, edited_by: null, edited_at: null, is_locked: false,
      locked_by: null, locked_at: null, meaning_id: null,
      copied_from: o.id, copied_by: user.id, copied_at: at});
  }
  for (const c of copies) db.occs.set(c.id, c);
  reindex();
  if (created) save('words', target);
  save('occurrences', ...copies);
  const result = {created, added: copies.length, already_there: plan.source_visible - copies.length};
  publish({kind: 'word_duplicated', word_id: target.id, word, ...result, by_name: user.display_name, by_id: user.id});
  return {...wordDetail(target), ...result};
});

// ---------------------------------------------------------------- the dictionary entry (api/words.py _entry_html)
// One paragraph from the locked occurrences:
//   **headword (Prakrit IAST < Sanskrit IAST)** *grammar* Var. alternative forms. then per meaning
//   [(i)] meaning, DIALECT. context Abbreviation specification; ...; cf. cross-reference.
const pad = n => String(n).padStart(2, '0');
const stamp = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const withPeriod = t => { t = t.trim(); return !t || /[.!?]$/.test(t) ? t : t + '.'; };
function roman(n){
  let out = '';
  for (const [v, s] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'],
                        [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]){
    while (n >= v){ out += s; n -= v; }
  }
  return out;
}
const crossrefHtml = x => x.toLowerCase().startsWith('cf') ? x : 'cf. ' + x;

function entryHtml(w){
  const h = homographOf(w);
  const head = escText(w.word) + (h ? `<sup>${h}</sup>` : '');
  const names = [w.iast, w.derivedfrom_iast].filter(Boolean).map(escText).join(' &lt; ');
  const parts = [`<b>${head}${names ? ` (${names})` : ''}</b>`];
  if (w.grammar) parts.push(`<i>${w.grammar.replaceAll('<i>', '').replaceAll('</i>', '')}</i>`);
  if (w.alternative_forms) parts.push(`Var. ${withPeriod(escText(w.alternative_forms))}`);
  const byMeaning = new Map();
  for (const o of sortOccs(occsOf(w.id).filter(o => o.is_locked))){
    if (!byMeaning.has(o.meaning_id)) byMeaning.set(o.meaning_id, []);
    byMeaning.get(o.meaning_id).push(o);
  }
  const meanings = meaningsOf(w);
  for (const m of meanings){
    const cites = [];
    let dialect = null;
    for (const o of byMeaning.get(m.id) || []){
      const e = entriesOf(o);
      let cite = [o.context || escText(db.lines.get(o.line_id).text), escText(e.abbreviation), o.specification]
        .filter(Boolean).join(' ');
      if (e.dialect && e.dialect !== dialect) cite = `${withPeriod(escText(e.dialect))} ${cite}`;
      dialect = e.dialect || dialect;
      cites.push(cite);
    }
    cites.push(...m.crossrefs.map(x => crossrefHtml(escText(x.crossref))));
    const text = m.meaning + (cites.length ? ', ' + cites.join('; ') : '');
    parts.push((meanings.length > 1 ? `(${roman(m.number)}) ` : '') + withPeriod(text));
  }
  return parts.join(' ');
}

route('GET', '/api/words/(\\d+)/entry', ({m}) => {
  currentUser();
  const w = getWord(m[1]);
  const h = homographOf(w), html = entryHtml(w);
  // the plain text keeps the homograph number as superscript digits
  const text = plain(h ? html.replace(`<sup>${h}</sup>`, headwordText('', h)) : html);
  return {word: w.word, homograph: h, html, text};
});

// ---- a minimal Word (.docx) file (api/docx.py): a zip of XML parts and the embedded fonts, stored
// uncompressed. Roman text in Gandhari Unicode (gur.ttf), Devanagari in Sanskrit 2003 (Sanskrit2003.ttf),
// through the run fonts' ascii/hAnsi and complex-script (cs) slots; both embedded as obfuscated .odttf
// parts, fetched from demo/fonts/ on the first export. A font that can't be fetched is named, not embedded.
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const LATIN_FONT = 'Gandhari Unicode', DEVANAGARI_FONT = 'Sanskrit 2003';
const DOCX_FONTS = [   // name, file, fixed key (as api/docx.py)
  [LATIN_FONT, 'gur.ttf', '{6B1F3C2A-4D5E-4F60-8A71-92B3C4D5E6F7}'],
  [DEVANAGARI_FONT, 'Sanskrit2003.ttf', '{0A1B2C3D-4E5F-4061-8273-94A5B6C7D8E9}'],
];
const RUN_FONTS = `<w:rFonts w:ascii="${LATIN_FONT}" w:hAnsi="${LATIN_FONT}" w:eastAsia="${LATIN_FONT}" w:cs="${DEVANAGARI_FONT}"/>`;
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DOCX_PARTS = {
  '[Content_Types].xml': XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n<Default Extension="xml" ContentType="application/xml"/>\n<Default Extension="odttf" ContentType="application/vnd.openxmlformats-officedocument.obfuscatedFont"/>\n<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>\n<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>\n<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>\n<Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>\n</Types>',
  '_rels/.rels': XML_HEAD + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>\n</Relationships>`,
  'word/_rels/document.xml.rels': XML_HEAD + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n<Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>\n<Relationship Id="rId2" Type="${REL}/settings" Target="settings.xml"/>\n<Relationship Id="rId3" Type="${REL}/fontTable" Target="fontTable.xml"/>\n</Relationships>`,
  'word/styles.xml': XML_HEAD + `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">\n<w:docDefaults><w:rPrDefault><w:rPr>${RUN_FONTS}</w:rPr></w:rPrDefault></w:docDefaults>\n</w:styles>`,
  'word/settings.xml': XML_HEAD + '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">\n<w:embedTrueTypeFonts/>\n</w:settings>',
};
const xmlEscape = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Font obfuscation of ECMA-376 Part 1, 17.8.1: the first 32 bytes XORed with the key's GUID bytes,
// taken from its last hex pair to its first.
function obfuscate(font, key){
  const hex = key.replace(/[{}-]/g, ''), k = [];
  for (let i = 30; i >= 0; i -= 2) k.push(parseInt(hex.slice(i, i + 2), 16));
  const out = new Uint8Array(font);
  for (let i = 0; i < 32 && i < out.length; i++) out[i] ^= k[i % 16];
  return out;
}
let docxFonts = null;   // [[name, key, odttf bytes or null]]
function loadDocxFonts(){
  if (!docxFonts) docxFonts = Promise.all(DOCX_FONTS.map(([name, file, key]) =>
    realFetch(new URL('fonts/' + file, SCRIPT_URL))
      .then(r => r.ok ? r.arrayBuffer() : null).catch(() => null)
      .then(buf => [name, key, buf && obfuscate(buf, key)])));
  return docxFonts;
}
function fontParts(fonts){   // word/fontTable.xml, its rels and the .odttf parts
  const table = [], rels = [], files = [];
  let n = 0;
  for (const [name, key, data] of fonts){
    let embed = '';
    if (data){
      n++;
      embed = `<w:embedRegular r:id="rId${n}" w:fontKey="${key}"/>`;
      rels.push(`<Relationship Id="rId${n}" Type="${REL}/font" Target="fonts/font${n}.odttf"/>`);
      files.push([`word/fonts/font${n}.odttf`, data]);
    }
    table.push(`<w:font w:name="${xmlEscape(name)}"><w:charset w:val="00"/><w:family w:val="auto"/><w:pitch w:val="variable"/>${embed}</w:font>`);
  }
  return [
    ['word/fontTable.xml', XML_HEAD + `<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}">${table.join('')}</w:fonts>`],
    ['word/_rels/fontTable.xml.rels', XML_HEAD + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`],
    ...files];
}

// Bold and italic for both Latin and complex scripts (Word treats Devanagari as a complex script).
function paragraphXml(rich){
  const tpl = document.createElement('template');
  tpl.innerHTML = rich || '';
  const runs = [], depth = {B: 0, I: 0, SUP: 0};
  (function walk(node){
    for (const n of node.childNodes){
      if (n.nodeType === Node.TEXT_NODE){
        if (!n.nodeValue) continue;
        const props = RUN_FONTS + (depth.B ? '<w:b/><w:bCs/>' : '') + (depth.I ? '<w:i/><w:iCs/>' : '')
          + (depth.SUP ? '<w:vertAlign w:val="superscript"/>' : '');
        runs.push(`<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${xmlEscape(n.nodeValue)}</w:t></w:r>`);
      } else if (n.nodeType === Node.ELEMENT_NODE){
        const t = n.tagName in depth ? n.tagName : null;
        if (t) depth[t]++;
        walk(n);
        if (t) depth[t]--;
      }
    }
  })(tpl.content);
  return '<w:p>' + runs.join('') + '</w:p>';
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++){ let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes){
  let c = 0xFFFFFFFF;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function zip(files){   // [[name, text or Uint8Array]] -> Uint8Array (no compression)
  const enc = new TextEncoder(), local = [], central = [];
  let offset = 0;
  for (const [name, content] of files){
    const nb = enc.encode(name), data = typeof content === 'string' ? enc.encode(content) : content, crc = crc32(data);
    const head = (sig, extra) => {
      const h = new DataView(new ArrayBuffer(extra));
      h.setUint32(0, sig, true);
      return h;
    };
    const lh = head(0x04034b50, 30);
    lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);   // version, UTF-8 names
    lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, nb.length, true);
    local.push(new Uint8Array(lh.buffer), nb, data);
    const ch = head(0x02014b50, 46);
    ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, nb.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nb);
    offset += 30 + nb.length + data.length;
  }
  const size = central.reduce((n, a) => n + a.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  const parts = [...local, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((n, a) => n + a.length, 0));
  let i = 0;
  for (const p of parts){ out.set(p, i); i += p.length; }
  return out;
}
async function docx(paragraphs){
  const body = paragraphs.map(paragraphXml).join('');
  return zip([...Object.entries(DOCX_PARTS), ['word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">\n<w:body>${body}<w:sectPr/></w:body>\n</w:document>`],
    ...fontParts(await loadDocxFonts())]);
}
function download(data, type, filename){
  return new Response(data, {status: 200, headers: {'Content-Type': type,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`}});
}

route('GET', '/api/words/(\\d+)/export', async ({m}) => {
  currentUser();
  const w = getWord(m[1]);
  if (!w.is_complete) throw new HttpError(409, 'Only completed words can be exported; mark the word complete first');
  const name = `${headwordText(w.word, homographOf(w))}.docx`, entry = entryHtml(w);
  return download(await docx([entry]), DOCX_TYPE, name);
});

route('GET', '/api/export/completed', async () => {
  currentUser();
  const entries = db.sorted.filter(w => w.is_complete).map(entryHtml);
  return download(await docx(entries), DOCX_TYPE, `completed_entries_${stamp(new Date())}.docx`);
});

// ---------------------------------------------------------------- PDFs
route('GET', '/api/pdfs/([^/]+)/pages/(\\d+)/lines', ({m}) => {
  currentUser();
  const name = decodeURIComponent(m[1]);
  return (db.pageLines.get(name + '#' + Number(m[2])) || []).map(l => ({line_number: l.line_number, text: l.text}));
});

// ---------------------------------------------------------------- progress
// Local-time ISO with offset (the server answers in its own time zone; progress.js reads the date part).
function localIso(d){
  const off = -d.getTimezoneOffset(), sign = off >= 0 ? '+' : '-', a = Math.abs(off);
  return `${stamp(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

route('GET', '/api/progress', () => {
  requireRole('chief_editor');
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const week = new Date(today); week.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  const p = {total_words: 0, hidden_words: 0, completed: 0, completed_today: 0, completed_this_week: 0,
    completed_this_month: 0, visible_occurrences: 0, locked_occurrences: 0};
  for (const w of db.words.values()){
    p.total_words++;
    if (w.is_hidden){ p.hidden_words++; continue; }
    if (w.is_complete){
      p.completed++;
      const at = Date.parse(w.completed_at);
      if (at >= today) p.completed_today++;
      if (at >= week) p.completed_this_week++;
      if (at >= month) p.completed_this_month++;
    }
    for (const o of occsOf(w.id)){
      if (o.is_hidden) continue;
      p.visible_occurrences++;
      if (o.is_locked) p.locked_occurrences++;
    }
  }
  return {...p, words_to_do: p.total_words - p.hidden_words, as_of: localIso(now), today_start: localIso(today),
    week_start: localIso(week), month_start: localIso(month)};
});

function periodStarts(){
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const week = new Date(today); week.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  return {now, today, week, month: new Date(now.getFullYear(), now.getMonth(), 1)};
}

// Admins: each editor's and chief editor's work per period, from the word queue (api/progress.py).
//   assigned: words they took · locked: words they sent for review · completed: an editor's words
//   that were completed, or the words a chief editor (or admin) marked complete. Once per word.
route('GET', '/api/progress/users', () => {
  requireRole('admin');
  const p = periodStarts();
  const periods = {today: p.today, week: p.week, month: p.month, all: null};
  const count = (rows, wordOf, when) => Object.fromEntries(Object.entries(periods).map(([k, start]) =>
    [k, new Set(rows.filter(r => when(r) && (!start || Date.parse(when(r)) >= start)).map(wordOf)).size]));
  const assignments = [...db.assignments.values()];
  const users = [];
  for (const u of db.users.values()){
    const mine = assignments.filter(a => a.editor_id === u.id);
    const marked = [...db.words.values()].filter(w => w.is_complete && w.completed_by === u.id);
    if (!(['editor', 'chief_editor'].includes(u.role) || mine.length || marked.length)) continue;
    const isEditor = u.role === 'editor';
    const assigned = count(mine, a => a.word_id, a => a.assigned_at);
    const locked = count(mine, a => a.word_id, a => a.submitted_at);
    const completed = isEditor ? count(mine, a => a.word_id, a => a.status === 'done' && a.closed_at)
      : count(marked, w => w.id, w => w.completed_at);
    const stats = Object.fromEntries(Object.keys(periods).map(k => [k,
      {assigned: assigned[k], locked: isEditor ? locked[k] : null, completed: completed[k]}]));
    users.push({id: u.id, username: u.username, display_name: u.display_name, role: u.role, is_active: u.is_active,
      chief_editor_name: userName(u.chief_editor_id), stats});
  }
  // Each chief editor followed by the editors under them; then editors without one; then admins.
  const key = u => u.role === 'chief_editor' ? [0, u.display_name.toLowerCase(), 0, '']
    : u.role === 'editor' ? [u.chief_editor_name ? 0 : 1, (u.chief_editor_name || '').toLowerCase(), 1, u.display_name.toLowerCase()]
    : [2, u.display_name.toLowerCase(), 0, ''];
  users.sort((a, b) => { const x = key(a), y = key(b); for (let i = 0; i < 4; i++){ const c = cmp(x[i], y[i]); if (c) return c; } return 0; });
  return {as_of: localIso(p.now), today_start: localIso(p.today), week_start: localIso(p.week),
    month_start: localIso(p.month), users};
});

// Admins: every assigned word (taken and not given back), oldest first; missing steps say "Pending".
route('GET', '/api/progress/assignments.csv', () => {
  requireRole('admin');
  const when = ts => { if (!ts) return 'Pending'; const d = new Date(ts); return `${stamp(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const cell = v => /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  const rows = [['Word', 'Assigned To', 'Date Assigned', 'Locked', 'Date Locked', 'Chief Editor', 'Completed', 'Date Completed']];
  const list = [...db.assignments.values()].filter(a => a.status !== 'released')
    .sort((a, b) => Date.parse(a.assigned_at) - Date.parse(b.assigned_at) || a.id - b.id);
  for (const a of list){
    const w = db.words.get(a.word_id), editor = db.users.get(a.editor_id);
    const chief = db.users.get(a.reviewer_id) || db.users.get(editor?.chief_editor_id);
    const done = a.status === 'done';
    rows.push([headwordText(w.word, homographOf(w)), editor?.username || '', when(a.assigned_at),
      a.submitted_at ? 'Yes' : 'Pending', when(a.submitted_at), chief?.username || 'Pending',
      done ? 'Yes' : 'Pending', done ? when(a.closed_at) : 'Pending']);
  }
  return download('﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n', 'text/csv; charset=utf-8',
    `assigned_words_${stamp(new Date())}.csv`);
});

// ---------------------------------------------------------------- the word queue (api/queue.py)
const isOpen = a => a.status === 'editing' || a.status === 'review';
const openAssignment = wordId => [...db.assignments.values()].find(a => a.word_id === wordId && isOpen(a)) || null;

// Closes the word's open assignment ('done' or 'released'); returns it, or null if there was none.
function closeAssignment(wordId, status, user){
  const a = openAssignment(wordId);
  if (!a) return null;
  Object.assign(a, {status, closed_by: user.id, closed_at: nowIso()});
  save('assignments', a);
  return a;
}

// The user's chief editor, if they have one who can still review.
function chiefOf(user){
  const c = db.users.get(db.users.get(user.id)?.chief_editor_id);
  return c && c.is_active && ROLE_RANK[c.role] >= ROLE_RANK.chief_editor ? c : null;
}

function assignmentChanged(wordId, user, message){
  publish({kind: 'word_assignment', word_id: wordId, by_id: user.id});
  return {word_id: wordId, message};
}

route('POST', '/api/words/(\\d+)/assign', ({m}) => {
  const user = requireRole('editor');
  const w = getWord(m[1]);
  if (w.is_hidden) throw new HttpError(409, "A hidden word can't be assigned; unhide it first");
  if (w.is_complete) throw new HttpError(409, 'This word is already complete');
  const other = openAssignment(w.id);
  if (other) throw new HttpError(409, `${w.word} is already assigned to ${userName(other.editor_id) || 'someone'}`);
  const a = {id: db.nextAssignment++, word_id: w.id, editor_id: user.id, reviewer_id: null, status: 'editing',
    assigned_at: nowIso(), submitted_at: null, returned_at: null, closed_by: null, closed_at: null};
  db.assignments.set(a.id, a);
  save('assignments', a);
  return assignmentChanged(w.id, user, `Assigned ${w.word} to you`);
});

route('POST', '/api/words/(\\d+)/release', ({m}) => {
  const user = requireRole('editor');
  const a = openAssignment(Number(m[1]));
  if (!a) throw new HttpError(409, 'This word is not assigned to anyone');
  const isAdmin = ROLE_RANK[user.role] >= ROLE_RANK.admin;
  if (a.editor_id !== user.id && !isAdmin) throw new HttpError(409, 'Only the editor it is assigned to can release this word');
  if (a.status === 'review' && !isAdmin)
    throw new HttpError(409, 'This word is with your chief editor for review; ask them to send it back first');
  closeAssignment(a.word_id, 'released', user);
  return assignmentChanged(a.word_id, user, 'Released the word');
});

route('POST', '/api/words/(\\d+)/submit', ({m}) => {
  const user = requireRole('editor');
  const a = openAssignment(Number(m[1]));
  if (!a || a.editor_id !== user.id) throw new HttpError(409, 'This word is not assigned to you');
  if (a.status === 'review') throw new HttpError(409, 'This word is already with your chief editor for review');
  const chief = chiefOf(user);
  if (!chief) throw new HttpError(409, 'You have no chief editor to send words to; ask an admin to set one in User management');
  const problems = completionProblems(getWord(a.word_id));
  if (problems.length) throw new HttpError(409, problems.join('; ') + '; fix these before sending the word for review');
  Object.assign(a, {status: 'review', reviewer_id: chief.id, submitted_at: nowIso()});
  save('assignments', a);
  return assignmentChanged(a.word_id, user, `Sent to ${chief.display_name} for review`);
});

route('POST', '/api/words/(\\d+)/return', ({m}) => {
  const user = requireRole('chief_editor');
  const a = openAssignment(Number(m[1]));
  if (!a || a.status !== 'review') throw new HttpError(409, 'This word is not waiting for review');
  if (a.reviewer_id !== user.id && ROLE_RANK[user.role] < ROLE_RANK.admin)
    throw new HttpError(409, "This word is waiting for another chief editor's review");
  Object.assign(a, {status: 'editing', returned_at: nowIso()});
  save('assignments', a);
  return assignmentChanged(a.word_id, user, 'Sent the word back to its editor');
});

function queueItem(a){
  const w = db.words.get(a.word_id);
  return {id: a.id, word_id: w.id, word: w.word, homograph: homographOf(w), iast: w.iast, occ_count: occCount(w.id),
    status: a.status, assigned_at: a.assigned_at, submitted_at: a.submitted_at, returned_at: a.returned_at,
    editor_id: a.editor_id, editor_name: userName(a.editor_id), reviewer_name: userName(a.reviewer_id),
    problems: completionProblems(w)};
}

route('GET', '/api/queue', () => {
  const user = requireRole('editor');
  const all = [...db.assignments.values()];
  const mine = all.filter(a => a.editor_id === user.id && isOpen(a))
    .sort((a, b) => cmp(a.status, b.status) || Date.parse(a.assigned_at) - Date.parse(b.assigned_at)).map(queueItem);
  const toReview = ROLE_RANK[user.role] >= ROLE_RANK.chief_editor
    ? all.filter(a => a.reviewer_id === user.id && a.status === 'review')
      .sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at)).map(queueItem)
    : [];
  const chief = chiefOf(user);
  return {mine, to_review: toReview, chief_editor: chief && {id: chief.id, display_name: chief.display_name}};
});

// History: your finished work, newest first (api/queue.py my_history). The words you sent for review
// (your latest assignment of each that went on to review or done) and, for a chief editor or admin,
// the words they marked complete.
route('GET', '/api/queue/history', ({q}) => {
  const user = requireRole('editor');
  const pageSize = Math.max(10, Math.min(200, Number(q.get('page_size')) || 50));
  const finished = a => a.status === 'review' || a.status === 'done';
  const latest = (list) => list.reduce((x, a) => !x || a.id > x.id ? a : x, null);
  const sent = new Map();
  for (const a of db.assignments.values()){
    if (a.editor_id !== user.id || !finished(a)) continue;
    if (!sent.has(a.word_id) || a.id > sent.get(a.word_id).id) sent.set(a.word_id, a);
  }
  const ids = new Set(sent.keys());
  if (ROLE_RANK[user.role] >= ROLE_RANK.chief_editor)
    for (const w of db.words.values()) if (w.is_complete && w.completed_by === user.id) ids.add(w.id);
  const time = iso => iso ? Date.parse(iso) : -Infinity;
  const rows = [...ids].map(id => {
    const w = db.words.get(id), s = sent.get(id) || null;
    const last = latest([...db.assignments.values()].filter(a => a.word_id === id && finished(a)));
    return {w, s, last, happened: Math.max(w.is_complete ? time(w.completed_at) : -Infinity, time(s?.submitted_at))};
  }).sort((a, b) => b.happened - a.happened || b.w.id - a.w.id);
  const total = rows.length;
  const completed = rows.filter(r => r.w.is_complete).length;
  const inReview = rows.filter(r => !r.w.is_complete && r.s?.status === 'review').length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(pages, Number(q.get('page')) || 1));
  const items = rows.slice((page - 1) * pageSize, page * pageSize).map(({w, s, last, happened}) => ({
    word_id: w.id, word: w.word, homograph: homographOf(w), iast: w.iast, occ_count: occCount(w.id),
    is_hidden: w.is_hidden, is_complete: w.is_complete, completed_at: w.completed_at,
    completed_by_name: userName(w.completed_by), status: s ? s.status : null,
    submitted_at: s?.submitted_at || last?.submitted_at || null,
    reviewer_name: s ? userName(s.reviewer_id) : null, editor_name: last ? userName(last.editor_id) : null,
    happened_at: happened === -Infinity ? null : new Date(happened).toISOString()}));
  return {total, completed, in_review: inReview, items, page, pages, page_size: pageSize};
});

// ---------------------------------------------------------------- users (admins)
const ROLES = Object.keys(ROLE_RANK);
const USERNAME_RE = /^[A-Za-z0-9._-]{2,40}$/;
const userJson = u => ({id: u.id, username: u.username, display_name: u.display_name, role: u.role,
  is_active: u.is_active, created_at: u.created_at, last_login_at: u.last_login_at, chief_editor_id: u.chief_editor_id ?? null});
// The chief editor to store for a user of this role: only editors have one, an active chief editor.
function chiefEditorId(role, chiefId){
  if (role !== 'editor' || chiefId == null) return null;
  const c = db.users.get(Number(chiefId));
  if (!c || !c.is_active || c.role !== 'chief_editor') throw new HttpError(422, 'The chief editor must be an active user with the chief editor role');
  return c.id;
}
function checkPassword(p){
  if (typeof p !== 'string' || p.length < 8) throw new HttpError(422, 'The password needs at least 8 characters');
}
function displayName(n){
  n = normalize(n);
  if (!n) throw new HttpError(422, "Enter the name shown next to this user's edits");
  return n;
}
function getUser(id){
  const u = db.users.get(Number(id));
  if (!u) throw new HttpError(404, 'User not found');
  return u;
}

route('GET', '/api/users', () => {
  const me = requireRole('admin');
  const users = [...db.users.values()].sort((a, b) => cmp(a.username.toLowerCase(), b.username.toLowerCase()));
  return {me: me.id, users: users.map(userJson)};
});

route('POST', '/api/users', ({body}) => {
  requireRole('admin');
  const username = String(body.username || '').trim();
  if (!USERNAME_RE.test(username))
    throw new HttpError(422, 'The username needs 2-40 letters, digits, dots, dashes or underscores (no spaces)');
  if (!ROLES.includes(body.role)) throw new HttpError(422, 'Unknown role');
  checkPassword(body.password);
  const existing = [...db.users.values()].find(u => u.username.toLowerCase() === username.toLowerCase());
  if (existing) throw new HttpError(409, existing.is_active ? `'${username}' already exists`
    : `'${username}' was removed earlier; restore that user instead (under Removed users)`);
  const u = {id: db.nextUser, username, display_name: displayName(body.display_name), role: body.role,
    password: body.password, is_active: true, created_at: nowIso(), last_login_at: null,
    chief_editor_id: chiefEditorId(body.role, body.chief_editor_id)};
  db.nextUser++;
  db.users.set(u.id, u);
  save('users', u);
  return userJson(u);
});

route('PUT', '/api/users/(\\d+)', ({m, body}) => {
  const me = requireRole('admin');
  const u = getUser(m[1]);
  if (!u.is_active) throw new HttpError(409, 'This user was removed; restore them first');
  const change = {};
  if (body.display_name != null) change.display_name = displayName(body.display_name);
  if (body.role != null && body.role !== u.role){
    if (!ROLES.includes(body.role)) throw new HttpError(422, 'Unknown role');
    if (u.id === me.id) throw new HttpError(409, "You can't change your own role");
    change.role = body.role;
  }
  // A user who stops being an editor loses their chief editor; chief_editor_id sent (even null) = change it.
  const role = body.role || u.role;
  if ('chief_editor_id' in body || role !== 'editor'){
    const chief = chiefEditorId(role, 'chief_editor_id' in body ? body.chief_editor_id : u.chief_editor_id);
    if (chief !== (u.chief_editor_id ?? null)) change.chief_editor_id = chief;
  }
  if (body.password != null){ checkPassword(body.password); change.password = body.password; }
  if (Object.keys(change).length){ Object.assign(u, change); save('users', u); }
  return userJson(u);
});

route('POST', '/api/users/(\\d+)/remove', ({m, body}) => {
  const me = requireRole('admin');
  const u = getUser(m[1]);
  if (u.id === me.id) throw new HttpError(409, "You can't remove yourself");
  if (String(body.confirm || '').trim() !== `Remove ${u.username}`) throw new HttpError(422, `Type exactly: Remove ${u.username}`);
  if (u.is_active){ u.is_active = false; save('users', u); }
  return userJson(u);
});

route('POST', '/api/users/(\\d+)/restore', ({m}) => {
  requireRole('admin');
  const u = getUser(m[1]);
  u.is_active = true;
  save('users', u);
  return userJson(u);
});

// ---------------------------------------------------------------- word list (api/wordlist.py)
const VOWELS = [...'अआइईउऊऋएऐओऔ'];
const CONSONANTS = [...'कखगघङचछजझञटठडढणतथदधनपफबभमयरलळवशषसह'];
const LETTERS = new Set([...VOWELS, ...CONSONANTS]);
const OTHER = 'other';
const first = w => [...w][0] || '';
const letterOf = w => LETTERS.has(first(w)) ? first(w) : OTHER;

route('GET', '/api/wordlist/letters', () => {
  currentUser();
  const count = {}, hidden = {};
  for (const w of db.words.values()){
    const l = letterOf(w.word);
    count[l] = (count[l] || 0) + 1;
    if (w.is_hidden) hidden[l] = (hidden[l] || 0) + 1;
  }
  const entry = l => ({letter: l, count: count[l] || 0, hidden: hidden[l] || 0});
  const scored = [...db.reviews.values()].some(r => r[0] != null);
  return {vowels: VOWELS.map(entry), consonants: CONSONANTS.map(entry), other: entry(OTHER), has_scores: scored};
});

// The word's open assignment, or else its latest finished one (wordlist.py ASSIGNMENT_JSON); released
// ones don't show.
function assignmentJson(w){
  let a = null;
  for (const x of db.assignments.values()) if (x.word_id === w.id && x.status !== 'released' && (!a || x.id > a.id)) a = x;
  return a && {status: a.status, editor_id: a.editor_id, editor_name: userName(a.editor_id),
    reviewer_name: userName(a.reviewer_id), assigned_at: a.assigned_at, submitted_at: a.submitted_at};
}

function wordListItem(w){
  const list = occsOf(w.id);
  const review = db.reviews.get(w.word);
  const byCopy = list.length > 0 && list.every(o => o.copied_from != null);
  const item = {id: w.id, word: w.word, homograph: homographOf(w), iast: w.iast, occ_count: list.length, is_hidden: w.is_hidden,
    hidden_changed_at: w.hidden_changed_at, hidden_changed_by_name: userName(w.hidden_changed_by),
    is_complete: w.is_complete, confidence: review ? review[0] : null, samples: (review && review[1]) || [],
    assignment: assignmentJson(w), samples_from: 'review', added_by_copy: byCopy, copied_from_words: []};
  if (byCopy){
    item.copied_from_words = [...new Set(list.map(o => db.occs.get(o.copied_from))
      .filter(Boolean).map(s => db.words.get(s.word_id)?.word).filter(Boolean))].sort(cmp);
  }
  if (!item.samples.length){
    const lines = list.filter(o => !o.is_hidden).sort((a, b) => a.id - b.id).slice(0, 3)
      .map(o => [normalize(db.lines.get(o.line_id).text) || '', db.books.get(o.book_id).abbreviation]);
    if (lines.length) Object.assign(item, {samples: lines, samples_from: 'text'});
  }
  return item;
}

// Contains (wordlist.py _contains_list): the text anywhere in the words, across all letters; Devanagari
// searches the words, Latin the IAST ignoring diacritics. 3+ characters, else too_short; the count caps.
const CONTAINS_MIN_CHARS = 3;
function containsList(text, show, shown, page, pageSize){
  text = text.split(/\s+/).join('');
  const latin = hasLatin(text);
  const q = latin ? fold(text) : text;
  const result = {letter: '', prefix: text, match: 'contains', show, total: 0, total_capped: false,
    page: 1, pages: 1, page_size: pageSize, items: []};
  if (cpLen(q) < CONTAINS_MIN_CHARS) return {...result, too_short: CONTAINS_MIN_CHARS};
  const all = db.sorted.filter(w => (latin ? (w.iast_ascii || '') : w.word).includes(q) && shown(w));
  const total = Math.min(all.length, COUNT_CAP);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  page = Math.min(page, pages);
  return {...result, total, total_capped: all.length > COUNT_CAP, page, pages,
    items: all.slice((page - 1) * pageSize, Math.min(page * pageSize, total)).map(wordListItem)};
}

route('GET', '/api/wordlist', ({q}) => {
  currentUser();
  let letter = q.get('letter') || '';
  let prefix = (q.get('prefix') || '').split(/\s+/).join('');
  const match = q.get('match') || 'prefix';
  if (!['prefix', 'contains'].includes(match)) throw new HttpError(422, 'Unknown match');
  const show = q.get('show') || 'all';
  if (!['all', 'included', 'hidden', 'completed', 'duplicated'].includes(show)) throw new HttpError(422, 'Unknown show filter');
  const pageSize = Math.min(500, Math.max(10, Number(q.get('page_size') || 50)));
  const byCopy = w => { const list = occsOf(w.id); return list.length > 0 && list.every(o => o.copied_from != null); };
  const shown = {hidden: w => w.is_hidden, included: w => !w.is_hidden, completed: w => w.is_complete,
    duplicated: byCopy}[show] || (() => true);
  if (match === 'contains') return containsList(prefix, show, shown, Math.max(1, Number(q.get('page') || 1)), pageSize);
  if (prefix && hasLatin(prefix)) prefix = fromIast(prefix);
  if (prefix){
    letter = letterOf(prefix);
    if (cpLen(prefix) === 1 && letter !== OTHER) prefix = '';
  } else if (letter !== OTHER && !LETTERS.has(letter)) throw new HttpError(422, 'Unknown letter');
  const inScope = prefix ? w => w.word.startsWith(prefix) : w => letterOf(w.word) === letter;
  const all = db.sorted.filter(w => inScope(w) && shown(w));
  const pages = Math.max(1, Math.ceil(all.length / pageSize));
  const page = Math.min(Math.max(1, Number(q.get('page') || 1)), pages);
  return {letter, prefix, match: 'prefix', show, total: all.length, page, pages, page_size: pageSize,
    items: all.slice((page - 1) * pageSize, page * pageSize).map(wordListItem)};
});

route('GET', '/api/wordlist/locate', ({q}) => {
  currentUser();
  const w = getWord(q.get('word_id'));
  const pageSize = Math.min(500, Math.max(10, Number(q.get('page_size') || 50)));
  const letter = letterOf(w.word);
  const before = db.sorted.filter(x => letterOf(x.word) === letter && wordOrder(x, w) < 0).length;
  return {word_id: w.id, word: w.word, homograph: homographOf(w), letter, page: Math.floor(before / pageSize) + 1};
});

// ---------------------------------------------------------------- fetch
const json = (status, body) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});

async function handle(url, init){
  await whenReady();
  syncFromOtherTabs();
  const method = (init.method || 'GET').toUpperCase();
  const path = url.pathname.slice(url.pathname.indexOf('/api/'));
  const matches = routes.filter(r => r.re.test(path));
  if (!matches.length) return json(404, {detail: 'Not Found'});
  const r = matches.find(x => x.method === method);
  if (!r) return json(405, {detail: 'Method Not Allowed'});
  let body = {};
  if (init.body){
    try { body = JSON.parse(init.body); } catch(e){ return json(422, {detail: 'The request body is not valid JSON'}); }
  }
  try {
    const out = await r.fn({m: path.match(r.re), q: url.searchParams, body: body || {}});
    return out instanceof Response ? out : json(200, out);
  } catch(err){
    if (err instanceof HttpError) return json(err.status, {detail: err.message});
    console.error(err);
    return json(500, {detail: 'Demo error: ' + err.message});
  }
}

window.fetch = function(input, init = {}){
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
  if (url.origin === location.origin && url.pathname.includes('/api/')){
    if (typeof input !== 'string' && !(input instanceof URL)) init = {method: input.method, ...init};
    return handle(url, init);
  }
  return realFetch(input, init);
};

// Links to /api/... (the progress page's Download CSV) would leave the demo: answer them here and
// save what comes back as a file.
document.addEventListener('click', async e => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || !url.pathname.includes('/api/')) return;
  e.preventDefault();
  const res = await handle(url, {});
  if (!res.ok){ alert((await res.json().catch(() => ({}))).detail || `Request failed (${res.status})`); return; }
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await res.blob());
  link.download = m ? decodeURIComponent(m[1]) : (a.getAttribute('download') || 'download');
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}, true);

// ---------------------------------------------------------------- demo notes in the pages
const DEMO_ACCOUNTS = [['admin', 'admin123', 'Admin: everything, user management and work by user'],
  ['chief1', 'chief123', 'Chief editor: also reviews and completes words, progress'],
  ['editor1', 'editor123', 'Editor: edits, locks, hides, duplicates, takes words to the queue'],
  ['viewer1', 'viewer123', 'Viewer: browses, copies and exports completed words']];

function resetDemo(){
  if (!confirm('Reset the demo? Every change made in this browser is undone and you are logged out.')) return;
  store.remove(STATE_KEY); store.remove(REV_KEY); setSession(null);
  if (channel) channel.postMessage({kind: 'resync'});
  location.href = location.pathname.replace(/[^/]*$/, '');
}

function addDemoUi(){
  const css = document.createElement('style');
  css.textContent = `
    .demo-pill{display:inline-block;margin-left:6px;padding:0 6px;border-radius:8px;background:var(--accent-soft,#efe9df);
      color:var(--accent,#6b5b45);font-size:9px;letter-spacing:1px;text-transform:uppercase;vertical-align:middle;}
    header h1 small .demo-pill{margin-left:4px;}
    .demo-accounts{border-top:1px solid var(--line,#d8d4cb);margin-top:4px;padding-top:10px;font-size:12px;color:var(--muted,#8a8478);}
    .demo-accounts p{margin:0 0 6px;}
    .demo-accounts button{display:block;width:100%;text-align:left;margin:3px 0;padding:5px 8px;font-size:12px;
      background:var(--card,#fffdf9);border:1px solid var(--line,#d8d4cb);border-radius:4px;cursor:pointer;color:var(--ink,#2b2b28);}
    .demo-accounts button:hover{background:var(--accent-soft,#efe9df);}
    .demo-accounts b{font-weight:600;}
    .demo-accounts span{color:var(--muted,#8a8478);}
    #userMenu .demo-reset{color:var(--danger,#9a4b3f);}`;
  document.head.appendChild(css);

  const small = document.querySelector('header h1 small');
  if (small) small.insertAdjacentHTML('beforeend', '<span class="demo-pill" title="A demo with a small sample of the dictionary; changes stay in this browser">Demo</span>');

  const form = document.getElementById('loginForm');
  if (form){
    const box = document.createElement('div');
    box.className = 'demo-accounts';
    box.innerHTML = '<p>Demo with a small sample (a few pages of six books). Changes are saved in this browser only. '
      + 'Pick an account to log in:</p>'
      + DEMO_ACCOUNTS.map(([u, p, what]) => `<button type="button" data-u="${u}" data-p="${p}"><b>${u}</b> / ${p}<br><span>${what}</span></button>`).join('');
    box.addEventListener('click', e => {
      const b = e.target.closest('button[data-u]');
      if (!b) return;
      document.getElementById('loginUser').value = b.dataset.u;
      document.getElementById('loginPass').value = b.dataset.p;
      form.requestSubmit();
    });
    form.appendChild(box);
  }

  const menu = document.getElementById('userMenu');
  const logout = document.getElementById('logoutBtn');
  if (menu && logout){
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'demo-reset';
    b.textContent = 'Reset demo data';
    b.title = 'Undo every change made in this browser';
    b.addEventListener('click', resetDemo);
    menu.insertBefore(b, logout.nextSibling);
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addDemoUi);
else addDemoUi();
whenReady().catch(err => console.error('Demo data could not be loaded:', err));

// For tests in the browser console.
window.prakDemo = {toIast, fromIast, fold};
})();

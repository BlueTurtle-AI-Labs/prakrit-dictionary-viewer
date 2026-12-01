// Demo backend for GitHub Pages (built by build_demo.py): answers the frontend's /api/... calls in the
// browser, so the unchanged frontend runs without a server. It mirrors the rules and responses of api/*.py
// (roles, the 409 conflicts, optimistic concurrency, duplicate entry, the word list, users, progress,
// export) on a small sample (demo/data.json). Changes are saved in this browser's localStorage and are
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
  if (!state || state.version !== seed.built_at) state = {version: seed.built_at, rows: {users: {}, words: {}, occurrences: {}}};
  loadedRev = store.get(REV_KEY);

  const shift = Date.now() - Date.parse(seed.built_at);
  const users = seed.users.map(u => ({...u}));
  const words = fromTable(seed.words);
  const occs = fromTable(seed.occurrences);
  shiftTimes(users, shift); shiftTimes(words, shift); shiftTimes(occs, shift);

  const merge = (rows, changed) => {
    const m = new Map(rows.map(r => [r.id, r]));
    for (const r of Object.values(changed)) m.set(r.id, r);
    return m;
  };
  db = {
    users: merge(users, state.rows.users),
    words: merge(words, state.rows.words),
    occs: merge(occs, state.rows.occurrences),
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
  db.sorted = [...db.words.values()].sort((a, b) => cmp(a.word, b.word));
  db.pos = new Map(db.sorted.map((w, i) => [w.id, i]));
  db.byText = new Map(db.sorted.map(w => [w.word, w]));
  db.byWord = new Map();
  for (const o of db.occs.values()){
    if (!db.byWord.has(o.word_id)) db.byWord.set(o.word_id, []);
    db.byWord.get(o.word_id).push(o);
  }
  db.nextOcc = Math.max(...db.occs.keys()) + 1;
  db.nextWord = Math.max(...db.words.keys()) + 1;
  db.nextUser = Math.max(...db.users.keys()) + 1;
}

const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;   // code-point order, as the server's ORDER BY word (nearly)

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
  return {id: w.id, word: w.word, iast: w.iast, derivedfrom_iast: w.derivedfrom_iast, is_hidden: w.is_hidden,
    hidden_changed_at: w.hidden_changed_at, hidden_changed_by_name: userName(w.hidden_changed_by),
    is_complete: w.is_complete, completed_at: w.completed_at, completed_by_name: userName(w.completed_by)};
}

function wordDetail(w){
  const i = db.pos.get(w.id);
  let hidden = 0;
  for (const x of db.words.values()) if (x.is_hidden) hidden++;
  return {...wordRow(w), hidden_total: hidden, prev_id: db.sorted[i - 1]?.id ?? null,
    next_id: db.sorted[i + 1]?.id ?? null, total: db.words.size};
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

function occOrderKey(o){
  const b = db.books.get(o.book_id), l = db.lines.get(o.line_id);
  return [o.is_hidden ? 1 : 0, b.sort_order ?? Infinity, b.is_fallback ? 1 : 0, b.pdf_name, o.page_number,
    l.line_number, o.word_number_in_line];
}
function sortOccs(list){
  const keyed = list.map(o => [occOrderKey(o), o]);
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
  return {context: o.context, grammar: o.grammar, meaning: o.meaning, specification: o.specification,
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
    items: all.slice(offset, offset + limit).map(w => ({id: w.id, word: w.word, iast: w.iast,
      is_hidden: w.is_hidden, is_complete: w.is_complete}))};
});

route('GET', '/api/words/first', () => {
  currentUser();
  if (!db.sorted.length) throw new HttpError(404, 'No words');
  return wordDetail(db.sorted[0]);
});

route('GET', '/api/words/lookup', ({q}) => {
  currentUser();
  const w = db.byText.get(q.get('word') || '');
  if (!w) throw new HttpError(404, 'Word not found');
  return wordDetail(w);
});

route('GET', '/api/words/(\\d+)', ({m}) => { currentUser(); return wordDetail(getWord(m[1])); });

route('GET', '/api/words/(\\d+)/occurrences', ({m, q}) => {
  currentUser();
  const w = getWord(m[1]);
  const pageSize = Math.min(200, Math.max(1, Number(q.get('page_size') || 50)));
  const list = occsOf(w.id);
  const counts = {total: list.length, hidden: 0, unlocked: 0, missing: 0};
  for (const o of list){
    if (o.is_hidden){ counts.hidden++; continue; }
    if (!o.is_locked) counts.unlocked++;
    if (o.grammar == null || o.meaning == null || o.specification == null) counts.missing++;
  }
  const pages = Math.max(1, Math.ceil(counts.total / pageSize));
  const page = Math.min(Math.max(1, Number(q.get('page') || 1)), pages);
  const items = sortOccs(list).slice((page - 1) * pageSize, page * pageSize).map(occJson);
  return {...counts, visible: counts.total - counts.hidden, page, pages, page_size: pageSize, items};
});

function setHidden(kind, row, hidden, user){
  if (kind === 'word'){
    if (hidden && row.is_complete) throw new HttpError(409, 'A completed word cannot be hidden; reopen it first');
  } else {
    const w = db.words.get(row.word_id);
    if (w.is_hidden || w.is_complete) throw new HttpError(409, 'Occurrences of a hidden or completed word cannot be changed');
  }
  Object.assign(row, {is_hidden: hidden, hidden_changed_by: user.id, hidden_changed_at: nowIso()});
  save(kind === 'word' ? 'words' : 'occurrences', row);
  const result = {id: row.id, word_id: kind === 'word' ? row.id : row.word_id, is_hidden: hidden,
    hidden_changed_at: row.hidden_changed_at, hidden_changed_by_name: user.display_name};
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
const ENTRY_FIELDS = ['context', 'grammar', 'meaning', 'specification'];
const MAX_LEN = {context: 20000, grammar: 200, meaning: 5000, specification: 500};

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
  const next = Object.fromEntries(ENTRY_FIELDS.map(k => [k, normalize(body[k])]));
  if (o.context == null && next.context === normalize(db.lines.get(o.line_id).text)) next.context = null;
  if (ENTRY_FIELDS.every(k => next[k] === normalize(o[k]))) return {...entryState(o), changed: false};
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
  Object.assign(o, {is_locked: locked, locked_by: user.id, locked_at: nowIso(),
    context: o.context ?? (locked ? db.lines.get(o.line_id).text : null)});
  save('occurrences', o);
  publish({kind: 'occurrence_entry', action: 'lock', ...entryState(o), by_id: user.id});
  return {...entryState(o), changed: true};
});

route('PUT', '/api/words/(\\d+)/derived-from', ({m, body}) => {
  const user = requireRole('editor');
  const w = getWord(m[1]);
  const raw = String(body.derivedfrom_iast ?? '');
  if (raw.length > 500) throw new HttpError(422, 'derivedfrom_iast: at most 500 characters');
  if (w.is_complete) throw new HttpError(409, 'This word is marked complete; reopen it to change it');
  if (w.is_hidden) throw new HttpError(409, 'This word is hidden; unhide it to change it');
  const value = normalize(raw);
  const result = {id: w.id, derivedfrom_iast: value};
  if (w.derivedfrom_iast === value) return {...result, changed: false};
  w.derivedfrom_iast = value;
  save('words', w);
  publish({kind: 'word_derived', ...result, by_name: user.display_name, by_id: user.id});
  return {...result, changed: true};
});

route('PUT', '/api/words/(\\d+)/complete', ({m, body}) => {
  const user = requireRole('chief_editor');
  const w = getWord(m[1]);
  const complete = !!body.complete;
  if (complete){
    if (w.is_hidden) throw new HttpError(409, 'A hidden word cannot be completed; unhide it first');
    const vis = occsOf(w.id).filter(o => !o.is_hidden);
    const unlocked = vis.filter(o => !o.is_locked).length;
    const missing = vis.filter(o => o.grammar == null || o.meaning == null || o.specification == null).length;
    const problems = [];
    if (w.derivedfrom_iast == null) problems.push('The derived-from IAST is empty');
    if (unlocked) problems.push(`${unlocked} visible occurrence(s) are not locked`);
    if (missing) problems.push(`${missing} visible occurrence(s) are missing grammar, meaning or specification`);
    if (problems.length) throw new HttpError(409, problems.join('; ') + '; fix these before completing the word');
  }
  Object.assign(w, {is_complete: complete, completed_by: user.id, completed_at: nowIso()});
  save('words', w);
  const result = {id: w.id, is_complete: complete, completed_at: w.completed_at, completed_by_name: user.display_name};
  publish({kind: 'word_complete', ...result, by_id: user.id});
  return result;
});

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

function duplicatePlan(src, text){
  const visibleSrc = occsOf(src.id).filter(o => !o.is_hidden);
  const [word, problem] = headword(text);
  const plan = {word, iast: word && toIast(word), source_visible: visibleSrc.length, exists: false,
    target_id: null, target_occurrence_count: 0, to_add: 0, already_there: 0, problem};
  if (problem) return plan;
  if (word === src.word) return {...plan, problem: 'This is the word itself; change the headword'};
  if (!visibleSrc.length) return {...plan, problem: 'This word has no visible occurrences to copy'};
  const target = db.byText.get(word);
  if (!target) return {...plan, to_add: visibleSrc.length};
  const have = new Set(occsOf(target.id).map(o => o.line_id + ':' + o.word_number_in_line));
  const already = visibleSrc.filter(o => have.has(o.line_id + ':' + o.word_number_in_line)).length;
  const p = {...plan, to_add: visibleSrc.length - already, already_there: already, exists: true,
    target_id: target.id, target_occurrence_count: occCount(target.id)};
  if (target.is_complete) p.problem = `${word} is marked complete; reopen it before adding occurrences to it`;
  else if (target.is_hidden) p.problem = `${word} is hidden; unhide it before adding occurrences to it`;
  else if (!p.to_add) p.problem = `${word} already has all ${p.already_there} of these occurrences`;
  return p;
}

route('GET', '/api/words/(\\d+)/duplicate-preview', ({m, q}) => {
  currentUser();
  return duplicatePlan(getWord(m[1]), q.get('word') || '');
});

route('POST', '/api/words/(\\d+)/duplicate', ({m, body}) => {
  const user = requireRole('editor');
  const src = getWord(m[1]);
  const [word, problem] = headword(body.word);
  if (problem) throw new HttpError(422, problem);
  let target = db.byText.get(word), created = false;
  if (!target){
    // Checked before creating it (the server creates it and rolls back on a problem).
    const plan = duplicatePlan(src, word);
    if (plan.problem) throw new HttpError(409, plan.problem);
    const iast = toIast(word);
    target = {id: db.nextWord, word, iast, iast_ascii: fold(iast), derivedfrom_iast: null, is_hidden: false,
      hidden_changed_by: null, hidden_changed_at: null, is_complete: false, completed_by: null, completed_at: null};
    db.words.set(target.id, target);
    created = true;
    reindex();
  }
  const plan = duplicatePlan(src, word);
  if (plan.problem) throw new HttpError(409, plan.problem);
  const have = new Set(occsOf(target.id).map(o => o.line_id + ':' + o.word_number_in_line));
  const copies = [];
  const at = nowIso();
  for (const o of occsOf(src.id)){
    if (o.is_hidden || have.has(o.line_id + ':' + o.word_number_in_line)) continue;
    copies.push({...o, id: db.nextOcc + copies.length, word_id: target.id, is_hidden: false,
      hidden_changed_by: null, hidden_changed_at: null, edited_by: null, edited_at: null, is_locked: false,
      locked_by: null, locked_at: null, grammar: null, meaning: null,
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

// ---------------------------------------------------------------- export
const pad = n => String(n).padStart(2, '0');
const stamp = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const exportStamp = user => { const d = new Date(); return `${stamp(d)} ${pad(d.getHours())}:${pad(d.getMinutes())} by ${user.display_name}`; };

function occExportLines(list){
  const out = [];
  list.forEach((o, i) => {
    const j = occJson(o);
    out.push(`${i + 1}.`,
      `  OCR Location:  ${j.page_number}-${j.line_number}-${j.word_number_in_line}`,
      `  Book:          ${j.abbreviation} (${j.pdf_name})`,
      `  Dialect:       ${j.dialect || '-'}`,
      `  Context:       ${j.context || j.line_text}`,
      `  Specification: ${j.specification || '-'}`,
      `  Grammar:       ${j.grammar || '-'}`,
      `  Meaning:       ${j.meaning || '-'}`,
      '');
  });
  return out;
}
const visibleSorted = w => sortOccs(occsOf(w.id).filter(o => !o.is_hidden));

function textDownload(text, filename){
  return new Response(text, {status: 200, headers: {'Content-Type': 'text/plain; charset=utf-8',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`}});
}

route('GET', '/api/words/(\\d+)/export', ({m}) => {
  const user = currentUser();
  const w = getWord(m[1]);
  if (!w.is_complete) throw new HttpError(409, 'Only completed words can be exported; mark the word complete first');
  const rows = visibleSorted(w);
  const out = [`Word: ${w.word}`, `IAST: ${w.iast || '-'}`, `Derived from: ${w.derivedfrom_iast || '-'}`,
    `Occurrences exported: ${rows.length}`, `Exported: ${exportStamp(user)}`, '', ...occExportLines(rows)];
  return textDownload(out.join('\n'), `${w.word}_occurrences.txt`);
});

route('GET', '/api/export/completed', () => {
  const user = currentUser();
  const words = db.sorted.filter(w => w.is_complete);
  const per = words.map(w => [w, visibleSorted(w)]);
  const out = [`Completed words exported: ${words.length}`,
    `Occurrences exported: ${per.reduce((n, [, r]) => n + r.length, 0)}`, `Exported: ${exportStamp(user)}`, ''];
  for (const [w, rows] of per){
    out.push('='.repeat(60), `Word: ${w.word}`, `IAST: ${w.iast || '-'}`, `Derived from: ${w.derivedfrom_iast || '-'}`,
      `Occurrences: ${rows.length}`, '', ...occExportLines(rows));
  }
  return textDownload(out.join('\n'), `completed_words_${stamp(new Date())}.txt`);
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

// ---------------------------------------------------------------- users (admins)
const ROLES = Object.keys(ROLE_RANK);
const USERNAME_RE = /^[A-Za-z0-9._-]{2,40}$/;
const userJson = u => ({id: u.id, username: u.username, display_name: u.display_name, role: u.role,
  is_active: u.is_active, created_at: u.created_at, last_login_at: u.last_login_at});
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
  const u = {id: db.nextUser++, username, display_name: displayName(body.display_name), role: body.role,
    password: body.password, is_active: true, created_at: nowIso(), last_login_at: null};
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

function wordListItem(w){
  const list = occsOf(w.id);
  const review = db.reviews.get(w.word);
  const byCopy = list.length > 0 && list.every(o => o.copied_from != null);
  const item = {id: w.id, word: w.word, iast: w.iast, occ_count: list.length, is_hidden: w.is_hidden,
    hidden_changed_at: w.hidden_changed_at, hidden_changed_by_name: userName(w.hidden_changed_by),
    is_complete: w.is_complete, confidence: review ? review[0] : null, samples: (review && review[1]) || [],
    samples_from: 'review', added_by_copy: byCopy, copied_from_words: []};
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

route('GET', '/api/wordlist', ({q}) => {
  currentUser();
  let letter = q.get('letter') || '';
  let prefix = (q.get('prefix') || '').split(/\s+/).join('');
  if (prefix && hasLatin(prefix)) prefix = fromIast(prefix);
  const show = q.get('show') || 'all';
  if (!['all', 'included', 'hidden', 'completed', 'duplicated'].includes(show)) throw new HttpError(422, 'Unknown show filter');
  const pageSize = Math.min(500, Math.max(10, Number(q.get('page_size') || 50)));
  if (prefix){
    letter = letterOf(prefix);
    if (cpLen(prefix) === 1 && letter !== OTHER) prefix = '';
  } else if (letter !== OTHER && !LETTERS.has(letter)) throw new HttpError(422, 'Unknown letter');
  const inScope = prefix ? w => w.word.startsWith(prefix) : w => letterOf(w.word) === letter;
  const byCopy = w => { const list = occsOf(w.id); return list.length > 0 && list.every(o => o.copied_from != null); };
  const shown = {hidden: w => w.is_hidden, included: w => !w.is_hidden, completed: w => w.is_complete,
    duplicated: byCopy}[show] || (() => true);
  const all = db.sorted.filter(w => inScope(w) && shown(w));
  const pages = Math.max(1, Math.ceil(all.length / pageSize));
  const page = Math.min(Math.max(1, Number(q.get('page') || 1)), pages);
  return {letter, prefix, show, total: all.length, page, pages, page_size: pageSize,
    items: all.slice((page - 1) * pageSize, page * pageSize).map(wordListItem)};
});

route('GET', '/api/wordlist/locate', ({q}) => {
  currentUser();
  const w = getWord(q.get('word_id'));
  const pageSize = Math.min(500, Math.max(10, Number(q.get('page_size') || 50)));
  const letter = letterOf(w.word);
  const before = db.sorted.filter(x => letterOf(x.word) === letter && x.word < w.word).length;
  return {word_id: w.id, word: w.word, letter, page: Math.floor(before / pageSize) + 1};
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
    const out = r.fn({m: path.match(r.re), q: url.searchParams, body: body || {}});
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

// ---------------------------------------------------------------- demo notes in the pages
const DEMO_ACCOUNTS = [['admin', 'admin123', 'Admin: everything, and user management'],
  ['chief1', 'chief123', 'Chief editor: also completes words and sees progress'],
  ['editor1', 'editor123', 'Editor: edits, locks, hides and duplicates'],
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

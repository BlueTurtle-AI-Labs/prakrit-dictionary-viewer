// Guarded: if pdf.js ever fails to load, the rest of the app must still work (only the PDF viewer can't).
if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdfjs/pdf.worker.min.js";

/* The page is served by the API (same origin), so every call below is a relative /api/... URL and
 * the login session cookie is sent automatically. Words, occurrences, line context and PDFs all come
 * from the server; nothing is loaded from local files. */

// ================= state =================
let me = null;              // {id, username, display_name, role} once logged in
let canEdit = false;        // editor and up: edit, lock, hide/unhide
let canComplete = false;    // chief_editor and up: complete/reopen words
const ROLE_RANK = {viewer: 1, editor: 2, chief_editor: 3, admin: 4};   // same as api/auth.py
let currentWord = null;     // word detail from the API (id, word, total, hidden_total, prev_id, next_id, is_hidden, ...)
let occs = [];              // the shown page of currentWord's occurrences, visible first (server order)
let occInfo = null;         // counts over all its occurrences (total, visible, hidden, unlocked, missing) + page, pages
let currentOccId = null;    // id of the occurrence shown in the PDF pane
// The occurrence entry being edited, if any: {occId, draft: {context, grammar, meaning, specification},
// baseEditedAt (edited_at when editing began)}.
let contextEdit = null;
let wordLoadToken = 0;      // guards against out-of-order responses when navigating quickly
let pdfToken = 0;           // same, for PDF loading/rendering

// pdf_name -> { pdfDoc, numPages }
const pdfDocs = new Map();
let currentBook = null;     // pdf_name currently shown in viewer
let currentPage = 1;

// The boxes to draw on the currently rendered page, if any:
// {bookName (pdf_name), pageNum, bbox:{x1,y1,x2,y2,angle} normalized 0-1, lineBbox}
let activeHighlight = null;
let highlightEnabled = true;      // word box
let lineHighlightEnabled = true;  // line box

// "View Page Text" mode: the pane shows the page's OCR lines as selectable text instead of the image.
let textMode = false;
let textScale = 1;   // page text font size, 1 = 16px; the zoom buttons change it in this mode
const pageLinesCache = new Map();  // `${pdf_name}#${page}` -> [{line_number, text}]
let pageTextToken = 0;

// ================= pdf viewer state =================
let renderScale = 1.4;
let pendingScale = 1.4;
let displayScale = 1;
let renderTask = null;
let renderSeq = 0;
let panX = 0;
let panY = 0;
let pdfSurface = null;
let zoomCommitTimeout = null;

// ================= elements =================
const el = id => document.getElementById(id);
const jumpBox = el('jumpBox');
const jumpList = el('jumpList');
const statusEl = el('status');
const userLabel = el('userLabel');
const logoutBtn = el('logoutBtn');
const userMenu = el('userMenu');
const entryWrap = el('entryWrap');
const bookTag = el('bookTag');
const highlightToggle = el('highlightToggle');
const lineHighlightToggle = el('lineHighlightToggle');
const prevPageBtn = el('prevPageBtn');
const nextPageBtn = el('nextPageBtn');
const pageInput = el('pageInput');
const totalPagesLabel = el('totalPages');
const zoomInBtn = el('zoomInBtn');
const zoomOutBtn = el('zoomOutBtn');
const zoomResetBtn = el('zoomResetBtn');
const zoomLabel = el('zoomLabel');
const pdfViewport = el('pdfViewport');
const pageTextBtn = el('pageTextBtn');
const pageTextEl = el('pageText');
const loginOverlay = el('loginOverlay');
const loginForm = el('loginForm');
const loginError = el('loginError');

const EYE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const TICK_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3 6-6.5"/></svg>';
const TICK_FILLED_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="currentColor"/><path d="M7.5 12.5l3 3 6-6.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PENCIL_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
const LOCK_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const UNLOCK_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.75-1.4"/></svg>';
const DUPLICATE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/><path d="M14.5 11.5v6M11.5 14.5h6"/></svg>';
const EYE_OFF_ICON ='<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.9 10.9 0 0 1 12 19c-7 0-11-7-11-7a19.8 19.8 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.9 10.9 0 0 1 12 5c7 0 11 7 11 7a19.9 19.9 0 0 1-3.17 4.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

function updateStatus(msg, isError){
  statusEl.textContent = msg;
  statusEl.style.color = isError ? 'var(--danger)' : 'var(--muted)';
}

function escapeHtml(s){
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function formatWhen(iso){
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'});
}

function hiddenNote(by, at){
  const when = formatWhen(at);
  return `Hidden by ${escapeHtml(by || 'unknown')}${when ? ' · ' + escapeHtml(when) : ''}`;
}

// ================= API / auth =================
class AuthError extends Error {}

async function api(path, opts = {}){
  const init = {credentials: 'same-origin', ...opts};
  if (opts.body !== undefined) init.headers = {'Content-Type': 'application/json'};
  const res = await fetch(path, init);
  if (res.status === 401){
    showLogin();
    throw new AuthError('Please log in');
  }
  if (!res.ok){
    let detail = res.statusText;
    try { detail = (await res.json()).detail || detail; } catch(e){}
    throw new Error(detail);
  }
  return res;
}
const apiJson = async (path, opts) => (await api(path, opts)).json();

function showLogin(){
  stopLiveUpdates();
  me = null;
  canEdit = false;
  canComplete = false;
  currentWord = null;
  occs = [];
  occInfo = null;
  currentOccId = null;
  contextEdit = null;
  closeDuplicate();
  currentBook = null;
  pdfDocs.clear();
  userLabel.textContent = '';
  el('exportAllBtn').hidden = true;
  el('progressLink').hidden = true;
  el('usersLink').hidden = true;
  setUserMenu(false);
  entryWrap.innerHTML = '<div class="placeholder">Please log in</div>';
  showPdfPlaceholder('Please log in');
  loginError.textContent = '';
  loginOverlay.hidden = false;
  el('loginUser').focus();
}

loginForm.addEventListener('submit', async e => {
  e.preventDefault();
  loginError.textContent = '';
  try {
    const res = await fetch('/api/login', {
      method: 'POST', credentials: 'same-origin',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({username: el('loginUser').value, password: el('loginPass').value}),
    });
    if (!res.ok){
      loginError.textContent = res.status === 401 ? 'Invalid username or password' : 'Login failed (' + res.status + ')';
      return;
    }
    loginForm.reset();
    onLoggedIn(await res.json());
  } catch(err){
    loginError.textContent = 'Could not reach the server';
  }
});

function setUserMenu(open){
  userMenu.hidden = !open;
  userLabel.setAttribute('aria-expanded', String(open));
}
userLabel.addEventListener('click', e => { e.stopPropagation(); setUserMenu(userMenu.hidden); });
document.addEventListener('click', e => { if (!userMenu.contains(e.target)) setUserMenu(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') setUserMenu(false); });

logoutBtn.addEventListener('click', async () => {
  setUserMenu(false);
  try { await fetch('/api/logout', {method: 'POST', credentials: 'same-origin'}); } catch(e){}
  showLogin();
});

function onLoggedIn(user){
  me = user;
  canEdit = (ROLE_RANK[user.role] || 0) >= ROLE_RANK.editor;
  canComplete = (ROLE_RANK[user.role] || 0) >= ROLE_RANK.chief_editor;
  userLabel.textContent = `${user.display_name} (${user.role.replace('_', ' ')})`;
  el('exportAllBtn').hidden = false;
  el('progressLink').hidden = !canComplete;   // the progress page is for chief editors and admins
  el('usersLink').hidden = (ROLE_RANK[user.role] || 0) < ROLE_RANK.admin;
  loginOverlay.hidden = true;
  updateStatus('');
  startLiveUpdates();
  // Reopen the entry named in the URL (?entry=<headword>), so a refresh or a shared link lands on the same word.
  const entry = entryFromUrl();
  const first = () => apiJson('/api/words/first');
  if (!entry) openWord(first);
  else
    openWord(() => apiJson(`/api/words/lookup?word=${encodeURIComponent(entry)}`).catch(err => {
      if (err.message !== 'Word not found') throw err;
      updateStatus(`Entry ${entry} does not exist, showing the first entry`, true);
      return first();
    }));
}

// ================= URL (?entry=<word>) =================
// The URL names the headword, not its position: positions shift whenever a word is added.
function entryFromUrl(){
  return (new URLSearchParams(location.search).get('entry') || '').trim() || null;
}

function setEntryInUrl(word){
  const url = new URL(location.href);
  url.searchParams.set('entry', word);
  // replaceState, not pushState: moving between words shouldn't fill up the browser's Back history.
  history.replaceState(null, '', url);
}

async function init(){
  try {
    onLoggedIn(await apiJson('/api/me'));
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Could not reach the server: ' + err.message, true);
  }
}

// ================= word list (jump box, server-side search) =================
// A native <datalist> caps the suggestions, and the full word list is too big to hold in the
// browser, so this is a custom scrollable list that asks the server for the next page of
// (substring-matching) words as you scroll. Typing Latin letters searches the IAST instead,
// ignoring diacritics ("bharatiya" finds भारतीय).
const JUMP_PAGE = 200;
let jumpItems = [];     // words loaded so far for the current query
let jumpTotal = 0;      // total matches on the server (capped, see jumpCapped)
let jumpCapped = false; // more than jumpTotal matches: the server stops counting at 10,000
let jumpTooShort = 0;   // set when an IAST search is shorter than the server's minimum
let jumpPrefixOnly = false;   // a 1-2 letter Devanagari search lists the words that start with it
let jumpActive = -1;    // keyboard-highlighted row
let jumpQuery = '';
let jumpSeq = 0;
let jumpLoading = false;
let jumpTimer = null;

function closeJumpList(){
  jumpList.hidden = true;
  jumpActive = -1;
}

function jumpItemHtml(w, i){
  return `<div class="jump-item${w.is_hidden ? ' is-hidden' : ''}${w.is_complete ? ' is-complete' : ''}" data-i="${i}">`
    + `<span class="jump-word">${escapeHtml(w.word)}</span><span class="jump-iast">${escapeHtml(w.iast || '')}</span></div>`;
}

function renderJumpList(){
  if (jumpTooShort){
    jumpList.innerHTML = `<div class="jump-empty">Type at least ${jumpTooShort} letters to search by IAST</div>`;
  } else if (jumpTotal === 0){
    jumpList.innerHTML = '<div class="jump-empty">No matching words</div>';
  } else {
    jumpList.innerHTML =
      `<div class="jump-count">${jumpTotal.toLocaleString()}${jumpCapped ? '+' : ''} word${jumpTotal === 1 ? '' : 's'}`
      + (jumpPrefixOnly ? ' starting with this (type 3+ letters to search inside words)' : '') + '</div>' +
      jumpItems.map(jumpItemHtml).join('');
  }
  jumpList.hidden = false;
}

async function fetchJumpPage(reset){
  if (!me || jumpLoading && !reset) return;
  const seq = reset ? ++jumpSeq : jumpSeq;
  const offset = reset ? 0 : jumpItems.length;
  jumpLoading = true;
  try {
    const data = await apiJson(`/api/words?q=${encodeURIComponent(jumpQuery)}&mode=substring&limit=${JUMP_PAGE}&offset=${offset}`);
    if (seq !== jumpSeq) return;   // a newer query superseded this one
    jumpTotal = data.total;
    jumpCapped = !!data.total_capped;
    jumpTooShort = data.too_short || 0;
    jumpPrefixOnly = !!data.prefix_only;
    if (reset){
      jumpItems = data.items;
      jumpActive = -1;
      renderJumpList();
      jumpList.scrollTop = 0;
    } else {
      const start = jumpItems.length;
      jumpItems = jumpItems.concat(data.items);
      jumpList.insertAdjacentHTML('beforeend', data.items.map((w, k) => jumpItemHtml(w, start + k)).join(''));
    }
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Word search failed: ' + err.message, true);
  } finally {
    if (seq === jumpSeq) jumpLoading = false;
  }
}

function refreshJumpList(){
  jumpQuery = jumpBox.value.trim();
  fetchJumpPage(true);
}

async function jumpToWord(w){
  closeJumpList();
  jumpBox.value = '';
  openWord(() => apiJson(`/api/words/${w.id}`));
}

function setJumpActive(i){
  const items = jumpList.querySelectorAll('.jump-item');
  if (jumpActive >= 0 && items[jumpActive]) items[jumpActive].classList.remove('active');
  jumpActive = i;
  const it = items[i];
  if (it){ it.classList.add('active'); it.scrollIntoView({block: 'nearest'}); }
}

jumpBox.addEventListener('focus', refreshJumpList);
jumpBox.addEventListener('input', () => {
  clearTimeout(jumpTimer);
  jumpTimer = setTimeout(refreshJumpList, 200);
});
jumpBox.addEventListener('keydown', async e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp'){
    if (jumpList.hidden) refreshJumpList();
    e.preventDefault();
    const n = jumpList.querySelectorAll('.jump-item').length;
    if (!n) return;
    let i = jumpActive + (e.key === 'ArrowDown' ? 1 : -1);
    i = Math.max(0, Math.min(n - 1, i));
    if (i >= n - 5 && jumpItems.length < jumpTotal) fetchJumpPage(false);
    setJumpActive(i);
  } else if (e.key === 'Enter'){
    e.preventDefault();
    clearTimeout(jumpTimer);
    const typed = jumpBox.value.trim();
    if (jumpActive >= 0 && jumpItems[jumpActive]) return jumpToWord(jumpItems[jumpActive]);
    if (!typed) return;
    try {
      const exact = await apiJson(`/api/words?q=${encodeURIComponent(typed)}&mode=exact&limit=1`);
      if (exact.items.length) return jumpToWord(exact.items[0]);
      const any = await apiJson(`/api/words?q=${encodeURIComponent(typed)}&mode=substring&limit=2`);
      if (any.total === 1) return jumpToWord(any.items[0]);
      updateStatus(`"${typed}" not found in dictionary`, true);
    } catch(err){
      if (!(err instanceof AuthError)) updateStatus(err.message, true);
    }
  } else if (e.key === 'Escape'){
    closeJumpList();
    jumpBox.blur();
  }
});
jumpList.addEventListener('scroll', () => {
  if (jumpItems.length < jumpTotal &&
      jumpList.scrollTop + jumpList.clientHeight >= jumpList.scrollHeight - 100){
    fetchJumpPage(false);
  }
});
// mousedown (not click) so it fires before the input's blur closes the list
jumpList.addEventListener('mousedown', e => {
  e.preventDefault();
  const item = e.target.closest('.jump-item');
  if (item) jumpToWord(jumpItems[+item.dataset.i]);
});
document.addEventListener('mousedown', e => {
  if (e.target !== jumpBox && !jumpList.contains(e.target)) closeJumpList();
});

// ================= opening a word =================
// `fetchDetail` returns the word detail (GET /api/words/...). Responses that arrive after a newer
// navigation has started are dropped.
async function openWord(fetchDetail){
  if (hasUnsavedContextEdit() && !confirm('Discard your unsaved edit?')) return;
  const token = ++wordLoadToken;
  try {
    const detail = await fetchDetail();
    const data = await fetchOccPage(detail.id, 1);
    if (token !== wordLoadToken) return;
    currentWord = detail;
    setOccPage(data);
    currentOccId = null;
    contextEdit = null;
    renderWord();
  } catch(err){
    if (!(err instanceof AuthError) && token === wordLoadToken){
      updateStatus(err.message, true);
    }
  }
}

// ================= occurrence pages =================
// Words can have 100k+ occurrences, so the list is fetched a page (50) at a time. Visible occurrences
// come first, so the hidden ones fill the last pages. The counts that the heading, the complete
// button and duplicate entry need come with every page, computed over all the occurrences.
const fetchOccPage = (wordId, page) => apiJson(`/api/words/${wordId}/occurrences?page=${page}`);

function setOccPage(data){
  occInfo = data;
  occs = data.items;
}

// Keeps occInfo's unlocked/missing counts right when one occurrence on the page changes in place.
function occFlags(o){
  return {unlocked: !o.is_hidden && !o.is_locked,
          missing: !o.is_hidden && (o.grammar == null || o.meaning == null || o.specification == null)};
}

let occPageToken = 0;
async function goToOccPage(page){
  if (!currentWord || !occInfo) return;
  page = Math.min(occInfo.pages, Math.max(1, page));
  if (page === occInfo.page) return;
  if (hasUnsavedContextEdit() && !confirm('Discard your unsaved edit?')) return;
  const wordId = currentWord.id, token = ++occPageToken;
  try {
    const data = await fetchOccPage(wordId, page);
    if (token !== occPageToken || !currentWord || currentWord.id !== wordId) return;
    setOccPage(data);
    contextEdit = null;
    renderOccList();
    updateWordCompleteUI();
    // From the bottom pager, bring the top pager back into view (the start of the new page); from the
    // top pager it is already visible, so nothing moves.
    el('occPagerTop')?.scrollIntoView({block: 'nearest'});
    const first = occs.find(o => !o.is_hidden);
    if (first) selectOccurrence(first);
    else clearPdfSelection('All occurrences on this page are hidden.');
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Could not load the occurrences: ' + err.message, true);
  }
}

function renderOccPager(target){
  if (!target) return;
  if (!occInfo || occInfo.pages <= 1){ target.innerHTML = ''; target.hidden = true; return; }
  const {page, pages, page_size: size, total} = occInfo;
  const from = (page - 1) * size + 1, to = Math.min(total, page * size);
  target.hidden = false;
  target.innerHTML = `
    <button type="button" data-go="1" ${page <= 1 ? 'disabled' : ''} title="First page">⏮</button>
    <button type="button" data-go="${page - 1}" ${page <= 1 ? 'disabled' : ''}>◀ Previous</button>
    <span class="occ-pager-info">Page <input type="number" class="occ-page-input" min="1" max="${pages}" value="${page}"
      aria-label="Page"> of ${pages.toLocaleString()} · ${from.toLocaleString()}–${to.toLocaleString()} of ${total.toLocaleString()}</span>
    <button type="button" data-go="${page + 1}" ${page >= pages ? 'disabled' : ''}>Next ▶</button>
    <button type="button" data-go="${pages}" ${page >= pages ? 'disabled' : ''} title="Last page (hidden occurrences are at the end)">⏭</button>`;
  target.querySelectorAll('button[data-go]').forEach(b => b.addEventListener('click', () => goToOccPage(+b.dataset.go)));
  target.querySelector('.occ-page-input').addEventListener('change', e => {
    const v = parseInt(e.target.value, 10);
    if (isNaN(v)) e.target.value = page;
    else goToOccPage(v);
  });
}

const goToWordId = id => openWord(() => apiJson(`/api/words/${id}`));

// ================= entry rendering =================
function renderWord(){
  if (!currentWord) return;
  const w = currentWord;
  setEntryInUrl(w.word);
  entryWrap.innerHTML = '';
  const card = document.createElement('div');
  card.className = 'word-card' + (w.is_hidden ? ' word-hidden' : '');
  card.innerHTML = `
    <button id="completeWordBtn" class="eye-btn complete-word-btn"></button>
    <button id="duplicateWordBtn" class="eye-btn duplicate-word-btn"></button>
    <button id="hideWordBtn" class="eye-btn hide-word-btn"></button>
    <div class="word-index"></div>
    <div class="word-display">${escapeHtml(w.word)}</div>
    <div class="word-iast-row">
      <span class="word-iast">${escapeHtml(w.iast || '')}</span>
      <span class="derived-sign" title="derived from">&lt;</span>
      <input id="derivedInput" class="derived-input" maxlength="500" spellcheck="false" autocomplete="off"
             placeholder="Sanskrit, in IAST" aria-label="Derived from (Sanskrit, IAST)">
    </div>
    <div class="hidden-note word-hidden-note"></div>
    <div class="complete-note word-complete-note"></div>
    <div class="word-nav">
      <button id="prevWordBtn" ${w.prev_id == null ? 'disabled' : ''}>◀ Previous</button>
      <button id="nextWordBtn" ${w.next_id == null ? 'disabled' : ''}>Next ▶</button>
    </div>
    <div class="occ-section">
      <div class="occ-heading">
        <span id="occHeadingText"></span>
        <span class="occ-actions">
          <button id="copyBtn" class="export-btn" title="Copy the visible occurrences of this word to the clipboard">Copy</button>
          <button id="exportBtn" class="export-btn" title="Download the visible occurrences of this word as a text file">Export</button>
        </span>
      </div>
      <div id="occPagerTop" class="occ-pager" hidden></div>
      <div id="occList"></div>
      <div id="occPagerBottom" class="occ-pager" hidden></div>
    </div>
  `;
  entryWrap.appendChild(card);
  updateWordIndex();
  updateWordCompleteUI();

  card.querySelector('#prevWordBtn').addEventListener('click', () => goToWordId(w.prev_id));
  card.querySelector('#nextWordBtn').addEventListener('click', () => goToWordId(w.next_id));
  card.querySelector('#hideWordBtn').addEventListener('click', toggleWordHidden);
  card.querySelector('#completeWordBtn').addEventListener('click', toggleWordComplete);
  card.querySelector('#duplicateWordBtn').addEventListener('click', openDuplicate);
  card.querySelector('#exportBtn').addEventListener('click', exportCurrentWord);
  card.querySelector('#copyBtn').addEventListener('click', copyCurrentWord);
  wireDerivedInput(card.querySelector('#derivedInput'));

  updateWordHiddenUI();
  renderOccList();
  const first = occs.find(o => !o.is_hidden);
  if (first){
    selectOccurrence(first);
  } else {
    clearPdfSelection(occInfo.total ? 'All occurrences of this entry are hidden.' : 'This entry has no recorded occurrences.');
  }
  jumpBox.value = '';
}

// lockedReason: when set, the button is disabled and shows this as its tooltip.
function setEyeButton(btn, hidden, noun, lockedReason){
  btn.innerHTML = hidden ? EYE_OFF_ICON : EYE_ICON;
  btn.disabled = !canEdit || !!lockedReason;
  btn.title = !canEdit
    ? (hidden ? `This ${noun} is hidden` : `This ${noun} is visible`) + ' (your role cannot change this)'
    : lockedReason ? lockedReason
    : (hidden ? `Hidden — click to show this ${noun} again` : `Click to hide this ${noun}`);
  btn.classList.toggle('is-off', hidden);
}

function updateWordIndex(){
  const w = currentWord;
  const idx = document.querySelector('.word-index');
  if (!w || !idx) return;
  const hidden = w.hidden_total ?? 0;   // undefined if the API predates hidden_total
  idx.textContent = `${(w.total - hidden).toLocaleString()} entries (+ ${hidden.toLocaleString()} hidden)`;
}

// Hiding/unhiding any word changes the totals, so re-read them from the server.
async function refreshWordCounts(){
  const w = currentWord;
  if (!w) return;
  const fresh = await apiJson(`/api/words/${w.id}`);
  if (currentWord !== w) return;
  w.total = fresh.total;
  w.hidden_total = fresh.hidden_total;
  // A word created next to this one (duplicate entry) changes the neighbours too.
  w.prev_id = fresh.prev_id;
  w.next_id = fresh.next_id;
  const prevBtn = el('prevWordBtn'), nextBtn = el('nextWordBtn');
  if (prevBtn) prevBtn.disabled = w.prev_id == null;
  if (nextBtn) nextBtn.disabled = w.next_id == null;
  updateWordIndex();
}

function completeNote(by, at){
  const when = formatWhen(at);
  return `Completed by ${escapeHtml(by || 'unknown')}${when ? ' · ' + escapeHtml(when) : ''}`;
}

// Occurrences of a hidden or completed word are frozen.
function occLockReason(){
  if (!currentWord) return '';
  if (currentWord.is_complete) return 'This word is marked complete; reopen it to change its occurrences';
  if (currentWord.is_hidden) return 'This word is hidden; unhide it to change its occurrences';
  return '';
}

// A completed word cannot be hidden.
function hideWordLockReason(){
  const w = currentWord;
  return w && w.is_complete && !w.is_hidden ? 'This word is marked complete; reopen it before hiding it' : '';
}

function updateOccLocks(){
  const reason = occLockReason();
  document.querySelectorAll('#occList .occ-row').forEach(row => {
    const occ = occs.find(o => String(o.id) === row.dataset.id);
    if (!occ) return;
    setEyeButton(row.querySelector('.occ-eye'), occ.is_hidden, 'occurrence', reason);
    setContextButtons(row, occ);
  });
}

// Why this occurrence's context/grammar/meaning can't be edited or (un)locked right now, if anything.
function contextFrozenReason(occ){
  const reason = occLockReason();
  if (reason) return reason;
  return occ.is_hidden ? 'This occurrence is hidden; unhide it to change it' : '';
}

function setContextButtons(row, occ){
  const editBtn = row.querySelector('.occ-edit');
  const lockBtn = row.querySelector('.occ-lock');
  if (!editBtn || !lockBtn) return;
  const frozen = contextFrozenReason(occ);
  const editing = contextEdit && contextEdit.occId === occ.id;
  const noRole = ' (your role cannot change this)';

  editBtn.innerHTML = PENCIL_ICON;
  editBtn.disabled = !canEdit || !!frozen || occ.is_locked || editing;
  editBtn.title = !canEdit ? 'Edit context, grammar, meaning and specification' + noRole
    : frozen || (occ.is_locked ? 'Locked; unlock it to edit'
    : editing ? 'Editing below' : 'Edit the context (paste the relevant text from "View Page Text"), grammar, meaning and specification');

  lockBtn.innerHTML = occ.is_locked ? LOCK_ICON : UNLOCK_ICON;
  lockBtn.classList.toggle('is-on', !!occ.is_locked);
  lockBtn.disabled = !canEdit || !!frozen || editing;
  lockBtn.title = !canEdit ? (occ.is_locked ? 'Locked' : 'Not locked') + noRole
    : frozen || (editing ? 'Save or cancel the edit first'
    : occ.is_locked ? 'Locked — click to unlock this occurrence for editing'
    : 'Click to lock the context, grammar, meaning and specification' + (occ.context == null ? ' (accepts the OCR line as the context)' : ''));
}

// A word can only be completed once it has its derived-from IAST and every visible occurrence is
// locked and has grammar, meaning and specification (counted over all pages, by the server).
function completionBlockers(){
  return {noDerived: !currentWord || currentWord.derivedfrom_iast == null,
          unlocked: occInfo ? occInfo.unlocked : 0,
          missing: occInfo ? occInfo.missing : 0};
}

function updateWordCompleteUI(){
  const card = entryWrap.querySelector('.word-card');
  if (!card || !currentWord) return;
  const w = currentWord;
  card.classList.toggle('word-complete', !!w.is_complete);
  const btn = card.querySelector('#completeWordBtn');
  btn.innerHTML = w.is_complete ? TICK_FILLED_ICON : TICK_ICON;
  const hiddenLock = w.is_hidden && !w.is_complete;
  const {noDerived, unlocked, missing} = w.is_complete ? {} : completionBlockers();
  const blockers = [noDerived && 'The derived-from IAST is empty',
                    unlocked && `${unlocked} visible occurrence${unlocked === 1 ? ' is' : 's are'} not locked`,
                    missing && `${missing} visible occurrence${missing === 1 ? ' is' : 's are'} missing grammar, meaning or specification`]
    .filter(Boolean).join('; ');
  btn.disabled = !canComplete || hiddenLock || !!blockers;
  btn.title = !canComplete
    ? (w.is_complete ? 'This word is marked complete' : 'This word is not yet complete') + ' (only a chief editor or admin can complete or reopen words)'
    : hiddenLock ? 'This word is hidden; unhide it before marking it complete'
    : blockers ? `${blockers}. Fix this before marking the word complete`
    : (w.is_complete ? 'Marked complete — click to reopen this word' : 'Click to mark this word as complete (all its occurrences are done)');
  btn.classList.toggle('is-on', !!w.is_complete);
  card.querySelector('.word-complete-note').innerHTML = w.is_complete ? completeNote(w.completed_by_name, w.completed_at) : '';
  setEyeButton(card.querySelector('#hideWordBtn'), w.is_hidden, 'word', hideWordLockReason());
  updateDuplicateButton();
  updateExportButtons();
  updateOccLocks();
  updateDerivedUI();
}

function applyWordComplete(id, change){
  jumpItems.forEach((w, i) => {
    if (w.id !== id) return;
    w.is_complete = change.is_complete;
    const row = jumpList.querySelector(`.jump-item[data-i="${i}"]`);
    if (row) row.classList.toggle('is-complete', change.is_complete);
  });
  if (!currentWord || currentWord.id !== id) return false;
  currentWord.is_complete = change.is_complete;
  currentWord.completed_by_name = change.completed_by_name;
  currentWord.completed_at = change.completed_at;
  updateWordCompleteUI();
  return true;
}

async function toggleWordComplete(){
  if (!canComplete || !currentWord) return;
  if (!currentWord.is_complete){
    const {noDerived, unlocked, missing} = completionBlockers();
    if (currentWord.is_hidden || noDerived || unlocked || missing) return;
  }
  const w = currentWord;
  try {
    const r = await apiJson(`/api/words/${w.id}/complete`, {method: 'PUT', body: JSON.stringify({complete: !w.is_complete})});
    applyWordComplete(w.id, r);
    updateStatus(r.is_complete ? `Marked "${w.word}" as complete` : `Reopened "${w.word}"`);
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Could not update word: ' + err.message, true);
  }
}

// ================= derived from (Sanskrit, IAST) =================
// The box next to the word's IAST ("bhāratīya < bhāratīya"). Editors type the Sanskrit word it
// derives from; it is saved when the box loses focus or on Enter, only if it changed. Esc reverts.
// Same freeze as the occurrences: not while the word is hidden or completed.
const collapseSpaces = s => (s || '').split(/\s+/).filter(Boolean).join(' ');

function derivedLockReason(){
  const w = currentWord;
  if (!w) return '';
  if (w.is_complete) return 'This word is marked complete; reopen it to change what it derives from';
  if (w.is_hidden) return 'This word is hidden; unhide it to change what it derives from';
  return '';
}

function updateDerivedUI(){
  const input = el('derivedInput');
  if (!input || !currentWord) return;
  const reason = derivedLockReason();
  input.readOnly = !canEdit || !!reason;   // read-only rather than disabled, so the text can be copied
  input.placeholder = input.readOnly ? '—' : 'Sanskrit, in IAST';
  input.title = !canEdit ? 'Derived from (your role cannot change this)'
    : reason || 'Derived from: the Sanskrit word, in IAST. Enter saves, Esc reverts';
  // Never overwrite what someone is typing; the stored value is applied once the box loses focus.
  if (document.activeElement !== input) input.value = currentWord.derivedfrom_iast ?? '';
}

function wireDerivedInput(input){
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter'){ e.preventDefault(); input.blur(); }
    if (e.key === 'Escape'){ e.preventDefault(); input.value = currentWord.derivedfrom_iast ?? ''; input.blur(); }
  });
  input.addEventListener('blur', saveDerived);
}

async function saveDerived(){
  const input = el('derivedInput');
  const w = currentWord;
  if (!input || !w) return;
  const value = collapseSpaces(input.value);
  if (input.readOnly || value === (w.derivedfrom_iast ?? '')){ updateDerivedUI(); return; }
  try {
    const r = await apiJson(`/api/words/${w.id}/derived-from`, {method: 'PUT', body: JSON.stringify({derivedfrom_iast: value})});
    applyWordDerived(w.id, r.derivedfrom_iast);
    updateStatus(r.derivedfrom_iast ? `Saved: ${w.iast || w.word} < ${r.derivedfrom_iast}` : 'Derived-from IAST cleared');
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Could not save the derived-from IAST: ' + err.message, true);
    updateDerivedUI();
  }
}

function applyWordDerived(id, value){
  if (!currentWord || currentWord.id !== id) return false;
  currentWord.derivedfrom_iast = value;
  updateWordCompleteUI();   // completing needs it; also refreshes the box
  return true;
}

// ================= duplicate entry (copy the occurrences to another headword) =================
// For a compound like सूर्यचन्द्र that also attests its member चन्द्र: the overlay copies the word's
// visible occurrences to the headword typed in (Devanagari, or IAST converted by the server). The
// word is created if it doesn't exist; if it does, only the places it doesn't have yet are added.
// While typing, the server's preview says what saving would do, or why it can't.
const dupOverlay = el('dupOverlay');
const dupInput = el('dupInput');
const dupPreviewEl = el('dupPreview');
const dupSaveBtn = el('dupSave');
let dupSource = null;    // the word being duplicated (currentWord when the overlay opened)
let dupPlan = null;      // the last preview, for the text in dupInput
let dupSeq = 0;
let dupTimer = null;

function updateDuplicateButton(){
  const btn = el('duplicateWordBtn');
  if (!btn || !currentWord) return;
  const visible = occInfo ? occInfo.visible : 0;
  btn.innerHTML = DUPLICATE_ICON;
  btn.disabled = !canEdit || !visible;
  btn.title = !canEdit ? 'Duplicate this entry under another headword (your role cannot do this)'
    : !visible ? 'This word has no visible occurrences to duplicate'
    : 'Duplicate this entry: copy its visible occurrences to another headword (e.g. a member of this compound)';
}

function openDuplicate(){
  if (!canEdit || !currentWord) return;
  dupSource = currentWord;
  const visible = occInfo ? occInfo.visible : 0;
  el('dupIntro').innerHTML = `Copies the ${visible.toLocaleString()} visible occurrence${visible === 1 ? '' : 's'} of `
    + `<span class="dup-word">${escapeHtml(dupSource.word)}</span>${dupSource.iast ? ` (<i>${escapeHtml(dupSource.iast)}</i>)` : ''}`
    + ' to the headword below. A new headword is added to the dictionary in its alphabetical place.';
  dupInput.value = dupSource.word;
  dupPlan = null;
  dupSaveBtn.disabled = true;
  dupPreviewEl.className = 'dup-preview';
  dupPreviewEl.textContent = 'Edit the headword, e.g. to one member of the compound.';
  dupOverlay.hidden = false;
  dupInput.focus();
  dupInput.select();
}

function closeDuplicate(){
  dupOverlay.hidden = true;
  dupSource = null;
  dupPlan = null;
  clearTimeout(dupTimer);
  dupSeq++;
}

async function refreshDuplicatePreview(){
  const text = dupInput.value.trim();
  const seq = ++dupSeq;
  dupPlan = null;
  dupSaveBtn.disabled = true;
  if (!dupSource) return;
  try {
    const plan = await apiJson(`/api/words/${dupSource.id}/duplicate-preview?word=${encodeURIComponent(text)}`);
    if (seq !== dupSeq) return;
    dupPlan = plan;
    renderDuplicatePreview(plan, text);
  } catch(err){
    if (err instanceof AuthError || seq !== dupSeq) return;
    dupPreviewEl.className = 'dup-preview is-problem';
    dupPreviewEl.textContent = 'Could not check the headword: ' + err.message;
  }
}

function renderDuplicatePreview(p, typed){
  const head = p.word
    ? `<span class="dup-word">${escapeHtml(p.word)}</span>${p.iast ? ` <i>${escapeHtml(p.iast)}</i>` : ''}`
      + (p.word !== typed ? ' <span class="dup-converted">(converted from IAST)</span>' : '')
    : '';
  const n = k => `${k.toLocaleString()} occurrence${k === 1 ? '' : 's'}`;
  let body;
  if (p.problem) body = escapeHtml(p.problem);
  else if (!p.exists) body = `New word: ${n(p.to_add)} will be copied to it.`;
  else body = `Already in the dictionary (${n(p.target_occurrence_count)}): `
    + `${n(p.to_add)} will be added` + (p.already_there ? `, ${p.already_there.toLocaleString()} already there.` : '.');
  dupPreviewEl.className = 'dup-preview' + (p.problem ? ' is-problem' : '');
  dupPreviewEl.innerHTML = (head ? head + '<br>' : '') + body;
  dupSaveBtn.disabled = !!p.problem;
}

async function saveDuplicate(){
  if (!dupSource || !dupPlan || dupPlan.problem) return;
  const src = dupSource;
  dupSaveBtn.disabled = true;
  try {
    const r = await apiJson(`/api/words/${src.id}/duplicate`, {method: 'POST', body: JSON.stringify({word: dupInput.value})});
    closeDuplicate();
    const msg = r.created
      ? `Created "${r.word}" with ${r.added} occurrence${r.added === 1 ? '' : 's'} copied from "${src.word}"`
      : `Added ${r.added} occurrence${r.added === 1 ? '' : 's'} of "${src.word}" to "${r.word}"`
        + (r.already_there ? ` (${r.already_there} already there)` : '');
    await openWord(async () => r);
    updateStatus(msg);
  } catch(err){
    if (err instanceof AuthError) return;
    dupPreviewEl.className = 'dup-preview is-problem';
    dupPreviewEl.textContent = 'Could not save: ' + err.message;
  }
}

dupInput.addEventListener('input', () => {
  clearTimeout(dupTimer);
  dupSaveBtn.disabled = true;
  dupTimer = setTimeout(refreshDuplicatePreview, 250);
});
el('dupForm').addEventListener('submit', async e => {
  e.preventDefault();
  clearTimeout(dupTimer);
  if (!dupPlan) await refreshDuplicatePreview();   // Enter typed before the preview came back
  saveDuplicate();
});
el('dupCancel').addEventListener('click', closeDuplicate);
dupOverlay.addEventListener('mousedown', e => { if (e.target === dupOverlay) closeDuplicate(); });
dupOverlay.addEventListener('keydown', e => { if (e.key === 'Escape'){ e.preventDefault(); closeDuplicate(); } });

// Only a completed word can be copied or exported (a hidden word is never complete).
function updateExportButtons(){
  const w = currentWord;
  const reason = !w ? '' : w.is_hidden ? 'This word is hidden; it cannot be copied or exported'
    : !w.is_complete ? 'Only completed words can be copied or exported; mark this word complete first' : '';
  [['copyBtn', 'Copy the visible occurrences of this word to the clipboard'],
   ['exportBtn', 'Download the visible occurrences of this word as a text file']].forEach(([id, title]) => {
    const btn = el(id);
    if (!btn) return;
    btn.disabled = !w || !!reason;
    btn.title = reason || title;
  });
}

function updateWordHiddenUI(){
  const card = entryWrap.querySelector('.word-card');
  if (!card || !currentWord) return;
  const w = currentWord;
  card.classList.toggle('word-hidden', w.is_hidden);
  setEyeButton(card.querySelector('#hideWordBtn'), w.is_hidden, 'word', hideWordLockReason());
  updateWordCompleteUI();
  const note = card.querySelector('.word-hidden-note');
  note.innerHTML = w.is_hidden ? hiddenNote(w.hidden_changed_by_name, w.hidden_changed_at) : '';
}

function renderOccList(){
  const occList = el('occList');
  if (!occList || !occInfo) return;
  const {visible: visibleCount, hidden: hiddenCount} = occInfo;
  el('occHeadingText').textContent =
    `Occurrences (${visibleCount.toLocaleString()})` + (hiddenCount ? ` · ${hiddenCount.toLocaleString()} hidden` : '');
  renderOccPager(el('occPagerTop'));
  renderOccPager(el('occPagerBottom'));
  const scrollTop = entryWrap.scrollTop;   // re-renders (e.g. live updates) shouldn't jump the list
  // Re-renders (live updates) must not lose an open editor's focused field or cursor position.
  const act = document.activeElement;
  const focused = act && act.classList.contains('ctx-input')
    ? {field: act.dataset.field, start: act.selectionStart, end: act.selectionEnd} : null;
  occList.innerHTML = '';
  if (occs.length === 0){
    occList.innerHTML = `<div class="placeholder" style="height:auto;padding:16px;color:var(--muted);font-size:13px;">No occurrences recorded for this entry.</div>`;
    return;
  }
  occs.forEach(occ => {
    const row = document.createElement('div');
    row.className = 'occ-row' + (occ.is_hidden ? ' occ-hidden' : '') + (occ.id === currentOccId ? ' active' : '');
    row.dataset.id = occ.id;
    const dialect = occ.dialect ? `<span class="dialect">${escapeHtml(occ.dialect)}</span>` : '';
    const citation = occ.citation_style
      ? `<span class="cite" title="Citation style of this work">Mode of Reference: <b>${escapeHtml(occ.citation_style)}</b></span>` : '';
    row.innerHTML = `
      <div class="occ-row-top">
        <span class="book-loc">${escapeHtml(occ.abbreviation)}${dialect}${citation}</span>
        <div class="fill"></div>
        <button class="eye-btn occ-edit"></button>
        <button class="eye-btn occ-lock"></button>
        <button class="eye-btn occ-eye"></button>
      </div>
      ${contextEdit && contextEdit.occId === occ.id ? contextEditorHtml(occ) : `
      <div class="occ-context${occ.is_locked ? ' context-locked' : ''}"><span class="context-label">Context: </span>${escapeHtml(occ.context ?? occ.line_text)}</div>`}
      ${contextEdit && contextEdit.occId === occ.id ? '' : `
      <div class="occ-gm">
        <div><span class="gm-label">Grammar:</span> ${gmValue(occ.grammar)}</div>
        <div><span class="gm-label">Meaning:</span> ${gmValue(occ.meaning)}</div>
        <div><span class="gm-label">Specification:</span> ${gmValue(occ.specification)}</div>
      </div>`}
      <div class="context-note">${contextNote(occ)}</div>
      <div class="hidden-note">${occ.is_hidden ? hiddenNote(occ.hidden_changed_by_name, occ.hidden_changed_at) : ''}</div>
    `;
    setEyeButton(row.querySelector('.occ-eye'), occ.is_hidden, 'occurrence', occLockReason());
    setContextButtons(row, occ);
    row.addEventListener('click', () => selectOccurrence(occ));   // no-op for hidden occurrences
    row.querySelector('.occ-eye').addEventListener('click', e => {
      e.stopPropagation();
      toggleOccHidden(occ);
    });
    row.querySelector('.occ-edit').addEventListener('click', e => {
      e.stopPropagation();
      startContextEdit(occ);
    });
    row.querySelector('.occ-lock').addEventListener('click', e => {
      e.stopPropagation();
      toggleContextLock(occ);
    });
    const editor = row.querySelector('.ctx-editor');
    if (editor) wireContextEditor(editor, occ, focused);
    occList.appendChild(row);
  });
  entryWrap.scrollTop = scrollTop;
}

// ================= occurrence context, grammar, meaning, specification (edit / lock) =================
// Each occurrence has a curated context (NULL until edited, shown as the OCR line), and grammar,
// meaning and specification (the exact citation; all empty until filled in). Editors paste the
// relevant passage from "View Page Text", tidy it up, fill in the rest, save, and lock. One editor
// and one lock cover all four. Line breaks are collapsed into spaces by the server. Only the last
// edit and lock change are kept, and only a real change counts as an edit (not locking, unlocking,
// or saving without changes).
const ENTRY_STATE_FIELDS = ['context', 'grammar', 'meaning', 'specification', 'edited_at', 'edited_by_name',
                            'is_locked', 'locked_at', 'locked_by_name'];

const gmValue = v => v != null ? escapeHtml(v) : '<span class="gm-empty">—</span>';

// The context is (still) the OCR line: never edited, or locked unedited, which stores the OCR line.
const isOcrContext = occ => occ.context == null || collapseSpaces(occ.context) === collapseSpaces(occ.line_text);

function contextNote(occ){
  const parts = [];
  if (occ.copied_at){
    const when = formatWhen(occ.copied_at);
    parts.push(`<span class="copied-tag">Copied from <span class="copied-word">${escapeHtml(occ.copied_from_word || '?')}</span>`
      + ` by ${escapeHtml(occ.copied_by_name || 'unknown')}${when ? ' · ' + escapeHtml(when) : ''}</span>`);
  }
  if (isOcrContext(occ)) parts.push('<span class="ocr-tag">OCR line</span>');
  if (occ.edited_at){
    const when = formatWhen(occ.edited_at);
    parts.push(`Edited by ${escapeHtml(occ.edited_by_name || 'unknown')}${when ? ' · ' + escapeHtml(when) : ''}`);
  }
  if (occ.is_locked){
    const when = formatWhen(occ.locked_at);
    parts.push(`<span class="locked-tag">Locked by ${escapeHtml(occ.locked_by_name || 'unknown')}${when ? ' · ' + escapeHtml(when) : ''}</span>`);
  }
  return parts.join(' · ');
}

function contextEditorHtml(occ){
  // The draft survives re-renders; warn when someone else changed things while we were editing.
  const blocked = occ.is_locked ? 'This occurrence was locked meanwhile; your edit can no longer be saved'
    : contextFrozenReason(occ);
  const changed = !blocked && occ.edited_at !== contextEdit.baseEditedAt
    ? `${escapeHtml(occ.edited_by_name || 'Someone')} changed this occurrence while you were editing; saving will be refused. Cancel to see their version.` : '';
  return `
      <div class="ctx-editor">
        <label class="ctx-field">Context
          <textarea class="ctx-input" data-field="context" rows="4" spellcheck="false"></textarea></label>
        <label class="ctx-field">Grammar
          <input class="ctx-input ctx-grammar" data-field="grammar" maxlength="200" placeholder="e.g. M, F, N, Adj, pres. 3sg"></label>
        <label class="ctx-field">Meaning
          <textarea class="ctx-input ctx-meaning" data-field="meaning" rows="2" maxlength="5000"></textarea></label>
        <label class="ctx-field">Specification
          <input class="ctx-input ctx-spec" data-field="specification" maxlength="500" placeholder="exact citation, e.g. verse 12, or act-page-line"></label>
        ${blocked || changed ? `<div class="ctx-warning">${blocked ? escapeHtml(blocked) : changed}</div>` : ''}
        <div class="ctx-actions">
          <span class="ctx-hint">Line breaks become spaces · empty context = OCR line · Ctrl+Enter saves, Esc cancels</span>
          <button type="button" class="ctx-cancel">Cancel</button>
          <button type="button" class="primary ctx-save" ${blocked || changed ? 'disabled' : ''}>Save</button>
        </div>
      </div>`;
}

function wireContextEditor(editor, occ, focused){
  editor.addEventListener('click', e => e.stopPropagation());   // don't re-select the occurrence (resets the PDF pan)
  editor.querySelectorAll('.ctx-input').forEach(input => {
    const field = input.dataset.field;
    input.value = contextEdit.draft[field];
    input.addEventListener('input', () => { contextEdit.draft[field] = input.value; });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)){ e.preventDefault(); saveContextEdit(occ); }
      if (e.key === 'Escape'){ e.preventDefault(); cancelContextEdit(); }
    });
    if (focused && focused.field === field){
      input.focus();
      input.setSelectionRange(focused.start, focused.end);
    }
  });
  editor.querySelector('.ctx-cancel').addEventListener('click', cancelContextEdit);
  editor.querySelector('.ctx-save').addEventListener('click', () => saveContextEdit(occ));
}

// What the editor starts with: the current values (the OCR line for an unedited context).
const entryDraft = occ => ({context: occ.context ?? occ.line_text, grammar: occ.grammar ?? '',
                            meaning: occ.meaning ?? '', specification: occ.specification ?? ''});

// Compared the way the server stores them (whitespace collapsed), so e.g. a trailing space or a
// re-pasted identical text is not a change.
function draftChanged(occ, draft){
  const start = entryDraft(occ);
  return Object.keys(start).some(k => collapseSpaces(draft[k]) !== collapseSpaces(start[k]));
}

function hasUnsavedContextEdit(){
  if (!contextEdit) return false;
  const occ = occs.find(o => o.id === contextEdit.occId);
  return !!occ && draftChanged(occ, contextEdit.draft);
}

function startContextEdit(occ){
  if (!canEdit || contextFrozenReason(occ) || occ.is_locked) return;
  if (hasUnsavedContextEdit() && !confirm('Discard your unsaved edit?')) return;
  if (occ.id !== currentOccId) selectOccurrence(occ);   // show its page, to copy from
  contextEdit = {occId: occ.id, draft: entryDraft(occ), baseEditedAt: occ.edited_at};
  renderOccList();
  const ta = document.querySelector('#occList .ctx-input');
  if (ta){ ta.focus(); ta.select(); }
}

function cancelContextEdit(){
  contextEdit = null;
  renderOccList();
}

function applyOccContext(id, change){
  const occ = occs.find(o => o.id === id);
  if (!occ) return false;   // not on the shown page
  const before = occFlags(occ);
  ENTRY_STATE_FIELDS.forEach(k => { occ[k] = change[k]; });
  const after = occFlags(occ);
  occInfo.unlocked += after.unlocked - before.unlocked;
  occInfo.missing += after.missing - before.missing;
  renderOccList();
  updateWordCompleteUI();
  return true;
}

async function saveContextEdit(occ){
  if (!contextEdit || contextEdit.occId !== occ.id) return;
  const edit = contextEdit;
  if (!draftChanged(occ, edit.draft)){   // nothing to save: not an edit
    contextEdit = null;
    renderOccList();
    updateStatus('No changes to save');
    return;
  }
  try {
    const r = await apiJson(`/api/occurrences/${occ.id}/entry`, {method: 'PUT',
      body: JSON.stringify({...edit.draft, expected_edited_at: edit.baseEditedAt})});
    if (contextEdit === edit) contextEdit = null;
    applyOccContext(occ.id, r);
    updateStatus(!r.changed ? 'No changes to save' : 'Saved' + (r.context == null ? ' (context is the OCR line)' : ''));
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Could not save: ' + err.message, true);
  }
}

async function toggleContextLock(occ){
  if (!canEdit || contextFrozenReason(occ) || (contextEdit && contextEdit.occId === occ.id)) return;
  try {
    const r = await apiJson(`/api/occurrences/${occ.id}/lock`, {method: 'PUT',
      body: JSON.stringify({locked: !occ.is_locked})});
    applyOccContext(occ.id, r);
    updateStatus(r.is_locked ? 'Occurrence locked' : 'Occurrence unlocked');
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Could not change the lock: ' + err.message, true);
  }
}

// ================= hide / unhide / export =================
async function toggleOccHidden(occ){
  if (!canEdit || occLockReason()) return;
  try {
    await api(`/api/occurrences/${occ.id}/hidden`, {method: 'PUT', body: JSON.stringify({hidden: !occ.is_hidden})});
    if (await reloadOccurrences(currentWord.id)){
      updateStatus(occ.is_hidden ? 'Occurrence shown again' : 'Occurrence hidden');
    }
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Could not update occurrence: ' + err.message, true);
  }
}

// Re-fetches the shown page of the word on screen, with fresh counts (hidden ones move to the end
// exactly as the server orders them, so rows shift between pages). Keeps the PDF on the selected
// occurrence if it is still on the page and visible. Returns false if the user moved to another
// word in the meantime.
async function reloadOccurrences(wordId){
  const data = await fetchOccPage(wordId, occInfo && currentWord && currentWord.id === wordId ? occInfo.page : 1);
  if (!currentWord || currentWord.id !== wordId) return false;
  setOccPage(data);
  if (contextEdit && !occs.some(o => o.id === contextEdit.occId)) contextEdit = null;   // its row left the page
  renderOccList();
  updateWordCompleteUI();
  if (occs.some(o => o.id === currentOccId && !o.is_hidden)) return true;
  const first = occs.find(o => !o.is_hidden);
  if (first) selectOccurrence(first);
  else clearPdfSelection(occInfo.visible ? 'All occurrences on this page are hidden.' : 'All occurrences of this entry are hidden.');
  return true;
}

async function toggleWordHidden(){
  if (!canEdit || !currentWord || hideWordLockReason()) return;
  const w = currentWord;
  try {
    const r = await apiJson(`/api/words/${w.id}/hidden`, {method: 'PUT', body: JSON.stringify({hidden: !w.is_hidden})});
    if (currentWord !== w) return;
    w.is_hidden = r.is_hidden;
    w.hidden_changed_by_name = r.hidden_changed_by_name;
    w.hidden_changed_at = r.hidden_changed_at;
    updateWordHiddenUI();
    refreshWordCounts().catch(() => {});
    updateStatus(w.is_hidden ? `Hid "${w.word}"` : `"${w.word}" is visible again`);
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Could not update word: ' + err.message, true);
  }
}

async function exportCurrentWord(){
  if (!currentWord || !currentWord.is_complete) return;
  const w = currentWord;
  try {
    const res = await api(`/api/words/${w.id}/export`);
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${w.word}_occurrences.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    updateStatus(`Exported visible occurrences of "${w.word}"`);
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Export failed: ' + err.message, true);
  }
}

async function exportAllCompleted(){
  const btn = el('exportAllBtn');
  btn.disabled = true;
  try {
    const res = await api('/api/export/completed');
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `completed_words_${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    updateStatus('Exported all completed words');
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Export failed: ' + err.message, true);
  } finally {
    btn.disabled = false;
  }
}
el('exportAllBtn').addEventListener('click', exportAllCompleted);

// Same text as the export file, placed on the clipboard instead.
async function copyTextToClipboard(text){
  if (navigator.clipboard && window.isSecureContext){
    await navigator.clipboard.writeText(text);
    return;
  }
  // Fallback for non-HTTPS origins, where the async clipboard API is unavailable.
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('clipboard not available');
}

async function copyCurrentWord(){
  if (!currentWord || !currentWord.is_complete) return;
  const w = currentWord;
  const btn = el('copyBtn');
  try {
    const text = await (await api(`/api/words/${w.id}/export`)).text();
    await copyTextToClipboard(text);
    updateStatus(`Copied visible occurrences of "${w.word}" to the clipboard`);
    if (btn){
      btn.textContent = 'Copied ✓';
      setTimeout(() => { if (btn.isConnected) btn.textContent = 'Copy'; }, 1500);
    }
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Copy failed: ' + err.message, true);
  }
}

// ================= live updates (Server-Sent Events) =================
// The server pushes every hide/unhide, complete and context change (from any user) on /api/events; the word on screen and the
// jump list are updated in place. Our own changes come back too, which is harmless (same values).
let liveEvents = null;
let liveRetryTimer = null;
let liveConnectedOnce = false;

function startLiveUpdates(){
  stopLiveUpdates();
  liveConnectedOnce = false;
  connectLiveUpdates();
}

function connectLiveUpdates(){
  const es = new EventSource('/api/events');
  liveEvents = es;
  es.addEventListener('open', () => {
    // After a reconnect (server restart, network blip) changes may have been missed: re-fetch.
    if (liveConnectedOnce) resyncCurrentWord();
    liveConnectedOnce = true;
  });
  es.addEventListener('message', e => handleLiveEvent(JSON.parse(e.data)));
  es.addEventListener('error', () => {
    // The browser reconnects by itself after network errors, but gives up if the server refuses
    // the stream (e.g. session expired). Then check the session (shows the login form if it's
    // gone) and try again.
    if (es.readyState !== EventSource.CLOSED || liveEvents !== es) return;
    liveEvents = null;
    liveRetryTimer = setTimeout(async () => {
      try { await apiJson('/api/me'); } catch(err){ return; }
      if (me && !liveEvents) connectLiveUpdates();
    }, 5000);
  });
}

function stopLiveUpdates(){
  clearTimeout(liveRetryTimer);
  if (liveEvents){ liveEvents.close(); liveEvents = null; }
}

function applyWordHidden(id, change){
  if (currentWord) refreshWordCounts().catch(() => {});
  jumpItems.forEach((w, i) => {
    if (w.id !== id) return;
    w.is_hidden = change.is_hidden;
    const row = jumpList.querySelector(`.jump-item[data-i="${i}"]`);
    if (row) row.classList.toggle('is-hidden', change.is_hidden);
  });
  if (!currentWord || currentWord.id !== id) return false;
  currentWord.is_hidden = change.is_hidden;
  currentWord.hidden_changed_by_name = change.hidden_changed_by_name;
  currentWord.hidden_changed_at = change.hidden_changed_at;
  updateWordHiddenUI();
  return true;
}

async function handleLiveEvent(ev){
  if (!me) return;
  if (ev.kind === 'resync') return resyncCurrentWord();
  const byOther = ev.by_id !== me.id;
  const verb = ev.is_hidden ? 'hid' : 'unhid';
  try {
    if (ev.kind === 'word'){
      if (applyWordHidden(ev.id, ev) && byOther) updateStatus(`${ev.hidden_changed_by_name} ${verb} this word`);
    } else if (ev.kind === 'word_complete'){
      if (applyWordComplete(ev.id, ev) && byOther){
        updateStatus(`${ev.completed_by_name} ${ev.is_complete ? 'marked this word complete' : 'reopened this word'}`);
      }
    } else if (ev.kind === 'word_derived'){
      if (applyWordDerived(ev.id, ev.derivedfrom_iast) && byOther){
        updateStatus(`${ev.by_name} changed what this word derives from`);
      }
    } else if (ev.kind === 'occurrence_entry' && currentWord && currentWord.id === ev.word_id){
      // On another page: re-fetch for the counts (the complete button depends on them).
      if ((applyOccContext(ev.id, ev) || await reloadOccurrences(ev.word_id)) && byOther){
        updateStatus(ev.action === 'edit'
          ? `${ev.edited_by_name} edited an occurrence of this word`
          : `${ev.locked_by_name} ${ev.is_locked ? 'locked' : 'unlocked'} an occurrence of this word`);
      }
    } else if (ev.kind === 'occurrence' && currentWord && currentWord.id === ev.word_id){
      if (await reloadOccurrences(ev.word_id) && byOther){
        updateStatus(`${ev.hidden_changed_by_name} ${verb} an occurrence of this word`);
      }
    } else if (ev.kind === 'word_duplicated'){
      if (ev.created && currentWord) refreshWordCounts().catch(() => {});   // the total and maybe the neighbours change
      if (ev.created && !jumpList.hidden) refreshJumpList();
      if (currentWord && currentWord.id === ev.word_id && await reloadOccurrences(ev.word_id) && byOther){
        updateStatus(`${ev.by_name} added ${ev.added} copied occurrence${ev.added === 1 ? '' : 's'} to this word`);
      }
    }
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Live update failed: ' + err.message, true);
  }
}

async function resyncCurrentWord(){
  if (!currentWord) return;
  const id = currentWord.id;
  try {
    const fresh = await apiJson(`/api/words/${id}`);
    applyWordHidden(id, fresh);
    applyWordComplete(id, fresh);
    applyWordDerived(id, fresh.derivedfrom_iast);
    await reloadOccurrences(id);
  } catch(err){
    if (!(err instanceof AuthError)) updateStatus('Could not refresh this word: ' + err.message, true);
  }
}

// ================= occurrence selection / PDF =================
function toBox(b){
  if (!b) return null;
  return {x1: b.x_min, y1: b.y_min, x2: b.x_max, y2: b.y_max, angle: Number.isFinite(b.angle) ? b.angle : 0};
}

function clearPdfSelection(message){
  currentOccId = null;
  activeHighlight = null;
  bookTag.textContent = '';
  pdfToken++;
  showPdfPlaceholder(message);
}

async function selectOccurrence(occ){
  if (occ.is_hidden) return;   // hidden occurrences are inert
  currentOccId = occ.id;
  document.querySelectorAll('#occList .occ-row').forEach(r => r.classList.toggle('active', +r.dataset.id === occ.id));
  bookTag.textContent = occ.abbreviation + (occ.dialect ? ' · ' + occ.dialect : '');
  const bbox = toBox(occ.bbox);
  activeHighlight = bbox ? {bookName: occ.pdf_name, pageNum: occ.page_number, bbox, lineBbox: toBox(occ.line_bbox),
                             lineNum: occ.line_number, wordNum: occ.word_number_in_line,
                             word: currentWord ? currentWord.word : null} : null;

  const token = ++pdfToken;
  if (occ.pdf_available === false){   // OCR loaded, but the PDF file is not on the server
    showPdfPlaceholder(`PDF not available (${occ.pdf_name})`);
    return;
  }
  let entry = pdfDocs.get(occ.pdf_name);
  if (!entry){
    showPdfPlaceholder(`Loading ${occ.pdf_name}…`);
    try {
      // Range requests only: fetch just the parts needed for the pages shown, instead of also
      // streaming / background-downloading the whole file (tens of MB for the scanned PDFs).
      const pdfDoc = await pdfjsLib.getDocument({
        url: occ.pdf_url, withCredentials: true, disableStream: true, disableAutoFetch: true,
      }).promise;
      entry = {pdfDoc, numPages: pdfDoc.numPages};
      pdfDocs.set(occ.pdf_name, entry);
    } catch(err){
      if (token === pdfToken) showPdfPlaceholder(`Could not load ${occ.pdf_name}: ${err.message}`);
      return;
    }
  }
  if (token !== pdfToken) return;   // user already picked something else
  currentBook = occ.pdf_name;
  // Every occurrence opens with its whole page fitted and centered, so the page stays put from one
  // occurrence to the next; the word box shows where the word is.
  const num = Math.min(entry.numPages, Math.max(1, occ.page_number || 1));
  const scale = await fitScale(num);
  if (token !== pdfToken) return;
  clearTimeout(zoomCommitTimeout);
  renderScale = pendingScale = scale;
  displayScale = 1;
  await goToPage(num);
}

// ================= highlight overlay =================
// Draws (or clears) the highlight boxes for the given page. Only draws if the highlight belongs to
// the PDF/page currently on screen. Position is set in unscaled canvas pixel coordinates — because
// the overlay lives inside #pdfSurface, it pans/zooms in lockstep with the page automatically.
function renderHighlightOverlay(pageNum){
  if (!pdfSurface) return;
  pdfSurface.querySelectorAll('.bbox-highlight, .bbox-line-highlight').forEach(n => n.remove());

  if ((!highlightEnabled && !lineHighlightEnabled) || !activeHighlight) return;
  if (activeHighlight.pageNum !== pageNum || activeHighlight.bookName !== currentBook) return;

  const canvas = pdfSurface.querySelector('canvas');
  if (!canvas) return;

  const addBox = (bbox, className, pad) => {
    const left = Math.max(0, bbox.x1 - pad) * canvas.width;
    const top = Math.max(0, bbox.y1 - pad) * canvas.height;
    const right = Math.min(1, bbox.x2 + pad) * canvas.width;
    const bottom = Math.min(1, bbox.y2 + pad) * canvas.height;
    const box = document.createElement('div');
    box.className = className;
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.width = `${Math.max(1, right - left)}px`;
    box.style.height = `${Math.max(1, bottom - top)}px`;
    // The box is the unrotated rectangle; tilt it about its center (positive = clockwise).
    if (bbox.angle) box.style.transform = `rotate(${bbox.angle}deg)`;
    pdfSurface.appendChild(box);
  };
  // Line first so the word box paints on top of it.
  if (lineHighlightEnabled && activeHighlight.lineBbox) addBox(activeHighlight.lineBbox, 'bbox-line-highlight', 0.002);
  if (highlightEnabled) addBox(activeHighlight.bbox, 'bbox-highlight', 0.002); // small padding so the box doesn't hug the glyphs
}

highlightToggle.addEventListener('change', () => {
  highlightEnabled = highlightToggle.checked;
  if (pdfSurface) renderHighlightOverlay(currentPage);
  if (textMode) renderPageText(false);
});
lineHighlightToggle.addEventListener('change', () => {
  lineHighlightEnabled = lineHighlightToggle.checked;
  if (pdfSurface) renderHighlightOverlay(currentPage);
  if (textMode) renderPageText(false);
});

function enableNavAndZoom(){
  prevPageBtn.disabled = false; nextPageBtn.disabled = false;
  pageInput.disabled = false;
  updateZoomButtons();
}

// Zoom only applies to the page image.
// In page text mode the zoom buttons change the font size instead, and the label shows that.
function updateZoomButtons(){
  const off = !currentBook;
  zoomInBtn.disabled = off; zoomOutBtn.disabled = off; zoomResetBtn.disabled = off;
  zoomInBtn.title = textMode ? 'Larger text' : 'Zoom in';
  zoomOutBtn.title = textMode ? 'Smaller text' : 'Zoom out';
  zoomResetBtn.title = textMode ? 'Default text size' : 'Fit the whole page, centered';
  zoomLabel.textContent = Math.round((textMode ? textScale : pendingScale / 1.4) * 100) + '%';
}

function setTextScale(scale){
  textScale = Math.min(3, Math.max(0.6, scale));
  pageTextEl.style.setProperty('--page-text-scale', textScale);
  updateZoomButtons();
}

// ================= PDF rendering =================
function showPdfPlaceholder(message){
  pdfViewport.innerHTML = `<div class="placeholder"><div>${escapeHtml(message)}</div></div>`;
  pageTextEl.innerHTML = pdfViewport.innerHTML;
  pageTextToken++;
  pdfSurface = null;
  currentBook = null;
  totalPagesLabel.textContent = '–';
  pageInput.value = '';
}

function updatePdfSurfaceTransform(){
  if (!pdfSurface) return;
  pdfSurface.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${displayScale})`;
}

function scheduleZoomCommit(){
  clearTimeout(zoomCommitTimeout);
  zoomCommitTimeout = setTimeout(() => {
    renderScale = pendingScale;
    displayScale = 1;
    zoomLabel.textContent = Math.round((renderScale/1.4)*100) + '%';
    renderPdfPage(currentPage);
  }, 100);
}

async function renderPdfPage(num){
  const entry = currentBook ? pdfDocs.get(currentBook) : null;
  if (!entry) return;
  const seq = ++renderSeq;
  const page = await entry.pdfDoc.getPage(num);
  if (seq !== renderSeq) return;   // a newer render superseded this one
  const viewport = page.getViewport({scale: renderScale});
  pdfViewport.innerHTML = '';
  pdfSurface = document.createElement('div');
  pdfSurface.id = 'pdfSurface';
  pdfSurface.style.transition = 'transform 160ms ease-out';
  pdfSurface.style.transform = `translate(${panX}px, ${panY}px) scale(${displayScale})`;
  const canvas = document.createElement('canvas');
  canvas.id = 'pdfCanvas';
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  pdfSurface.appendChild(canvas);
  pdfViewport.appendChild(pdfSurface);
  if (renderTask) { try { renderTask.cancel(); } catch(e){} }
  renderTask = page.render({canvasContext: ctx, viewport});
  try { await renderTask.promise; } catch(e){ /* cancelled render, ignore */ }
  if (seq === renderSeq) renderHighlightOverlay(num);
}

// ---- Zoom ----
const clampZoom = scale => Math.min(4, Math.max(0.4, scale));

// The scale at which the whole page fits in the PDF pane (inside its padding). In page text mode the
// image pane is hidden, so the text pane, which takes the same place, is measured instead.
async function fitScale(num){
  const entry = currentBook ? pdfDocs.get(currentBook) : null;
  if (!entry) return renderScale;
  const page = await entry.pdfDoc.getPage(num);
  const {width, height} = page.getViewport({scale: 1});
  const pane = pdfViewport.clientWidth ? pdfViewport : pageTextEl;
  const pad = 32;   // #pdfViewport padding, both sides
  const w = pane.clientWidth - pad, h = pane.clientHeight - pad;
  if (w <= 0 || h <= 0) return renderScale;
  return clampZoom(Math.min(w / width, h / height));
}

function setZoom(scale){
  pendingScale = clampZoom(scale);
  displayScale = pendingScale / renderScale;
  if (pdfSurface){
    updatePdfSurfaceTransform();
  }
  zoomLabel.textContent = Math.round((pendingScale/1.4)*100) + '%';
  scheduleZoomCommit();
}
zoomInBtn.addEventListener('click', () => textMode ? setTextScale(textScale * 1.15) : setZoom(pendingScale * 1.2));
zoomOutBtn.addEventListener('click', () => textMode ? setTextScale(textScale / 1.15) : setZoom(pendingScale / 1.2));
// Fit: the whole page in the pane, centered (as when an occurrence is opened). The surface is
// centered in the viewport by CSS, so a zero pan is centered.
zoomResetBtn.addEventListener('click', async () => {
  if (textMode) return setTextScale(1);
  if (!currentBook) return;
  const scale = await fitScale(currentPage);
  panX = 0; panY = 0;
  setZoom(scale);
});

pdfViewport.addEventListener('wheel', e => {
  if (!currentBook) return;
  e.preventDefault();
  setZoom(pendingScale * (e.deltaY < 0 ? 1.08 : 1/1.08));
}, {passive:false});

// ---- Pan (drag to scroll) ----
let dragging = false, dragStartX=0, dragStartY=0, startPanX=0, startPanY=0;
pdfViewport.addEventListener('mousedown', e => {
  if (e.button !== 0 || !pdfSurface) return;
  dragging = true;
  pdfViewport.classList.add('grabbing');
  dragStartX = e.clientX; dragStartY = e.clientY;
  startPanX = panX; startPanY = panY;
  e.preventDefault();
});
pdfViewport.addEventListener('mouseleave', () => {
  dragging = false;
  pdfViewport.classList.remove('grabbing');
});
window.addEventListener('mousemove', e => {
  if (!dragging) return;
  panX = startPanX + (e.clientX - dragStartX);
  panY = startPanY + (e.clientY - dragStartY);
  updatePdfSurfaceTransform();
});
window.addEventListener('mouseup', () => { dragging=false; pdfViewport.classList.remove('grabbing'); });

// ---- Page navigation (manual override within the current PDF) ----
async function goToPage(num){
  const entry = currentBook ? pdfDocs.get(currentBook) : null;
  if (!entry) return;
  num = Math.min(entry.numPages, Math.max(1, num));
  currentPage = num;
  pageInput.value = num;
  totalPagesLabel.textContent = entry.numPages;
  prevPageBtn.disabled = num <= 1;
  nextPageBtn.disabled = num >= entry.numPages;
  panX = 0; panY = 0;
  enableNavAndZoom();
  if (textMode) renderPageText(true);
  await renderPdfPage(num);
}
prevPageBtn.addEventListener('click', () => goToPage(currentPage - 1));
nextPageBtn.addEventListener('click', () => goToPage(currentPage + 1));
pageInput.addEventListener('change', () => goToPage(parseInt(pageInput.value, 10) || 1));

// ---- Page text mode ----
// Shows the current page's OCR lines (one per row) so the user can select and copy them. The
// occurrence's line is tinted when "Highlight line" is on and its word is bold when "Highlight word"
// is on. Page navigation works the same in both modes; the image keeps rendering in the background
// so switching back is instant.

function pageLineHtml(text, span){
  if (!span) return escapeHtml(text);
  return escapeHtml(text.slice(0, span.start)) + '<b class="page-word">' + escapeHtml(text.slice(span.start, span.end))
    + '</b>' + escapeHtml(text.slice(span.end));
}

async function renderPageText(scrollToLine){
  if (!currentBook){ pageTextEl.innerHTML = pdfViewport.innerHTML; return; }   // same placeholder message
  const book = currentBook, page = currentPage, key = `${book}#${page}`;
  const token = ++pageTextToken;
  let lines = pageLinesCache.get(key);
  if (!lines){
    pageTextEl.innerHTML = '<div class="placeholder"><div>Loading page text…</div></div>';
    try {
      lines = await apiJson(`/api/pdfs/${encodeURIComponent(book)}/pages/${page}/lines`);
      pageLinesCache.set(key, lines);
    } catch(err){
      if (token === pageTextToken) pageTextEl.innerHTML = `<div class="placeholder"><div>Could not load the page text: ${escapeHtml(err.message)}</div></div>`;
      return;
    }
  }
  if (token !== pageTextToken) return;   // user moved to another page meanwhile
  if (!lines.length){
    pageTextEl.innerHTML = '<div class="placeholder"><div>No OCR text for this page.</div></div>';
    return;
  }
  const hl = activeHighlight && activeHighlight.bookName === book && activeHighlight.pageNum === page
    ? activeHighlight : null;
  pageTextEl.innerHTML = '<div class="page-text">' + lines.map(l => {
    const active = hl && l.line_number === hl.lineNum;
    const span = active && highlightEnabled && hl.word ? findWordInLine(l.text, hl.word, hl.wordNum) : null;
    return `<div class="page-line${active ? ' active' : ''}${active && lineHighlightEnabled ? ' line-hl' : ''}">${pageLineHtml(l.text, span)}</div>`;
  }).join('') + '</div>';
  if (scrollToLine) pageTextEl.querySelector('.page-line.active')?.scrollIntoView({block: 'center'});
}

pageTextBtn.addEventListener('click', () => {
  textMode = !textMode;
  pageTextBtn.textContent = textMode ? 'View Page Image' : 'View Page Text';
  pdfViewport.hidden = textMode;
  pageTextEl.hidden = !textMode;
  updateZoomButtons();
  if (textMode) renderPageText(true);
});

// ---- keyboard: left/right move between words, unless typing ----
window.addEventListener('keydown', e => {
  const tag = document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (!currentWord || !loginOverlay.hidden) return;
  if (e.key === 'ArrowLeft' && currentWord.prev_id != null) goToWordId(currentWord.prev_id);
  if (e.key === 'ArrowRight' && currentWord.next_id != null) goToWordId(currentWord.next_id);
});

init();

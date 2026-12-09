// Word list page: pick an initial letter, then page through its words in a table with their
// occurrence count, sample sentences and AI confidence score. Editors include/hide each word and
// duplicate a misread word under its correct spelling (then hide the misread one), and take words for
// themselves (Assigned to; their Word queue page lists them). All go through the ordinary endpoints
// (PUT /api/words/{id}/hidden, POST /api/words/{id}/duplicate, POST /api/words/{id}/assign|release),
// so they keep their rules and their record of who changed what. The state is in the URL
// (?letter=&page=...), so back/forward and refresh keep the place.
const el = id => document.getElementById(id);
// Keep in sync with ROLE_RANK in api/auth.py and frontend/app.js.
const ROLE_RANK = {viewer: 1, editor: 2, chief_editor: 3, admin: 4};
const SAMPLES_SHOWN = 2;   // sample sentences shown before "more"
// The word card's icons (frontend/app.js), so hide and duplicate look the same on both pages.
const EYE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.9 10.9 0 0 1 12 19c-7 0-11-7-11-7a19.8 19.8 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.9 10.9 0 0 1 12 5c7 0 11 7 11 7a19.9 19.9 0 0 1-3.17 4.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
// Assign to me / Unassign (Assigned to): a person with a plus or a minus.
const PERSON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4"/><path d="M2 21v-1a7 7 0 0 1 14 0v1"/>';
const ASSIGN_ICON = PERSON + '<path d="M19 8v6M16 11h6"/></svg>';
const UNASSIGN_ICON = PERSON + '<path d="M16 11h6"/></svg>';
const DUPLICATE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/><path d="M14.5 11.5v6M11.5 14.5h6"/></svg>';

let me = null;
let canEdit = false;
let letters = null;        // /api/wordlist/letters
// prefix: the search text; match: 'prefix' (Starts with) or 'contains' (anywhere in the word, 3+ characters).
let state = {letter: '', prefix: '', match: 'prefix', show: 'all', page: 1, page_size: 50};
let prefixTimer = null;
let data = null;           // the current page from /api/wordlist
let loadSeq = 0;
let flashTimer = null;

const fmt = n => Number(n).toLocaleString();

function escapeHtml(s){
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

// Homographs (words sharing a spelling): the number as a superscript (जय²). The
// server sends `homograph` only when two or more words of that spelling are visible.
const SUP_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const homographSup = h => h ? `<sup class="homograph">${h}</sup>` : '';
const headwordHtml = (word, h) => escapeHtml(word) + homographSup(h);
const headwordText = (word, h) => word + (h ? String(h).replace(/\d/g, d => SUP_DIGITS[d]) : '');

function formatWhen(iso){
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d) ? d.toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'}) : '';
}

function shortCount(n){
  if (n >= 100000) return Math.round(n / 1000) + 'k';
  if (n >= 10000) return (n / 1000).toFixed(0) + 'k';
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(n);
}

class AuthError extends Error {}

function showPageMessage(html){
  el('alphabet').innerHTML = `<p class="prog-message">${html}</p>`;
  el('wlBody').hidden = true;
}

// Calls the API and returns its JSON; throws an Error with the server's message on failure.
async function api(path, method = 'GET', body){
  const res = await fetch(path, {method, credentials: 'same-origin',
    headers: body ? {'Content-Type': 'application/json'} : {}, body: body ? JSON.stringify(body) : undefined});
  if (res.status === 401){
    showPageMessage('Please <a href="./">log in</a> first, then open this page with the Word list button.');
    throw new AuthError('Not logged in');
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok){
    let msg = json.detail;
    if (Array.isArray(msg)) msg = msg.map(d => d.msg).join('; ');
    throw new Error(msg || `Request failed (${res.status})`);
  }
  return json;
}

function flash(html, isError = false, sticky = false){
  const box = el('wlFlash');
  clearTimeout(flashTimer);
  box.innerHTML = html;
  box.className = 'wl-flash' + (isError ? ' is-error' : '');
  box.hidden = !html;
  if (html && !sticky) flashTimer = setTimeout(() => { box.hidden = true; }, 8000);
}

// ---------------------------------------------------------------- URL state
function readUrl(){
  const p = new URLSearchParams(location.search);
  state = {
    letter: p.get('letter') || '',
    prefix: (p.get('prefix') || '').trim(),
    match: p.get('match') === 'contains' ? 'contains' : 'prefix',
    show: ['included', 'hidden', 'completed', 'duplicated'].includes(p.get('show')) ? p.get('show') : 'all',
    page: Math.max(1, parseInt(p.get('page'), 10) || 1),
    page_size: [25, 50, 100, 200, 500].includes(+p.get('size')) ? +p.get('size') : 50,
  };
}

function writeUrl(replace = false){
  const p = new URLSearchParams();
  if (state.letter) p.set('letter', state.letter);
  if (state.prefix) p.set('prefix', state.prefix);
  if (state.match === 'contains') p.set('match', 'contains');
  if (state.show !== 'all') p.set('show', state.show);
  if (state.page > 1) p.set('page', state.page);
  if (state.page_size !== 50) p.set('size', state.page_size);
  const url = location.pathname + (p.toString() ? '?' + p : '');
  if (url === location.pathname + location.search) return;
  (replace ? history.replaceState : history.pushState).call(history, null, '', url);
}

function syncControls(){
  if (el('wlPrefix').value.trim() !== state.prefix) el('wlPrefix').value = state.prefix;
  el('wlMatch').value = state.match;
  el('wlPrefix').placeholder = state.match === 'contains' ? 'e.g. णाह or naha (3+ characters)' : 'e.g. पइट्ठ or paiṭṭha';
  el('wlShow').value = state.show;
  el('wlPageSize').value = String(state.page_size);
}

window.addEventListener('popstate', () => {
  readUrl();
  syncControls();
  renderAlphabet();
  loadPage();
});

// ---------------------------------------------------------------- alphabet
async function loadLetters(){
  letters = await api('/api/wordlist/letters');
  renderAlphabet();
}

function letterButton(x, label){
  const sel = state.letter === x.letter;
  const title = `${fmt(x.count)} word${x.count === 1 ? '' : 's'}` + (x.hidden ? `, ${fmt(x.hidden)} hidden` : '');
  return `<button type="button" class="wl-letter${sel ? ' is-selected' : ''}${x.letter === 'other' ? ' wl-other' : ''}"
    data-letter="${escapeHtml(x.letter)}" title="${title}" ${x.count ? '' : 'disabled'} aria-pressed="${sel}">
    <span class="wl-letter-char">${escapeHtml(label || x.letter)}</span><span class="wl-letter-count">${shortCount(x.count)}</span></button>`;
}

function renderAlphabet(){
  if (!letters) return;
  el('alphabet').innerHTML =
    `<div class="wl-letter-row"><span class="wl-row-label">Vowels</span><div class="wl-letters">`
    + letters.vowels.map(x => letterButton(x)).join('') + '</div></div>'
    + `<div class="wl-letter-row"><span class="wl-row-label">Consonants</span><div class="wl-letters">`
    + letters.consonants.map(x => letterButton(x)).join('') + letterButton(letters.other, 'Other') + '</div></div>';
}

el('alphabet').addEventListener('click', e => {
  const b = e.target.closest('[data-letter]');
  if (!b || b.disabled) return;
  if (state.letter === b.dataset.letter && state.page === 1 && !state.prefix) return;
  clearTimeout(prefixTimer);
  state = {...state, letter: b.dataset.letter, prefix: '', page: 1};
  writeUrl();
  syncControls();
  renderAlphabet();
  loadPage();
});

// ---------------------------------------------------------------- table
async function loadPage(keepScroll = false){
  if (!state.letter && !state.prefix){
    el('wlBody').hidden = false;
    el('wlTableWrap').innerHTML = '<p class="prog-message">Pick a letter above, or type in <b>Search</b>: the first letters of a word '
      + '(<b>Starts with</b>), or 3 or more characters found anywhere in it (<b>Contains</b>).</p>';
    el('wlSummary').textContent = '';
    document.querySelectorAll('[data-pager]').forEach(p => { p.innerHTML = ''; });
    return;
  }
  const seq = ++loadSeq;
  el('wlBody').hidden = false;
  el('wlTableWrap').classList.add('is-loading');
  const q = new URLSearchParams({show: state.show, page: state.page, page_size: state.page_size});
  if (state.prefix){
    q.set('prefix', state.prefix);
    if (state.match === 'contains') q.set('match', 'contains');
  } else q.set('letter', state.letter);
  try {
    const d = await api('/api/wordlist?' + q);
    if (seq !== loadSeq) return;
    data = d;
    // The server works out the letter from the prefix (and drops a one-letter prefix). Contains
    // searches all letters: no letter is selected.
    if (d.page !== state.page || d.letter !== state.letter || (state.prefix && !d.prefix)){
      const letterChanged = d.letter !== state.letter;
      state = {...state, page: d.page, letter: d.letter, prefix: d.prefix ? state.prefix : ''};
      writeUrl(true);
      if (letterChanged) renderAlphabet();
    }
    renderTable(keepScroll);
  } catch(err){
    if (seq !== loadSeq || err instanceof AuthError) return;
    el('wlTableWrap').innerHTML = `<p class="prog-message">Could not load the words: ${escapeHtml(err.message)}</p>`;
  } finally {
    if (seq === loadSeq) el('wlTableWrap').classList.remove('is-loading');
  }
}

function highlight(sentence, word){
  if (!word) return escapeHtml(sentence);
  return sentence.split(word).map(escapeHtml).join(`<mark>${escapeHtml(word)}</mark>`);
}

function samplesCell(w){
  if (!w.samples.length) return '<span class="muted">No sample sentences</span>';
  const items = w.samples.map((s, i) => `<li class="wl-sample"${i >= SAMPLES_SHOWN ? ' hidden' : ''}>`
    + `<span class="wl-sample-text">${highlight(s[0], w.word)}</span>`
    + (s[1] ? ` <span class="wl-src">${escapeHtml(s[1])}</span>` : '') + '</li>').join('');
  const more = w.samples.length - SAMPLES_SHOWN;
  return `<ul class="wl-samples">${items}</ul>`
    + (more > 0 ? `<button type="button" class="wl-more" data-more>+${more} more</button>` : '')
    + (w.samples_from === 'text' ? '<div class="wl-from-text">from the text (no AI review for this word)</div>' : '');
}

function confidenceCell(w){
  if (w.confidence === null || w.confidence === undefined) return '<span class="muted" title="No AI score for this word">–</span>';
  const c = w.confidence;
  const band = c < 40 ? 'low' : c < 70 ? 'mid' : 'high';
  const pct = Math.max(0, Math.min(100, c));
  return `<div class="wl-conf wl-conf-${band}" title="AI confidence that this is a genuine word: ${c} of 100">
    <span class="wl-conf-num">${c}</span><span class="wl-conf-bar"><span style="width:${pct}%"></span></span></div>`;
}

function hideButton(w){
  let title;
  if (!canEdit) title = (w.is_hidden ? 'This word is hidden' : 'This word is visible') + ' (your role cannot change this)';
  else if (w.is_complete) title = 'A completed word cannot be hidden; reopen it in the dictionary first';
  else title = w.is_hidden ? 'Hidden — click to show this word again' : 'Click to hide this word';
  const who = w.hidden_changed_by_name
    ? `${w.is_hidden ? 'Hidden' : 'Shown again'} by ${w.hidden_changed_by_name}, ${formatWhen(w.hidden_changed_at)}` : '';
  const disabled = !canEdit || w.is_complete;
  return `<button type="button" class="eye-btn${w.is_hidden ? ' is-off' : ''}" data-hide="${w.id}"
    aria-pressed="${w.is_hidden}" title="${escapeHtml([title, who].filter(Boolean).join('\n'))}" ${disabled ? 'disabled' : ''}>`
    + `${w.is_hidden ? EYE_OFF_ICON : EYE_ICON}</button>`
    + (who ? `<div class="wl-who" title="${escapeHtml(who)}">${escapeHtml(w.hidden_changed_by_name)}</div>` : '');
}

function dupButton(w){
  const title = !canEdit ? 'Duplicate this word under its correct spelling (your role cannot do this)'
    : !w.occ_count ? 'This word has no occurrences to copy'
    : 'Duplicate: copy this word\'s visible occurrences to its correct spelling (created if new), then hide this one';
  return `<button type="button" class="eye-btn" data-dup="${w.id}" title="${escapeHtml(title)}"
    ${!canEdit || !w.occ_count ? 'disabled' : ''}>${DUPLICATE_ICON}</button>`;
}

// Assigned to (the word queue): who is working on the word, or a button to take it. A completed
// word shows who did it, as a record. The editor (or an admin) can unassign a word they are editing.
function assignCell(w){
  const a = w.assignment;
  const isOpen = a && (a.status === 'editing' || a.status === 'review');
  const isAdmin = me && (ROLE_RANK[me.role] || 0) >= ROLE_RANK.admin;
  if (isOpen){
    const mine = me && a.editor_id === me.id;
    const stage = a.status === 'review' ? `in review${a.reviewer_name ? ' · ' + a.reviewer_name : ''}` : 'editing';
    const title = `Assigned to ${a.editor_name} on ${formatWhen(a.assigned_at)}`
      + (a.status === 'review' ? `; sent for review on ${formatWhen(a.submitted_at)}` : '');
    const canRelease = (mine && a.status === 'editing') || isAdmin;
    return `<div class="wl-assignee${mine ? ' is-mine' : ''}" title="${escapeHtml(title)}">${mine ? 'You' : escapeHtml(a.editor_name)}</div>`
      + `<div class="wl-stage wl-stage-${a.status}">${escapeHtml(stage)}</div>`
      + (canRelease ? `<button type="button" class="eye-btn wl-assign-btn" data-release="${w.id}"
          title="Give this word back, so someone else can take it">${UNASSIGN_ICON}<span>Unassign</span></button>` : '');
  }
  if (a && a.status === 'done' && w.is_complete){
    return `<div class="wl-assignee wl-done" title="${escapeHtml(`Edited by ${a.editor_name}`
      + (a.reviewer_name ? `, reviewed by ${a.reviewer_name}` : ''))}">✓ ${escapeHtml(a.editor_name)}</div>`;
  }
  const why = !canEdit ? 'Your role cannot take words'
    : w.is_hidden ? 'A hidden word can\'t be assigned'
    : w.is_complete ? 'This word is complete' : '';
  if (why) return `<span class="muted" title="${escapeHtml(why)}">–</span>`;
  return `<button type="button" class="eye-btn wl-assign-btn" data-assign="${w.id}"
    title="Take this word: it goes to your Word queue (user menu)">${ASSIGN_ICON}<span>Assign to me</span></button>`;
}

// A word added by duplicate entry (not from the OCR): marked with ⤷ and what it was copied from.
function copyMark(w){
  if (!w.added_by_copy) return '';
  const from = w.copied_from_words.join(', ');
  return `<span class="wl-copy-arrow" title="Added by duplicate entry${from ? ' from ' + escapeHtml(from) : ''}">⤷</span>`;
}

function copyNote(w){
  if (!w.added_by_copy || !w.copied_from_words.length) return '';
  return `<div class="wl-copied-from">from <span class="dup-word">${w.copied_from_words.map(escapeHtml).join(', ')}</span></div>`;
}

function rowHtml(w){
  const entryUrl = './?entry=' + encodeURIComponent(w.word) + (w.homograph ? `&id=${w.id}` : '');
  return `<tr data-id="${w.id}" class="${w.is_hidden ? 'is-hidden' : ''}">
    <td class="wl-word-cell">${copyMark(w)}<a class="wl-word" href="${entryUrl}" target="_blank" rel="noopener"
         title="Open in the dictionary (new tab)">${headwordHtml(w.word, w.homograph)}</a>
      ${w.iast ? `<div class="wl-iast">${escapeHtml(w.iast)}</div>` : ''}${copyNote(w)}
      ${w.is_complete ? '<span class="wl-badge" title="Marked complete by a chief editor">complete</span>' : ''}</td>
    <td class="wl-num">${fmt(w.occ_count)}</td>
    <td class="wl-samples-cell">${samplesCell(w)}</td>
    <td class="wl-conf-cell">${confidenceCell(w)}</td>
    <td class="wl-assign-cell">${assignCell(w)}</td>
    <td class="wl-include-cell">${hideButton(w)}</td>
    <td class="wl-dup-cell">${dupButton(w)}</td>
  </tr>`;
}

function renderTable(keepScroll){
  const d = data;
  const what = {hidden: 'hidden words', included: 'visible words', completed: 'completed words',
    duplicated: 'duplicated words'}[d.show] || 'words';
  const contains = d.match === 'contains';
  const where = contains ? `containing ${d.prefix}` : d.prefix ? `starting with ${d.prefix}`
    : d.letter === 'other' ? 'starting with other characters' : `starting with ${d.letter}`;
  if (d.too_short){
    el('wlSummary').textContent = '';
    el('wlTableWrap').innerHTML = `<p class="prog-message"><b>Contains</b> needs at least ${d.too_short} characters `
      + '(shorter ones match too much of the dictionary). Type more, or use <b>Starts with</b>.</p>';
    renderPagers();
    return;
  }
  el('wlSummary').textContent = `${fmt(d.total)}${d.total_capped ? '+' : ''} ${what} ${where}`
    + (d.total_capped ? ` (only the first ${fmt(d.total)} are listed; type more to narrow it down)` : '');
  if (!d.items.length){
    el('wlTableWrap').innerHTML = `<p class="prog-message">No ${what} ${escapeHtml(where)}.</p>`;
  } else {
    const confHead = letters && !letters.has_scores
      ? '<th title="No scores loaded yet (load_word_review.py)">Confidence</th>'
      : '<th title="AI confidence (0-100) that the word is genuine">Confidence</th>';
    el('wlTableWrap').innerHTML = `<table class="wl-table">
      <thead><tr><th>Word</th><th class="wl-num">Occurrences</th><th>Sample sentences</th>${confHead}
        <th title="Who is working on the word (the word queue)">Assigned to</th><th class="wl-icon-head">Hide</th><th class="wl-icon-head">Duplicate</th></tr></thead>
      <tbody>${d.items.map(rowHtml).join('')}</tbody></table>`;
  }
  renderPagers();
  if (!keepScroll) el('wlPage').scrollTop = 0;
}

function renderPagers(){
  const d = data;
  const html = `<button type="button" data-page="1" ${d.page <= 1 ? 'disabled' : ''} title="First page">«</button>
    <button type="button" data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''} title="Previous page">◀</button>
    <span class="wl-pageinfo">Page <input type="number" class="wl-pageinput" min="1" max="${d.pages}" value="${d.page}"
      aria-label="Page number"> of ${fmt(d.pages)}</span>
    <button type="button" data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''} title="Next page">▶</button>
    <button type="button" data-page="${d.pages}" ${d.page >= d.pages ? 'disabled' : ''} title="Last page">»</button>`;
  document.querySelectorAll('[data-pager]').forEach(p => { p.innerHTML = html; });
}

function goToPage(n){
  if (!data) return;
  n = Math.max(1, Math.min(data.pages, n || 1));
  if (n === state.page) return renderPagers();
  state.page = n;
  writeUrl();
  loadPage();
}

document.addEventListener('click', e => {
  const pg = e.target.closest('[data-pager] [data-page]');
  if (pg && !pg.disabled) return goToPage(+pg.dataset.page);
});
document.addEventListener('change', e => {
  if (e.target.classList.contains('wl-pageinput')) goToPage(parseInt(e.target.value, 10));
});
document.addEventListener('keydown', e => {
  if (e.target.classList && e.target.classList.contains('wl-pageinput') && e.key === 'Enter'){
    e.preventDefault();
    goToPage(parseInt(e.target.value, 10));
  }
});

el('wlTableWrap').addEventListener('click', e => {
  const more = e.target.closest('[data-more]');
  if (more){
    const list = more.previousElementSibling;
    const open = more.dataset.open === '1';
    list.querySelectorAll('.wl-sample').forEach((li, i) => { if (i >= SAMPLES_SHOWN) li.hidden = open; });
    more.dataset.open = open ? '' : '1';
    more.textContent = open ? `+${list.children.length - SAMPLES_SHOWN} more` : 'less';
    return;
  }
  const hide = e.target.closest('[data-hide]');
  if (hide && !hide.disabled) return toggleHidden(+hide.dataset.hide, hide);
  const dup = e.target.closest('[data-dup]');
  if (dup && !dup.disabled) return openDuplicate(+dup.dataset.dup);
  const take = e.target.closest('[data-assign], [data-release]');
  if (take && !take.disabled) return changeAssignment(take);
});

// ---------------------------------------------------------------- assigned to (word queue)
async function changeAssignment(btn){
  const id = +(btn.dataset.assign || btn.dataset.release);
  const w = findItem(id);
  if (!w) return;
  const taking = 'assign' in btn.dataset;
  btn.disabled = true;
  try {
    await api(`/api/words/${id}/${taking ? 'assign' : 'release'}`, 'POST');
    w.assignment = taking ? {status: 'editing', editor_id: me.id, editor_name: me.display_name,
                             reviewer_name: null, assigned_at: new Date().toISOString(), submitted_at: null} : null;
    updateRow(id);
  } catch(err){
    if (err instanceof AuthError) return;
    btn.disabled = false;
    flash(`Could not ${taking ? 'assign' : 'unassign'} ${escapeHtml(w.word)}: ${escapeHtml(err.message)}`, true);
    loadPage(true);   // someone else may have taken it meanwhile
  }
}

// ---------------------------------------------------------------- controls
// Search: lists the words beginning with what is typed (Starts with) or having it anywhere in them
// (Contains, 3+ characters), after a short pause. Emptying it goes back to the whole letter.
el('wlMatch').addEventListener('change', () => {
  state = {...state, match: el('wlMatch').value, page: 1};
  syncControls();
  writeUrl();
  if (state.prefix) loadPage();
});
el('wlPrefix').addEventListener('input', () => {
  clearTimeout(prefixTimer);
  prefixTimer = setTimeout(() => {
    const prefix = el('wlPrefix').value.trim();
    if (prefix === state.prefix) return;
    state = {...state, prefix, page: 1};
    writeUrl(true);
    loadPage();
  }, 300);
});
el('wlShow').addEventListener('change', () => { state = {...state, show: el('wlShow').value, page: 1}; writeUrl(); loadPage(); });
el('wlPageSize').addEventListener('change', () => {
  // Keep the first word on screen in view: go to the page that contains it.
  const first = (state.page - 1) * state.page_size;
  state.page_size = +el('wlPageSize').value;
  state.page = Math.floor(first / state.page_size) + 1;
  writeUrl();
  loadPage();
});

// ---------------------------------------------------------------- include / hide
function findItem(id){ return data && data.items.find(w => w.id === id); }

function updateRow(id){
  const w = findItem(id);
  const tr = document.querySelector(`.wl-table tr[data-id="${id}"]`);
  if (!w || !tr) return;
  const fresh = document.createElement('tbody');
  fresh.innerHTML = rowHtml(w);
  // Keep the samples expanded if they were.
  const wasOpen = tr.querySelector('[data-more][data-open="1"]');
  tr.replaceWith(fresh.firstElementChild);
  if (wasOpen) document.querySelector(`.wl-table tr[data-id="${id}"] [data-more]`)?.click();
}

async function toggleHidden(id, btn){
  const w = findItem(id);
  if (!w) return;
  btn.disabled = true;
  try {
    const r = await api(`/api/words/${id}/hidden`, 'PUT', {hidden: !w.is_hidden});
    Object.assign(w, {is_hidden: r.is_hidden, hidden_changed_at: r.hidden_changed_at,
                      hidden_changed_by_name: r.hidden_changed_by_name});
    // Hiding releases the word's open assignment (api/words.py _set_hidden).
    if (r.is_hidden && w.assignment && ['editing', 'review'].includes(w.assignment.status)) w.assignment = null;
    updateRow(id);
    adjustHiddenCount(w.word, r.is_hidden ? 1 : -1);
  } catch(err){
    if (err instanceof AuthError) return;
    btn.disabled = false;
    flash(`Could not ${w.is_hidden ? 'show' : 'hide'} ${escapeHtml(w.word)}: ${escapeHtml(err.message)}`, true);
  }
}

function letterEntry(word){
  if (!letters) return null;
  const c = word.charAt(0);
  return letters.vowels.find(x => x.letter === c) || letters.consonants.find(x => x.letter === c) || letters.other;
}

function adjustHiddenCount(word, delta){
  const x = letterEntry(word);
  if (x){ x.hidden = Math.max(0, x.hidden + delta); renderAlphabet(); }
}

// ---------------------------------------------------------------- duplicate
// The misread word's visible occurrences are copied to the correct spelling (created if new, in its
// alphabetical place); then, if ticked (it starts unticked), the misread word is hidden.
const dupOverlay = el('dupOverlay');
const dupInput = el('dupInput');
const dupPreviewEl = el('dupPreview');
const dupSaveBtn = el('dupSave');
let dupSource = null;
let dupPlan = null;
let dupSeq = 0;
let dupTimer = null;

function openDuplicate(id){
  const w = findItem(id);
  if (!canEdit || !w) return;
  dupSource = w;
  el('dupIntro').innerHTML = `Copies the visible occurrences of <span class="dup-word">${escapeHtml(w.word)}</span>`
    + `${w.iast ? ` (<i>${escapeHtml(w.iast)}</i>)` : ''} to the correct spelling below. A new word is added to the list in its alphabetical place.`;
  const hideBox = el('dupHide');
  hideBox.checked = false;   // the editor ticks it when the word is a misreading
  hideBox.disabled = w.is_complete || w.is_hidden;
  el('dupHideLabel').innerHTML = w.is_hidden
    ? `<span class="muted">${escapeHtml(w.word)} is already hidden</span>`
    : w.is_complete
    ? `<span class="muted">${escapeHtml(w.word)} is complete, so it can't be hidden</span>`
    : `Hide <span class="dup-word">${escapeHtml(w.word)}</span> (Mis-OCR'd word)?`;
  dupInput.value = w.word;
  dupMerge.checked = false;
  dupMergeRow.hidden = true;
  dupTarget.hidden = true;
  dupTarget.innerHTML = '';
  dupPlan = null;
  dupSaveBtn.disabled = true;
  dupPreviewEl.className = 'dup-preview';
  dupPreviewEl.textContent = 'Correct the spelling of the word.';
  dupOverlay.hidden = false;
  dupInput.focus();
  dupInput.select();
  refreshDuplicatePreview();   // the word's own spelling is a valid choice too (a separate homograph)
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
    const {merge, target_id} = dupChoice();
    const plan = await api(`/api/words/${dupSource.id}/duplicate-preview?word=${encodeURIComponent(text)}`
      + `&merge=${merge}` + (target_id ? `&target_id=${target_id}` : ''));
    if (seq !== dupSeq) return;
    dupPlan = plan;
    const head = plan.word
      ? `<span class="dup-word">${escapeHtml(plan.word)}</span>${plan.iast ? ` <i>${escapeHtml(plan.iast)}</i>` : ''}`
        + (plan.word !== text ? ' <span class="dup-converted">(converted from IAST)</span>' : '') : '';
    renderMergeChoice(plan);
    const body = duplicateSummary(plan);
    dupPreviewEl.className = 'dup-preview' + (plan.problem ? ' is-problem' : '');
    dupPreviewEl.innerHTML = (head ? head + '<br>' : '') + body;
    dupSaveBtn.disabled = !!plan.problem;
  } catch(err){
    if (err instanceof AuthError || seq !== dupSeq) return;
    dupPreviewEl.className = 'dup-preview is-problem';
    dupPreviewEl.textContent = 'Could not check the word: ' + err.message;
  }
}

// ---- merge choice (as on the word card, frontend/app.js): "Merge into the existing <word>",
// unticked by default; when the spelling has several words, which one.
const dupMergeRow = el('dupMergeRow'), dupMerge = el('dupMerge'), dupTarget = el('dupTarget');

function dupChoice(){
  const merge = !dupMergeRow.hidden && !dupMerge.disabled && dupMerge.checked;
  return {merge, target_id: merge && !dupTarget.hidden && dupTarget.value ? Number(dupTarget.value) : null};
}

function renderMergeChoice(p){
  const candidates = (p.existing || []).filter(e => e.id !== dupSource.id);
  // Shown whenever the spelling exists. Disabled when the only word with it is this word itself
  // (keeping its spelling): merging it into itself would do nothing.
  dupMergeRow.hidden = !(p.existing || []).length;
  dupMerge.disabled = !candidates.length;
  if (!candidates.length) dupMerge.checked = false;
  const word = `<span class="dup-word">${escapeHtml(p.word || '')}</span>`;
  el('dupMergeLabel').innerHTML = !candidates.length
    ? `Merge into the existing ${word} <span class="dup-merge-note">(nothing to merge into: this is the only ${word})</span>`
    : `Merge into the existing ${word}` + (candidates.length > 1 ? ` (${candidates.length} words have this spelling)` : '');
  dupMergeRow.title = candidates.length ? '' : 'This word is the only one with this spelling, so it can only be duplicated as a separate word';
  const several = dupMerge.checked && candidates.length > 1;
  if (several){
    const keep = dupTarget.value;
    dupTarget.innerHTML = '<option value="">Choose which one…</option>' + candidates.map(e =>
      `<option value="${e.id}">${escapeHtml(headwordText(p.word, e.homograph))}${e.is_hidden ? ' (hidden)' : ''}`
      + ` · ${fmt(e.occ_count)} occurrence${e.occ_count === 1 ? '' : 's'}`
      + (e.first_meaning ? ` · ${escapeHtml(e.first_meaning)}` : '') + '</option>').join('');
    if (candidates.some(e => String(e.id) === keep)) dupTarget.value = keep;
  }
  dupTarget.hidden = !several;
}

function duplicateSummary(p){
  const n = k => `${fmt(k)} occurrence${k === 1 ? '' : 's'}`;
  if (p.problem) return escapeHtml(p.problem);
  if (!p.merge){
    return p.exists
      ? `A separate word <span class="dup-word">${headwordHtml(p.word, p.new_homograph)}</span> will be made `
        + `(tick the box to merge into the existing one instead): ${n(p.to_add)} will be copied to it.`
      : `New word: ${n(p.to_add)} will be copied to it.`;
  }
  return `Merging into <span class="dup-word">${headwordHtml(p.word, p.target_homograph)}</span> `
    + `(${n(p.target_occurrence_count)}): ${n(p.to_add)} will be added`
    + (p.already_there ? `, ${fmt(p.already_there)} already there.` : '.');
}

dupMerge.addEventListener('change', () => { clearTimeout(dupTimer); refreshDuplicatePreview(); });
dupTarget.addEventListener('change', () => { clearTimeout(dupTimer); refreshDuplicatePreview(); });

async function saveDuplicate(){
  if (!dupSource || !dupPlan || dupPlan.problem) return;
  const src = dupSource;
  const hideAfter = el('dupHide').checked && !el('dupHide').disabled;
  dupSaveBtn.disabled = true;
  let r;
  try {
    r = await api(`/api/words/${src.id}/duplicate`, 'POST', {word: dupInput.value, ...dupChoice()});
  } catch(err){
    if (err instanceof AuthError) return;
    dupPreviewEl.className = 'dup-preview is-problem';
    dupPreviewEl.textContent = 'Could not duplicate: ' + err.message;
    return;
  }
  closeDuplicate();
  const occ = k => `${fmt(k)} occurrence${k === 1 ? '' : 's'}`;
  let msg = r.created
    ? `Created <b class="dup-word">${headwordHtml(r.word, r.homograph)}</b> with ${occ(r.added)} copied from ${escapeHtml(src.word)}`
    : `Added ${occ(r.added)} of ${escapeHtml(src.word)} to <b class="dup-word">${headwordHtml(r.word, r.homograph)}</b>`
      + (r.already_there ? ` (${fmt(r.already_there)} already there)` : '');
  let isError = false;
  if (hideAfter){
    try {
      const h = await api(`/api/words/${src.id}/hidden`, 'PUT', {hidden: true});
      Object.assign(src, {is_hidden: true, hidden_changed_at: h.hidden_changed_at, hidden_changed_by_name: h.hidden_changed_by_name});
      adjustHiddenCount(src.word, 1);
      msg += `, and hid ${escapeHtml(src.word)}`;
    } catch(err){
      if (err instanceof AuthError) return;
      msg += `, but could not hide ${escapeHtml(src.word)}: ${escapeHtml(err.message)}`;
      isError = true;
    }
  }
  msg += `. <button type="button" class="wl-link" data-locate="${r.id}">Show ${headwordHtml(r.word, r.homograph)} in the list</button>`;
  if (r.created){
    const x = letterEntry(r.word);
    if (x) x.count += 1;
    renderAlphabet();
  }
  await loadPage(true);   // the new word may sort onto this page; the hidden flag changed
  flash(msg, isError, true);
}

async function locateWord(id){
  try {
    const loc = await api(`/api/wordlist/locate?word_id=${id}&page_size=${state.page_size}`);
    state = {...state, letter: loc.letter, prefix: '', show: 'all', page: loc.page};
    writeUrl();
    syncControls();
    renderAlphabet();
    await loadPage();
    const tr = document.querySelector(`.wl-table tr[data-id="${id}"]`);
    if (tr){
      tr.scrollIntoView({block: 'center'});
      tr.classList.add('is-flash');
      setTimeout(() => tr.classList.remove('is-flash'), 2500);
    }
    flash('');
  } catch(err){
    if (!(err instanceof AuthError)) flash('Could not find the word: ' + escapeHtml(err.message), true);
  }
}

el('wlFlash').addEventListener('click', e => {
  const b = e.target.closest('[data-locate]');
  if (b) locateWord(+b.dataset.locate);
});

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

// ---------------------------------------------------------------- live updates
// Other editors' hides and completions update the rows on screen. New words (duplicate entry) are
// not inserted under the reader's hands: the counts update and a notice offers to refresh.
let lettersTimer = null;
function refreshLettersSoon(){
  clearTimeout(lettersTimer);
  lettersTimer = setTimeout(() => loadLetters().catch(() => {}), 1000);
}

function handleLiveEvent(ev){
  if (ev.kind === 'resync'){ refreshLettersSoon(); return loadPage(true); }
  const byOther = me && ev.by_id !== me.id;
  if (ev.kind === 'word'){
    const w = findItem(ev.id);
    if (w && w.is_hidden !== ev.is_hidden){
      Object.assign(w, {is_hidden: ev.is_hidden, hidden_changed_at: ev.hidden_changed_at,
                        hidden_changed_by_name: ev.hidden_changed_by_name});
      updateRow(ev.id);
    }
    if (byOther) refreshLettersSoon();
    // Hiding or unhiding a word renumbers the other words of its spelling (homographs).
    if (data && data.items.some(x => x.word === ev.word && x.id !== ev.id)) loadPage(true);
  } else if (ev.kind === 'word_complete'){
    const w = findItem(ev.id);
    if (w){ w.is_complete = ev.is_complete; updateRow(ev.id); }
  } else if (ev.kind === 'word_assignment'){
    if (byOther && findItem(ev.word_id)) loadPage(true);   // taken, released, sent for review or done
  } else if (ev.kind === 'word_iast'){
    const w = findItem(ev.id);
    if (w){ w.iast = ev.iast; updateRow(ev.id); }
  } else if (ev.kind === 'word_duplicated' && ev.created && byOther){
    refreshLettersSoon();
    const x = letterEntry(ev.word);
    if (state.letter && x && x.letter === state.letter){
      flash(`${escapeHtml(ev.by_name)} added <span class="dup-word">${escapeHtml(ev.word)}</span> to this letter. `
        + '<button type="button" class="wl-link" data-refresh>Refresh the list</button>', false, true);
    }
  }
}

el('wlFlash').addEventListener('click', e => {
  if (e.target.closest('[data-refresh]')){ flash(''); loadPage(true); }
});

let liveEvents = null;
let liveConnectedOnce = false;

function startLiveUpdates(){
  const es = new EventSource('/api/events');
  liveEvents = es;
  es.addEventListener('open', () => {
    if (liveConnectedOnce){ refreshLettersSoon(); loadPage(true); }   // changes may have been missed
    liveConnectedOnce = true;
  });
  es.addEventListener('message', e => {
    try { handleLiveEvent(JSON.parse(e.data)); } catch(err){ /* ignore a malformed event */ }
  });
}

// Browsers allow only about 6 open connections to one server (over HTTP), and each tab's event
// stream holds one for as long as the tab is open, so with several tabs every further request
// would hang. A hidden tab therefore closes its stream, and reopens it (catching up) when shown.
document.addEventListener('visibilitychange', () => {
  if (!me) return;
  if (document.hidden){ if (liveEvents){ liveEvents.close(); liveEvents = null; } }
  else if (!liveEvents) startLiveUpdates();
});

// ---------------------------------------------------------------- start
async function start(){
  try {
    me = await api('/api/me');
  } catch(err){
    if (!(err instanceof AuthError)) showPageMessage('Could not reach the server.');
    return;
  }
  canEdit = (ROLE_RANK[me.role] || 0) >= ROLE_RANK.editor;
  el('wlUser').textContent = `${me.display_name} (${me.role.replace('_', ' ')})`;
  readUrl();
  syncControls();
  try {
    await loadLetters();
  } catch(err){
    if (!(err instanceof AuthError)) showPageMessage('Could not load the alphabet: ' + escapeHtml(err.message));
    return;
  }
  loadPage();
  startLiveUpdates();
}

start();

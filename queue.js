// Word queue page (editors and up): the words assigned to you, and for chief editors the words sent
// to them for review. An editor works on a word in the dictionary, then sends it for review to their
// chief editor (only once it meets the completion rules); the chief editor completes it or sends it
// back. Words are taken on the word list (Assigned to). History lists the work you have finished: words
// you sent for review, and for chief editors the words they completed. The API is api/queue.py.
const el = id => document.getElementById(id);
const box = el('queue');
// Keep in sync with ROLE_RANK in api/auth.py, frontend/app.js and frontend/wordlist.js.
const ROLE_RANK = {viewer: 1, editor: 2, chief_editor: 3, admin: 4};
const SUP_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
let me = null;
let queue = null;
let history = null;       // a page of GET /api/queue/history
let historyPage = 1;
let flash = {text: '', error: false};
let reloadTimer = null;

function escapeHtml(s){
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function formatWhen(iso){
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d) ? d.toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'}) : '';
}

const headwordText = (word, h) => word + (h ? String(h).replace(/\d/g, d => SUP_DIGITS[d]) : '');
const entryUrl = it => './?entry=' + encodeURIComponent(it.word) + (it.homograph ? `&id=${it.word_id}` : '');
const isChief = () => me && (ROLE_RANK[me.role] || 0) >= ROLE_RANK.chief_editor;

function showMessage(html){
  box.innerHTML = `<p class="prog-message">${html}</p>`;
}

// Calls the API; throws an Error with the server's message on failure.
async function api(path, method = 'GET', body){
  const res = await fetch(path, {method, credentials: 'same-origin',
    headers: body ? {'Content-Type': 'application/json'} : {}, body: body ? JSON.stringify(body) : undefined});
  if (res.status === 401){
    showMessage('Please <a href="./">log in</a> first, then open this page from your user menu.');
    throw new Error('Not logged in');
  }
  if (res.status === 403){
    showMessage('The word queue is for editors and chief editors. <a href="./">Back to the dictionary</a>');
    throw new Error('Forbidden');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok){
    let msg = data.detail;
    if (Array.isArray(msg)) msg = msg.map(d => d.msg).join('; ');
    throw new Error(msg || `Request failed (${res.status})`);
  }
  return data;
}

async function load(){
  try {
    [queue, history] = await Promise.all([api('/api/queue'), api('/api/queue/history?page=' + historyPage)]);
    historyPage = history.page;
  } catch(err){
    if (!['Not logged in', 'Forbidden'].includes(err.message)) showMessage('Could not load the queue: ' + escapeHtml(err.message));
    return;
  }
  render();
}

function wordCell(it){
  return `<a class="q-word" href="${entryUrl(it)}" target="_blank" rel="noopener" title="Open in the dictionary (new tab)">`
    + `${escapeHtml(headwordText(it.word, it.homograph))}</a>`
    + (it.iast ? `<div class="wl-iast">${escapeHtml(it.iast)}</div>` : '');
}

// Ready for review / completion, or what is still missing.
function readyCell(it){
  if (!it.problems.length) return '<span class="q-ready">Ready ✓</span>';
  return `<ul class="q-problems">${it.problems.map(p => `<li>${escapeHtml(p)}</li>`).join('')}</ul>`;
}

function myRow(it){
  const ready = !it.problems.length;
  let actions = '';
  if (it.status === 'review'){
    actions = `<span class="muted">With ${escapeHtml(it.reviewer_name || 'your chief editor')} for review</span>`;
  } else if (isChief()){
    // A chief editor (or admin) completes their own words directly.
    actions = `<button type="button" class="primary" data-complete="${it.word_id}" ${ready ? '' : 'disabled'}
      title="${ready ? 'Mark this word complete' : 'Fix what is listed first'}">Mark complete</button>`;
  } else {
    const chief = queue.chief_editor;
    const why = !chief ? 'You have no chief editor yet; ask an admin to set one in User management'
      : !ready ? 'Fix what is listed first' : `Send this word to ${chief.display_name} for review`;
    actions = `<button type="button" class="primary" data-submit="${it.word_id}" ${chief && ready ? '' : 'disabled'}
      title="${escapeHtml(why)}">Send for review</button>`;
  }
  if (it.status === 'editing'){
    actions += ` <button type="button" data-release="${it.word_id}" title="Give this word back, so someone else can take it">Unassign</button>`;
  }
  const stage = it.status === 'review' ? `Sent ${escapeHtml(formatWhen(it.submitted_at))}`
    : it.returned_at ? `Sent back ${escapeHtml(formatWhen(it.returned_at))}` : 'Editing';
  return `<tr><td>${wordCell(it)}</td><td class="muted">${escapeHtml(formatWhen(it.assigned_at))}</td>
    <td class="muted">${stage}</td><td>${readyCell(it)}</td><td class="q-actions">${actions}</td></tr>`;
}

function reviewRow(it){
  const ready = !it.problems.length;
  return `<tr><td>${wordCell(it)}</td><td>${escapeHtml(it.editor_name)}</td>
    <td class="muted">${escapeHtml(formatWhen(it.submitted_at))}</td><td>${readyCell(it)}</td>
    <td class="q-actions"><button type="button" class="primary" data-complete="${it.word_id}" ${ready ? '' : 'disabled'}
      title="${ready ? 'Mark this word complete' : 'It no longer meets the completion rules; fix it or send it back'}">Mark complete</button>
      <button type="button" data-return="${it.word_id}" title="Send this word back to ${escapeHtml(it.editor_name)}">Send back</button></td></tr>`;
}

// History: when you sent it, and where it is now (with the chief editor, completed, or reopened).
function historyRow(it){
  const stage = it.is_complete
    ? `<span class="q-ready">Completed ✓</span> <span class="muted">${escapeHtml(formatWhen(it.completed_at))}`
      + (it.completed_by_name && it.completed_by_name !== me.display_name ? ` by ${escapeHtml(it.completed_by_name)}` : '') + '</span>'
    : it.is_hidden ? '<span class="muted">Hidden</span>'
    : it.status === 'review' ? `<span class="muted">With ${escapeHtml(it.reviewer_name || 'your chief editor')} for review</span>`
    : '<span class="muted" title="Completed once, then reopened">Reopened</span>';
  const editor = isChief() ? `<td>${escapeHtml(it.editor_name) || '—'}</td>` : '';
  return `<tr><td>${wordCell(it)}</td>${editor}<td class="muted">${escapeHtml(formatWhen(it.submitted_at)) || '—'}</td>
    <td>${stage}</td></tr>`;
}

function historySection(){
  const h = history;
  const what = isChief() ? 'the words you sent for review or marked complete' : 'the words you sent for review';
  const counts = `${h.completed} completed` + (h.in_review ? `, ${h.in_review} waiting for review` : '');
  const pager = h.pages > 1 ? `<div class="q-pager">
      <button type="button" data-hpage="${h.page - 1}" ${h.page <= 1 ? 'disabled' : ''} title="Newer words">◀ Newer</button>
      <span>Page ${h.page} of ${h.pages}</span>
      <button type="button" data-hpage="${h.page + 1}" ${h.page >= h.pages ? 'disabled' : ''} title="Older words">Older ▶</button></div>` : '';
  const head = isChief() ? ['Word', 'Editor', 'Sent for review', 'Now'] : ['Word', 'Sent for review', 'Now'];
  return `<section class="prog-card">
      <div class="prog-label">History (${h.total})</div>
      ${h.total ? `<p class="prog-note">Newest first: ${what}. ${counts}.</p>${table(head, h.items.map(historyRow))}${pager}`
        : `<p class="prog-note">Nothing yet. Here you will see ${what}.</p>`}
    </section>`;
}

function table(head, rows){
  return `<div class="table-wrap"><table class="users-table queue-table"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody></table></div>`;
}

function render(){
  const q = queue;
  const chiefNote = isChief() ? ''
    : q.chief_editor ? `Your chief editor: <b>${escapeHtml(q.chief_editor.display_name)}</b>. `
    : '<span class="q-warn">You have no chief editor yet, so you can\'t send words for review. Ask an admin to set one in User management.</span> ';
  const review = isChief() ? `<section class="prog-card">
      <div class="prog-label">To review (${q.to_review.length})</div>
      ${q.to_review.length ? table(['Word', 'Editor', 'Sent', 'Ready', ''], q.to_review.map(reviewRow))
        : '<p class="prog-note">No words are waiting for your review.</p>'}
    </section>` : '';
  box.innerHTML = `
    ${flash.text ? `<div class="user-flash${flash.error ? ' is-error' : ''}">${escapeHtml(flash.text)}</div>` : ''}
    ${review}
    <section class="prog-card">
      <div class="prog-label">My words (${q.mine.length})</div>
      ${q.mine.length ? table(['Word', 'Assigned', 'Stage', 'Ready', ''], q.mine.map(myRow))
        : '<p class="prog-note">No words are assigned to you. Take words on the <a href="wordlist.html">Word list</a> with <b>Assign to me</b>.</p>'}
      <p class="prog-note">${chiefNote}Work on a word in the dictionary (Open it with its link). A word can be sent for review
        once it meets the completion rules: Prakrit IAST, grammar, at least one meaning, at least one locked occurrence, and every meaning used by a locked occurrence.</p>
    </section>
    ${historySection()}
    <div class="prog-foot"><span class="spacer"></span><button id="refreshBtn" type="button">Refresh</button></div>`;
  el('refreshBtn').addEventListener('click', load);
}

async function act(btn, path, body, okText){
  btn.disabled = true;
  try {
    await api(path, body ? 'PUT' : 'POST', body);
    flash = {text: okText, error: false};
  } catch(err){
    if (['Not logged in', 'Forbidden'].includes(err.message)) return;
    flash = {text: err.message, error: true};
  }
  await load();
}

box.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || b.disabled || !queue) return;
  if (b.dataset.hpage){ historyPage = +b.dataset.hpage; load(); return; }
  const find = id => [...queue.mine, ...queue.to_review].find(x => x.word_id === id);
  const name = id => { const it = find(id); return it ? headwordText(it.word, it.homograph) : 'the word'; };
  if (b.dataset.submit) act(b, `/api/words/${b.dataset.submit}/submit`, null, `Sent ${name(+b.dataset.submit)} for review`);
  else if (b.dataset.release) act(b, `/api/words/${b.dataset.release}/release`, null, `Unassigned ${name(+b.dataset.release)}`);
  else if (b.dataset.return) act(b, `/api/words/${b.dataset.return}/return`, null, `Sent ${name(+b.dataset.return)} back to its editor`);
  else if (b.dataset.complete) act(b, `/api/words/${b.dataset.complete}/complete`, {complete: true}, `Marked ${name(+b.dataset.complete)} complete`);
});

// Live updates: changes to a word in the queue or the history (edits in the dictionary change what is
// missing; a word may be completed or reopened), and words sent to this chief editor, reload the queue
// after a short pause.
function reloadSoon(){
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(load, 800);
}

let liveEvents = null;

function startLiveUpdates(){
  const es = new EventSource('/api/events');
  liveEvents = es;
  es.addEventListener('message', e => {
    let ev;
    try { ev = JSON.parse(e.data); } catch(err){ return; }
    if (!queue) return;
    const id = ev.word_id ?? ev.id;
    const listed = [...queue.mine, ...queue.to_review, ...(history ? history.items : [])].some(x => x.word_id === id);
    if (listed || ev.kind === 'word_assignment' || ev.kind === 'resync') reloadSoon();
  });
}

window.addEventListener('focus', reloadSoon);   // back from working on a word in the dictionary tab

// Browsers allow only about 6 open connections to one server (over HTTP), and each tab's event
// stream holds one for as long as the tab is open, so with several tabs every further request
// would hang. A hidden tab therefore closes its stream, and reopens it (catching up) when shown.
document.addEventListener('visibilitychange', () => {
  if (!me) return;
  if (document.hidden){ if (liveEvents){ liveEvents.close(); liveEvents = null; } }
  else if (!liveEvents){ startLiveUpdates(); reloadSoon(); }
});

async function start(){
  try {
    me = await api('/api/me');
  } catch(err){
    return;
  }
  await load();
  startLiveUpdates();
}

start();

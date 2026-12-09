// Progress page (chief editors and admins): completed words overall, today, this week and this
// month, for reporting. Admins also see each user's work (word queue) per period, and can download a
// CSV of every assigned word. The API refuses other roles (403); the page then says so.
const el = id => document.getElementById(id);
const box = el('progress');
let summaryText = '';

const fmt = n => Number(n).toLocaleString();

function escapeHtml(s){
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function percent(part, whole){
  if (!whole) return '0%';
  const p = 100 * part / whole;
  if (p > 0 && p < 0.01) return '<0.01%';   // never show real progress as 0
  return (p < 1 ? p.toFixed(2) : p.toFixed(1)) + '%';
}

// The period starts come as server-local timestamps; show their calendar date as the server sees it.
function serverDate(iso, opts){
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], opts);
}

function showMessage(html){
  box.innerHTML = `<p class="prog-message">${html}</p>`;
}

async function load(){
  let res;
  try {
    res = await fetch('/api/progress', {credentials: 'same-origin'});
  } catch(err){
    return showMessage('Could not reach the server.');
  }
  if (res.status === 401) return showMessage('Please <a href="./">log in</a> first, then open this page from your user menu.');
  if (res.status === 403) return showMessage('Only chief editors and admins can see the progress page. <a href="./">Back to the dictionary</a>');
  if (!res.ok) return showMessage(`Could not load the progress (${res.status}).`);
  render(await res.json());
  loadUsers();
}

// ---- admins: work by user ----
async function loadUsers(){
  let res;
  try {
    res = await fetch('/api/progress/users', {credentials: 'same-origin'});
  } catch(err){
    return;
  }
  if (res.status === 403) return;   // chief editors: no per-user table
  const slot = el('userProgress');
  if (!slot) return;
  if (!res.ok){
    slot.innerHTML = `<section class="prog-card"><p class="prog-note">Could not load the work by user (${res.status}).</p></section>`;
    return;
  }
  renderUsers(await res.json());
}

const ROLE_LABEL = {editor: 'Editor', chief_editor: 'Chief editor', admin: 'Admin', viewer: 'Viewer'};

function renderUsers(d){
  const day = {day: 'numeric', month: 'short'};
  const periods = [
    ['today', 'Today', serverDate(d.today_start, day)],
    ['week', 'This week', 'since ' + serverDate(d.week_start, day)],
    ['month', 'This month', serverDate(d.month_start, {month: 'long'})],
    ['all', 'All time', ''],
  ];
  const num = v => v === null || v === undefined ? '<span class="muted">—</span>' : (v ? fmt(v) : '<span class="muted">0</span>');
  const rows = d.users.map(u => {
    // Just the username; the name, role and chief editor are in its tooltip (chief editors' rows are tinted).
    const about = `${u.display_name} · ${ROLE_LABEL[u.role] || u.role}`
      + (u.role === 'editor' ? (u.chief_editor_name ? `, under ${u.chief_editor_name}` : ', no chief editor') : '')
      + (u.is_active ? '' : ' · removed');
    const cells = periods.map(([k]) => {
      const s = u.stats[k];
      return `<td class="pu-num pu-first">${num(s.assigned)}</td><td class="pu-num">${num(s.locked)}</td><td class="pu-num">${num(s.completed)}</td>`;
    }).join('');
    return `<tr class="pu-${u.role}"><td title="${escapeHtml(about)}"><b>${escapeHtml(u.username)}</b></td>${cells}</tr>`;
  }).join('');
  el('userProgress').innerHTML = `<section class="prog-card">
      <div class="prog-label">Work by user</div>
      <div class="table-wrap"><table class="users-table prog-users">
        <thead>
          <tr><th rowspan="2">User</th>
            ${periods.map(([, label, sub]) => `<th colspan="3" class="pu-period">${label}${sub ? `<span>${escapeHtml(sub)}</span>` : ''}</th>`).join('')}</tr>
          <tr>${periods.map(() => '<th class="pu-num pu-first">Assigned</th><th class="pu-num">Locked</th><th class="pu-num">Completed</th>').join('')}</tr>
        </thead>
        <tbody>${rows || '<tr><td colspan="13" class="muted">No editors or chief editors yet.</td></tr>'}</tbody>
      </table></div>
      <p class="prog-note"><b>Assigned</b>: words the user took in the word queue. <b>Locked</b> (editors): words they
        sent to their chief editor for review, which needs everything locked and filled in. <b>Completed</b>: for an
        editor, their words that were then marked complete; for a chief editor, the words they marked complete.
        A word counts once per user and period.</p>
      <div class="prog-foot"><span class="spacer"></span>
        <a class="header-btn" href="/api/progress/assignments.csv" download
           title="Every assigned word: who took it and when, when it was locked (sent for review), its chief editor, and when it was completed">Download CSV</a></div>
    </section>`;
}

function render(p){
  const asOf = new Date(p.as_of).toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'});
  const day = {day: 'numeric', month: 'short', year: 'numeric'};
  const todayLabel = serverDate(p.today_start, {weekday: 'short', ...day});
  const weekLabel = 'since ' + serverDate(p.week_start, {weekday: 'short', ...day});
  const monthLabel = serverDate(p.month_start, {month: 'long', year: 'numeric'});
  const share = p.words_to_do ? Math.min(100, 100 * p.completed / p.words_to_do) : 0;

  box.innerHTML = `
    <section class="prog-card prog-main">
      <div class="prog-label">Words completed</div>
      <div class="prog-big">${fmt(p.completed)} <span>of ${fmt(p.words_to_do)}</span></div>
      <div class="prog-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${share.toFixed(1)}">
        <div style="width:${share}%"></div></div>
      <div class="prog-sub">${percent(p.completed, p.words_to_do)} complete · ${fmt(p.hidden_words)} hidden words are not counted</div>
    </section>
    <div class="prog-grid">
      <section class="prog-card"><div class="prog-label">Completed today</div>
        <div class="prog-num">${fmt(p.completed_today)}</div><div class="prog-sub">${todayLabel}</div></section>
      <section class="prog-card"><div class="prog-label">This week</div>
        <div class="prog-num">${fmt(p.completed_this_week)}</div><div class="prog-sub">${weekLabel}</div></section>
      <section class="prog-card"><div class="prog-label">This month</div>
        <div class="prog-num">${fmt(p.completed_this_month)}</div><div class="prog-sub">${monthLabel}</div></section>
    </div>
    <section class="prog-card prog-occ">
      <div class="prog-label">Occurrences locked</div>
      <div><b>${fmt(p.locked_occurrences)}</b> of ${fmt(p.visible_occurrences)} visible occurrences
        (${percent(p.locked_occurrences, p.visible_occurrences)})</div>
    </section>
    <div class="prog-foot">
      <span>As of ${asOf}</span>
      <span class="spacer"></span>
      <button id="copySummaryBtn" type="button" title="Copy these numbers as plain text, e.g. for a report">Copy summary</button>
      <button id="refreshBtn" type="button">Refresh</button>
    </div>
    <p class="prog-note">A word counts in the period of its latest completion; a reopened word counts again only
      once it is completed again. Days, weeks (starting Monday) and months follow the server's clock.</p>
    <div id="userProgress"></div>`;

  summaryText = [
    `Prakrit Dictionary progress, as of ${asOf}`,
    `Words completed: ${fmt(p.completed)} of ${fmt(p.words_to_do)} (${percent(p.completed, p.words_to_do)})`,
    `Completed today (${todayLabel}): ${fmt(p.completed_today)}`,
    `Completed this week (${weekLabel}): ${fmt(p.completed_this_week)}`,
    `Completed this month (${monthLabel}): ${fmt(p.completed_this_month)}`,
    `Occurrences locked: ${fmt(p.locked_occurrences)} of ${fmt(p.visible_occurrences)} (${percent(p.locked_occurrences, p.visible_occurrences)})`,
  ].join('\n');

  el('refreshBtn').addEventListener('click', load);
  el('copySummaryBtn').addEventListener('click', copySummary);
}

async function copySummary(){
  const btn = el('copySummaryBtn');
  try {
    if (navigator.clipboard && window.isSecureContext){
      await navigator.clipboard.writeText(summaryText);
    } else {
      // Fallback for non-HTTPS origins (e.g. the LAN setup), where the async clipboard API is unavailable.
      const ta = document.createElement('textarea');
      ta.value = summaryText;
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) throw new Error('clipboard not available');
    }
    btn.textContent = 'Copied ✓';
  } catch(err){
    btn.textContent = 'Could not copy';
  }
  setTimeout(() => { if (btn.isConnected) btn.textContent = 'Copy summary'; }, 1500);
}

load();

// Progress page (chief editors and admins): completed words overall, today, this week and this
// month, for reporting. The API refuses other roles (403); the page then says so.
const el = id => document.getElementById(id);
const box = el('progress');
let summaryText = '';

const fmt = n => Number(n).toLocaleString();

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
      once it is completed again. Days, weeks (starting Monday) and months follow the server's clock.</p>`;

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

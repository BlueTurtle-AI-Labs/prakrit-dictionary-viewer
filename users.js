// User management page (admins only): add users, change their role or password, remove and restore
// them. Removing deactivates the account (their name stays on the work they did); the admin must type
// "Remove <username>" to confirm, and can't remove themselves. Each editor works under a chief
// editor, who reviews the words they send from their word queue. The API refuses other roles (403).
const el = id => document.getElementById(id);
const box = el('users');
const ROLES = [['viewer', 'Viewer'], ['editor', 'Editor'], ['chief_editor', 'Chief editor'], ['admin', 'Admin']];
const ROLE_HELP = 'Viewer: browse, copy and export completed words. Editor: + edit, lock, hide and duplicate, take '
  + 'words and send them to their chief editor for review. Chief editor: + review and mark words complete, progress '
  + 'page. Admin: + this page.';
let users = [];
let meId = null;
let flash = '';   // one-line result of the last action, shown above the list

function escapeHtml(s){
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function formatWhen(iso){
  if (!iso) return 'never';
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'});
}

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
  const data = await res.json().catch(() => ({}));
  if (!res.ok){
    let msg = data.detail;
    if (Array.isArray(msg)) msg = msg.map(d => d.msg).join('; ');   // validation errors
    throw new Error(msg || `Request failed (${res.status})`);
  }
  return data;
}

async function load(){
  let res;
  try {
    res = await fetch('/api/users', {credentials: 'same-origin'});
  } catch(err){
    return showMessage('Could not reach the server.');
  }
  if (res.status === 401) return showMessage('Please <a href="./">log in</a> first, then open this page from your user menu.');
  if (res.status === 403) return showMessage('Only admins can manage users. <a href="./">Back to the dictionary</a>');
  if (!res.ok) return showMessage(`Could not load the users (${res.status}).`);
  const data = await res.json();
  users = data.users;
  meId = data.me;
  render();
}

function roleSelect(u){
  const self = u.id === meId;
  return `<select class="role-select" data-id="${u.id}" ${self ? 'disabled title="You can\'t change your own role"' : ''}>`
    + ROLES.map(([v, label]) => `<option value="${v}"${u.role === v ? ' selected' : ''}>${label}</option>`).join('')
    + '</select>';
}

// An editor's chief editor (reviews the words they send). Other roles have none.
function chiefOptions(selected){
  const chiefs = users.filter(c => c.is_active && c.role === 'chief_editor');
  return `<option value="">— none —</option>` + chiefs.map(c =>
    `<option value="${c.id}"${c.id === selected ? ' selected' : ''}>${escapeHtml(c.display_name)}</option>`).join('');
}

function chiefSelect(u){
  if (u.role !== 'editor') return '<span class="muted">—</span>';
  return `<select class="chief-select${u.chief_editor_id ? '' : ' is-missing'}" data-id="${u.id}"
    title="${u.chief_editor_id ? 'Reviews the words this editor sends' : 'No chief editor: this editor can\'t send words for review'}">`
    + chiefOptions(u.chief_editor_id) + '</select>';
}

function userRow(u){
  const self = u.id === meId;
  return `<tr>
    <td><b>${escapeHtml(u.username)}</b>${self ? ' <span class="you-tag">you</span>' : ''}</td>
    <td><input class="name-input user-input" data-id="${u.id}" value="${escapeHtml(u.display_name)}" maxlength="100"
         title="Shown next to this user's edits"></td>
    <td>${roleSelect(u)}</td>
    <td>${chiefSelect(u)}</td>
    <td class="muted">${escapeHtml(formatWhen(u.last_login_at))}</td>
    <td class="user-actions">
      <button type="button" data-password="${u.id}">Set password</button>
      <button type="button" class="danger-text" data-remove="${u.id}" ${self ? 'disabled title="You can\'t remove yourself"' : ''}>Remove</button>
    </td></tr>`;
}

function render(){
  const active = users.filter(u => u.is_active);
  const removed = users.filter(u => !u.is_active);
  box.innerHTML = `
    ${flash ? `<div class="user-flash">${escapeHtml(flash)}</div>` : ''}
    <section class="prog-card">
      <div class="prog-label">Users (${active.length})</div>
      <div class="table-wrap"><table class="users-table">
        <thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Chief editor</th><th>Last login</th><th></th></tr></thead>
        <tbody>${active.map(userRow).join('')}</tbody>
      </table></div>
      <p class="prog-note">${ROLE_HELP} Changes to the name and role are saved at once.</p>
    </section>

    <section class="prog-card">
      <div class="prog-label">Add a user</div>
      <form id="addForm" class="add-user" autocomplete="off">
        <label>Username<input id="newUsername" class="user-input" maxlength="40" required placeholder="e.g. asha"
               pattern="[A-Za-z0-9._\\-]{2,40}" title="2-40 letters, digits, dots, dashes or underscores"></label>
        <label>Name<input id="newName" class="user-input" maxlength="100" required placeholder="e.g. Dr. Asha Rao"></label>
        <label>Role<select id="newRole">${ROLES.map(([v, label]) => `<option value="${v}"${v === 'editor' ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
        <label id="newChiefRow">Chief editor<select id="newChief">${chiefOptions(null)}</select></label>
        <label>Password<span class="pw-row"><input id="newPassword" class="user-input" type="text" minlength="8" maxlength="200"
               required autocomplete="new-password"><button type="button" id="newGenerate">Generate</button></span></label>
        <div class="add-user-foot">
          <span id="addError" class="user-error" aria-live="polite"></span>
          <button type="submit" class="primary">Add user</button>
        </div>
      </form>
      <p class="prog-note">Give the user their username and password; they can't change the password themselves, so set a new one here when needed.</p>
    </section>

    ${removed.length ? `<section class="prog-card">
      <div class="prog-label">Removed users (${removed.length})</div>
      <p class="prog-note">They can't log in. Their name stays on the work they did. Restore brings the account back with its old password.</p>
      <ul class="removed-users">${removed.map(u => `<li><span><b>${escapeHtml(u.username)}</b> · ${escapeHtml(u.display_name)}</span>
        <button type="button" data-restore="${u.id}">Restore</button></li>`).join('')}</ul>
    </section>` : ''}`;
  wire();
}

function setFlash(text){
  flash = text;
}

async function run(action, okText){
  try {
    await action();
    setFlash(okText);
  } catch(err){
    if (err.message === 'Not logged in') return;
    setFlash('Could not save: ' + err.message);
  }
  await load();
}

function wire(){
  box.querySelectorAll('.role-select').forEach(sel => sel.addEventListener('change', () => {
    const u = users.find(x => x.id === +sel.dataset.id);
    run(() => api(`/api/users/${u.id}`, 'PUT', {role: sel.value}), `${u.username} is now ${sel.selectedOptions[0].text.toLowerCase()}`);
  }));
  box.querySelectorAll('.chief-select').forEach(sel => sel.addEventListener('change', () => {
    const u = users.find(x => x.id === +sel.dataset.id);
    const chief = sel.value ? +sel.value : null;
    run(() => api(`/api/users/${u.id}`, 'PUT', {chief_editor_id: chief}),
        chief ? `${u.username} now works under ${sel.selectedOptions[0].text}` : `${u.username} has no chief editor now`);
  }));
  // Only editors have a chief editor.
  el('newRole').addEventListener('change', () => { el('newChiefRow').hidden = el('newRole').value !== 'editor'; });
  box.querySelectorAll('.name-input').forEach(inp => inp.addEventListener('change', () => {
    const u = users.find(x => x.id === +inp.dataset.id);
    run(() => api(`/api/users/${u.id}`, 'PUT', {display_name: inp.value}), `Saved the name of ${u.username}`);
  }));
  box.querySelectorAll('[data-password]').forEach(b => b.addEventListener('click', () => openPassword(+b.dataset.password)));
  box.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', () => openRemove(+b.dataset.remove)));
  box.querySelectorAll('[data-restore]').forEach(b => b.addEventListener('click', () => {
    const u = users.find(x => x.id === +b.dataset.restore);
    run(() => api(`/api/users/${u.id}/restore`, 'POST'), `Restored ${u.username}`);
  }));
  el('newGenerate').addEventListener('click', () => { el('newPassword').value = generatePassword(); });
  el('addForm').addEventListener('submit', async e => {
    e.preventDefault();
    const body = {username: el('newUsername').value.trim(), display_name: el('newName').value,
                  role: el('newRole').value, password: el('newPassword').value,
                  chief_editor_id: el('newRole').value === 'editor' && el('newChief').value ? +el('newChief').value : null};
    try {
      await api('/api/users', 'POST', body);
    } catch(err){
      if (err.message !== 'Not logged in') el('addError').textContent = err.message;
      return;
    }
    setFlash(`Added ${body.username}. Their password: ${body.password}`);
    await load();
  });
}

// A readable random password (no look-alike characters).
function generatePassword(){
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, b => chars[b % chars.length]).join('');
}

// ---- remove: the admin types "Remove <username>" ----
let removeTarget = null;

function openRemove(id){
  const u = users.find(x => x.id === id);
  if (!u || u.id === meId) return;
  removeTarget = u;
  el('removeIntro').innerHTML = `<b>${escapeHtml(u.username)}</b> (${escapeHtml(u.display_name)}) will no longer be able to log in, `
    + 'and is logged out at once. Their name stays on the work they did. You can restore them later.';
  el('removePhrase').textContent = `Remove ${u.username}`;
  el('removeInput').value = '';
  el('removeConfirm').disabled = true;
  el('removeOverlay').hidden = false;
  el('removeInput').focus();
}

function closeRemove(){
  el('removeOverlay').hidden = true;
  removeTarget = null;
}

el('removeInput').addEventListener('input', () => {
  el('removeConfirm').disabled = !removeTarget || el('removeInput').value.trim() !== `Remove ${removeTarget.username}`;
});
el('removeCancel').addEventListener('click', closeRemove);
el('removeForm').addEventListener('submit', e => {
  e.preventDefault();
  const u = removeTarget;
  if (!u || el('removeConfirm').disabled) return;
  const confirm = el('removeInput').value;
  closeRemove();
  run(() => api(`/api/users/${u.id}/remove`, 'POST', {confirm}), `Removed ${u.username}`);
});

// ---- set password ----
let passwordTarget = null;

function openPassword(id){
  const u = users.find(x => x.id === id);
  if (!u) return;
  passwordTarget = u;
  el('passwordIntro').innerHTML = `For <b>${escapeHtml(u.username)}</b> (${escapeHtml(u.display_name)}). `
    + 'Tell them the new password; the old one stops working at once.';
  el('passwordInput').value = '';
  el('passwordError').textContent = '';
  el('passwordOverlay').hidden = false;
  el('passwordInput').focus();
}

function closePassword(){
  el('passwordOverlay').hidden = true;
  passwordTarget = null;
}

el('passwordGenerate').addEventListener('click', () => { el('passwordInput').value = generatePassword(); });
el('passwordCancel').addEventListener('click', closePassword);
el('passwordForm').addEventListener('submit', async e => {
  e.preventDefault();
  const u = passwordTarget, password = el('passwordInput').value;
  if (!u) return;
  try {
    await api(`/api/users/${u.id}`, 'PUT', {password});
  } catch(err){
    if (err.message !== 'Not logged in') el('passwordError').textContent = err.message;
    return;
  }
  closePassword();
  setFlash(`New password for ${u.username}: ${password}`);
  await load();
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!el('removeOverlay').hidden) closeRemove();
  if (!el('passwordOverlay').hidden) closePassword();
});

load();

const state = {
  view: 'profiles',
  search: '',
  folder: 'all',
  statusFilter: 'all',
  osFilter: 'all',
  page: 1,
  pageSize: 50,
  totalPages: 1,
  presets: { platforms: [], osPresets: [], timezones: [] },
  editingFp: null,
  editPlatform: '',
  bulkPlatform: '',
  selectedIds: new Set(),
  currentItems: [],
  hiddenCols: new Set()
};

const $ = (id) => document.getElementById(id);

function showToast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.style.borderColor = isError ? '#ef4444' : '#2bb593';
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

function openModal(id) { $(id).classList.remove('hidden'); }
function closeModal(id) { $(id).classList.add('hidden'); }
function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function maskProxy(raw) {
  return raw ? raw.replace(/:\/\/([^:]+):([^@]+)@/, '://$1:***@') : '';
}
function formatLastRun(iso) {
  if (!iso) return 'Never';
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (diff < 1) return 'Just now';
  if (diff < 60) return `${diff}m ago`;
  if (diff < 1440) return `${Math.floor(diff / 60)}h ago`;
  return new Date(iso).toLocaleDateString();
}

document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => closeModal(btn.dataset.close));
});

// Modal Tabs
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    $(btn.dataset.tab).classList.add('active');
  });
});

// Theme Switcher (Light / Dark)
function applyTheme(theme) {
  const isLight = theme === 'light';
  document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');
  $('theme-icon-sun').classList.toggle('hidden', !isLight);
  $('theme-icon-moon').classList.toggle('hidden', isLight);
  $('theme-label').textContent = isLight ? 'Dark mode' : 'Light mode';
  localStorage.setItem('adb_theme', isLight ? 'light' : 'dark');
}
applyTheme(localStorage.getItem('adb_theme') || 'dark');
$('btn-theme-toggle').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

// Responsive Sidebar Drawer
function closeMobileSidebar() {
  $('sidebar').classList.remove('open');
  $('sidebar-backdrop').classList.add('hidden');
}
$('btn-sidebar-toggle').addEventListener('click', () => {
  const isOpen = $('sidebar').classList.toggle('open');
  $('sidebar-backdrop').classList.toggle('hidden', !isOpen);
});
$('sidebar-backdrop').addEventListener('click', closeMobileSidebar);

// View Switching
function switchView(viewName) {
  closeMobileSidebar();
  state.view = viewName;
  document.querySelectorAll('.side-item[data-view]').forEach(b => {
    b.classList.toggle('active', b.dataset.view === viewName);
  });
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  $(`view-${viewName}`).classList.add('active');

  if (viewName === 'profiles') refreshProfiles();
  else if (viewName === 'proxies') refreshProxies();
  else if (viewName === 'extensions') refreshExtensions();
  else if (viewName === 'browsers') refreshBrowserInfo();
  else if (viewName === 'sync') refreshSyncView();
  else if (viewName === 'sync-groups') refreshSyncGroups();
  else if (viewName === 'warmup') refreshWarmupView();
  else if (viewName === 'autologin') refreshAutoLoginView();
  else if (viewName === 'autopublish') refreshAutoPublishView();
  else if (viewName === 'autodm') refreshAutoDmView();
  else if (viewName === 'local-api') refreshLocalApi();
  else if (viewName === 'trash') refreshTrash();
}

document.querySelectorAll('.side-item[data-view]').forEach(btn => {
  btn.addEventListener('click', () => {
    if (btn.dataset.view === 'profiles') state.folder = 'all';
    switchView(btn.dataset.view);
  });
});

// Popovers
$('btn-filters').addEventListener('click', (e) => {
  e.stopPropagation();
  $('popover-columns').classList.add('hidden');
  $('popover-filters').classList.toggle('hidden');
});
$('btn-columns').addEventListener('click', (e) => {
  e.stopPropagation();
  $('popover-filters').classList.add('hidden');
  $('popover-columns').classList.toggle('hidden');
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.popover-wrap')) {
    $('popover-filters').classList.add('hidden');
    $('popover-columns').classList.add('hidden');
  }
});

$('popover-columns').addEventListener('change', (e) => {
  const cb = e.target.closest('input[data-col]');
  if (!cb) return;
  if (cb.checked) state.hiddenCols.delete(cb.dataset.col);
  else state.hiddenCols.add(cb.dataset.col);
  localStorage.setItem('adb_hidden_cols', JSON.stringify(Array.from(state.hiddenCols)));
  applyColumnVisibility();
});

function applyColumnVisibility() {
  document.querySelectorAll('[data-col]').forEach(el => {
    if (el.tagName === 'INPUT') return;
    el.classList.toggle('hidden-col', state.hiddenCols.has(el.dataset.col));
  });
}

// --- PROFILES ---
let refreshSeq = 0;
async function refreshProfiles() {
  const seq = ++refreshSeq;
  const res = await window.api.listProfiles({
    search: state.search,
    folder: state.folder,
    osFilter: state.osFilter,
    statusFilter: state.statusFilter,
    page: state.page,
    pageSize: state.pageSize
  });
  if (seq !== refreshSeq) return;

  state.currentItems = res.items;
  state.totalPages = res.totalPages;
  state.page = res.page;

  $('count-profiles').textContent = res.activeTotal;
  $('count-proxies').textContent = res.proxyCount;
  $('count-extensions').textContent = res.extensionCount;
  $('count-trash').textContent = res.trashCount;

  $('profiles-heading').textContent = state.folder === 'all' ? 'All profiles' : state.folder;
  $('profiles-subcount').textContent = `${res.total} profiles`;
  const runCount = Number(res.runningCount) || 0;
  $('running-pill').textContent = `${runCount} running`;
  $('running-pill').classList.toggle('hidden', runCount === 0);
  $('btn-stop-all').classList.toggle('hidden', runCount === 0);
  $('page-info').textContent = `Showing ${res.items.length} of ${res.total} profiles`;
  $('page-num').textContent = `${res.page} / ${res.totalPages}`;

  renderFolders(res.folders);
  renderProfileTable(res.items);
  applyColumnVisibility();
  updateBulkBar();
}

function renderFolders(folders) {
  const list = $('folder-list');
  list.innerHTML = '';
  folders.forEach(f => {
    const row = document.createElement('div');
    row.className = `folder-item ${state.view === 'profiles' && state.folder === f.name ? 'active' : ''}`;
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');

    const delHtml = f.name !== 'Ungrouped'
      ? `<button class="folder-del-btn" type="button" title="Delete folder ${escapeHtml(f.name)}" aria-label="Delete folder ${escapeHtml(f.name)}">&times;</button>`
      : '';

    row.innerHTML = `
      <span class="side-left" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
        <svg width="14" height="14" style="flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(f.name)}</span>
      </span>
      <span class="folder-right">
        ${delHtml}
        <span class="side-count">${f.count}</span>
      </span>`;

    const selectFolder = () => {
      state.folder = f.name;
      state.page = 1;
      switchView('profiles');
    };
    row.onclick = selectFolder;
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectFolder();
      }
    });

    const delBtn = row.querySelector('.folder-del-btn');
    if (delBtn) {
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        pendingDeleteFolder = f.name;
        $('delete-folder-message').textContent = `Delete folder "${f.name}"? All profiles inside it will be moved to Ungrouped.`;
        openModal('modal-delete-folder');
      });
    }

    // Drag-and-drop filing
    row.addEventListener('dragover', (e) => { e.preventDefault(); row.classList.add('drag-over'); });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', async (e) => {
      e.preventDefault();
      row.classList.remove('drag-over');
      const profileId = e.dataTransfer.getData('text/plain');
      if (profileId) {
        await window.api.updateProfile(profileId, { folder: f.name });
        showToast(`Moved profile to ${f.name}`);
        refreshProfiles();
      }
    });
    list.appendChild(row);
  });
}

function renderProfileTable(items) {
  const tbody = $('profile-tbody');
  tbody.innerHTML = '';

  if (!items.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9">
          <div class="empty-state">
            <h3>Your profiles will live here</h3>
            <p>Each profile is its own device with its own proxy, cookies and storage. Make one, or Quick create a batch.</p>
            <button id="btn-empty-new" class="btn btn-teal" type="button">+ New profile</button>
          </div>
        </td>
      </tr>`;
    $('btn-empty-new').onclick = () => openProfileModal(null);
    return;
  }

  const frag = document.createDocumentFragment();
  items.forEach(p => {
    const safeId = escapeHtml(p.id);
    const fp = p.fingerprint || {};
    const checked = state.selectedIds.has(p.id) ? 'checked' : '';
    const tagsHtml = (p.tags || []).map(t => `<span class="tag-pill">${escapeHtml(t)}</span>`).join('');
    const plat = state.presets.platforms.find(x => x.id === p.platform);
    const platBadge = plat
      ? `<span class="plat-badge ${plat.darkText ? 'dark-text' : ''}" style="background:${escapeHtml(plat.color)}" title="${escapeHtml(plat.name)}">${escapeHtml(plat.short)}</span>`
      : '';
    const tr = document.createElement('tr');
    tr.dataset.profileId = p.id;
    tr.draggable = true;
    tr.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', p.id));

    tr.innerHTML = `
      <td class="col-check"><input type="checkbox" class="row-check" data-id="${safeId}" ${checked} /></td>
      <td>
        <div class="name-with-plat">
          ${platBadge}
          <div>
            <div><strong>${escapeHtml(p.name)}</strong></div>
            <div class="muted">${escapeHtml(p.notes || p.statusLabel || p.id)}</div>
          </div>
        </div>
      </td>
      <td data-col="folder"><span class="muted">${escapeHtml(p.folder || 'Ungrouped')}</span></td>
      <td data-col="tags">${tagsHtml || '<span class="muted">—</span>'}</td>
      <td data-col="proxy"><span class="muted">${p.proxy ? escapeHtml(maskProxy(p.proxy)) : 'Direct'}</span></td>
      <td data-col="os">
        <div>${escapeHtml(fp.osLabel || fp.osPreset || 'Unknown')}</div>
        <div class="muted">${escapeHtml(fp.deviceLabel ? `${fp.deviceLabel}${fp.timezone ? ' · ' + fp.timezone : ''}` : (fp.timezone || ''))}</div>
      </td>
      <td data-col="status"><span class="badge ${p.running ? 'badge-run' : 'badge-stop'}">${p.running ? 'Running' : 'Stopped'}</span></td>
      <td data-col="lastrun"><span class="muted">${formatLastRun(p.lastUsedAt)}</span></td>
      <td>
        <div class="toolbar" style="flex-wrap:nowrap;">
          ${p.running
            ? `<button class="btn btn-danger btn-sm" data-act="stop" data-id="${safeId}">Stop</button>`
            : `<button class="btn btn-teal btn-sm" data-act="launch" data-id="${safeId}">Launch</button>`}
          <button class="btn btn-dark btn-sm" data-act="edit" data-id="${safeId}">Edit</button>
          <button class="btn btn-dark btn-sm" data-act="clone" data-id="${safeId}">Clone</button>
          <button class="btn btn-danger btn-sm" data-act="delete" data-id="${safeId}">Del</button>
        </div>
      </td>
    `;
    frag.appendChild(tr);
  });
  tbody.appendChild(frag);
}

function updateBulkBar() {
  const count = state.selectedIds.size;
  $('bulk-bar').classList.toggle('hidden', count === 0);
  $('bulk-selected-count').textContent = `${count} selected`;
  $('select-all').checked = state.currentItems.length > 0 && state.currentItems.every(p => state.selectedIds.has(p.id));
}

$('profile-tbody').addEventListener('change', (e) => {
  const cb = e.target.closest('.row-check');
  if (!cb) return;
  if (cb.checked) state.selectedIds.add(cb.dataset.id);
  else state.selectedIds.delete(cb.dataset.id);
  updateBulkBar();
});

$('select-all').addEventListener('change', (e) => {
  const checked = e.target.checked;
  state.currentItems.forEach(p => {
    if (checked) state.selectedIds.add(p.id);
    else state.selectedIds.delete(p.id);
  });
  document.querySelectorAll('#profile-tbody .row-check').forEach((cb) => {
    cb.checked = checked;
  });
  updateBulkBar();
});

$('profile-tbody').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  const id = btn.dataset.id;
  const profile = state.currentItems.find(x => x.id === id);
  if (!profile) return;

  try {
    if (act === 'launch') {
      btn.disabled = true;
      btn.textContent = 'Launching...';
      await window.api.launchProfile(id);
      showToast(`Launched ${profile.name}`);
      refreshProfiles();
    } else if (act === 'stop') {
      btn.disabled = true;
      btn.textContent = 'Stopping...';
      await window.api.stopProfile(id);
      showToast(`Stopped ${profile.name}`);
      refreshProfiles();
    } else if (act === 'clone') {
      btn.disabled = true;
      await window.api.cloneProfile(id);
      showToast(`Cloned ${profile.name}`);
      refreshProfiles();
    } else if (act === 'delete') {
      btn.disabled = true;
      state.selectedIds.delete(id);
      await window.api.deleteProfile(id);
      showToast(`Moved ${profile.name} to Recycle bin`);
      refreshProfiles();
    } else if (act === 'edit') {
      openProfileModal(profile);
    }
  } catch (err) {
    btn.disabled = false;
    if (act === 'launch') btn.textContent = 'Launch';
    else if (act === 'stop') btn.textContent = 'Stop';
    showToast(err.message || 'Action failed', true);
  }
});

$('btn-stop-all').addEventListener('click', async () => {
  await window.api.stopAllProfiles();
  showToast('Stopped all running profiles');
  refreshProfiles();
});

// Toolbar Actions
$('btn-new-profile').addEventListener('click', () => openProfileModal(null));
$('btn-quick-create').addEventListener('click', async () => {
  const btn = $('btn-quick-create');
  btn.disabled = true;
  try {
    const p = await window.api.createProfile({ folder: state.folder === 'all' ? 'Ungrouped' : state.folder });
    showToast(`Quick created ${p.name}`);
    refreshProfiles();
  } catch (err) {
    showToast(err.message || 'Quick create failed', true);
  } finally {
    btn.disabled = false;
  }
});
$('btn-import').addEventListener('click', async () => {
  const res = await window.api.importProfiles();
  if (!res.canceled) {
    showToast(`Imported ${res.count} profiles`);
    refreshProfiles();
  }
});

let pendingDeleteFolder = '';

$('btn-add-folder').addEventListener('click', () => {
  $('folder-name-input').value = '';
  openModal('modal-folder');
  setTimeout(() => $('folder-name-input').focus(), 20);
});

async function submitNewFolder() {
  const name = $('folder-name-input').value.trim();
  if (!name) {
    showToast('Please enter a folder name', true);
    return;
  }
  try {
    await window.api.createFolder(name);
    closeModal('modal-folder');
    showToast(`Created folder "${name}"`);
    refreshProfiles();
  } catch (err) {
    showToast(err.message || 'Failed to create folder', true);
  }
}

$('btn-save-folder').addEventListener('click', submitNewFolder);
$('folder-name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitNewFolder();
  }
});

$('btn-confirm-delete-folder').addEventListener('click', async () => {
  if (!pendingDeleteFolder) return;
  const target = pendingDeleteFolder;
  pendingDeleteFolder = '';
  try {
    await window.api.deleteFolder(target);
    closeModal('modal-delete-folder');
    if (state.folder === target) state.folder = 'all';
    showToast(`Deleted folder "${target}"`);
    refreshProfiles();
  } catch (err) {
    showToast(err.message || 'Failed to delete folder', true);
  }
});

// Bulk Bar
$('btn-bulk-deselect').addEventListener('click', () => {
  state.selectedIds.clear();
  document.querySelectorAll('#profile-tbody .row-check').forEach((cb) => { cb.checked = false; });
  updateBulkBar();
});
$('btn-bulk-launch').addEventListener('click', async () => {
  const btn = $('btn-bulk-launch');
  const ids = Array.from(state.selectedIds);
  if (!ids.length) return;
  btn.disabled = true;
  btn.textContent = 'Launching...';
  let ok = 0;
  let failed = 0;
  try {
    const concurrency = 3;
    for (let i = 0; i < ids.length; i += concurrency) {
      const batch = ids.slice(i, i + concurrency);
      const results = await Promise.allSettled(batch.map(id => window.api.launchProfile(id)));
      for (const r of results) {
        if (r.status === 'fulfilled') ok++;
        else failed++;
      }
    }
    showToast(failed ? `Launched ${ok} profile(s), ${failed} failed` : `Launched ${ok} profile(s)`, failed > 0 && ok === 0);
    refreshProfiles();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Launch';
  }
});
$('btn-bulk-stop').addEventListener('click', async () => {
  const btn = $('btn-bulk-stop');
  btn.disabled = true;
  try {
    await Promise.all(Array.from(state.selectedIds).map(id => window.api.stopProfile(id).catch(() => {})));
    showToast(`Stopped ${state.selectedIds.size} profiles`);
    refreshProfiles();
  } finally {
    btn.disabled = false;
  }
});
$('btn-bulk-delete').addEventListener('click', async () => {
  const ids = Array.from(state.selectedIds);
  await Promise.all(ids.map(id => window.api.deleteProfile(id).catch(() => {})));
  state.selectedIds.clear();
  showToast(`Moved ${ids.length} profiles to Recycle bin`);
  refreshProfiles();
});

$('btn-bulk-move').addEventListener('click', () => {
  if (!state.selectedIds.size) return;
  $('bulk-move-folder-input').value = state.folder !== 'all' ? state.folder : '';
  openModal('modal-bulk-move');
  setTimeout(() => $('bulk-move-folder-input').focus(), 20);
});
$('btn-confirm-bulk-move').addEventListener('click', async () => {
  const folder = $('bulk-move-folder-input').value.trim();
  if (!folder) return showToast('Enter a target folder', true);
  const res = await window.api.bulkUpdateProfiles(Array.from(state.selectedIds), { type: 'moveFolder', folder });
  closeModal('modal-bulk-move');
  showToast(`Moved ${res.updated} profile(s) to "${folder}"`);
  refreshProfiles();
});
$('btn-bulk-assign-proxies').addEventListener('click', async () => {
  const ids = Array.from(state.selectedIds);
  if (!ids.length) return;
  const res = await window.api.bulkUpdateProfiles(ids, { type: 'assignProxies', mode: 'unused' });
  showToast(`Assigned unused proxies to ${res.updated} profile(s)`);
  refreshProfiles();
});
$('btn-bulk-refresh-fp').addEventListener('click', async () => {
  const ids = Array.from(state.selectedIds);
  if (!ids.length) return;
  const res = await window.api.bulkUpdateProfiles(ids, { type: 'refreshFingerprint' });
  showToast(`Refreshed fingerprints for ${res.updated} profile(s)`);
  refreshProfiles();
});

$('btn-bulk-cloud-push').addEventListener('click', async () => {
  const ids = Array.from(state.selectedIds);
  let ok = 0;
  for (const id of ids) {
    try { await window.api.pushProfileToCloud(id); ok++; } catch (err) { showToast(err.message, true); break; }
  }
  if (ok) showToast(`Pushed ${ok} profile(s) to Cloud`);
});

$('btn-bulk-cloud-pull').addEventListener('click', async () => {
  const ids = Array.from(state.selectedIds);
  let ok = 0;
  for (const id of ids) {
    try { await window.api.pullProfileFromCloud(id); ok++; } catch (err) { showToast(err.message, true); break; }
  }
  if (ok) { showToast(`Pulled ${ok} profile(s) from Cloud`); refreshProfiles(); }
});

$('btn-cloud-pull-all').addEventListener('click', async () => {
  const btn = $('btn-cloud-pull-all');
  btn.textContent = 'Syncing...';
  btn.disabled = true;
  try {
    const res = await window.api.pullAllFromCloud();
    showToast(`Synced ${res.count} profile(s) from Cloud`);
    refreshProfiles();
  } catch (err) {
    showToast(err.message || 'Cloud sync failed', true);
  } finally {
    btn.textContent = 'Cloud Pull';
    btn.disabled = false;
  }
});

function renderPlatformGrid(containerId, hintId, selectedId, onSelect) {
  const container = $(containerId);
  container.innerHTML = '';
  let currentSelected = selectedId;
  const frag = document.createDocumentFragment();
  const updateHint = () => {
    const chosen = state.presets.platforms.find(x => x.id === currentSelected);
    $(hintId).textContent = chosen ? `Selected: ${chosen.name} (${chosen.url})` : 'None chosen.';
  };

  state.presets.platforms.forEach(plat => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.platId = plat.id;
    btn.className = `plat-btn ${currentSelected === plat.id ? 'selected' : ''}`;
    btn.title = plat.name;
    btn.innerHTML = `<span class="plat-badge ${plat.darkText ? 'dark-text' : ''}" style="background:${escapeHtml(plat.color)}">${escapeHtml(plat.short)}</span>`;
    btn.onclick = () => {
      currentSelected = currentSelected === plat.id ? '' : plat.id;
      onSelect(currentSelected);
      container.querySelectorAll('.plat-btn').forEach(b => {
        b.classList.toggle('selected', b.dataset.platId === currentSelected);
      });
      updateHint();
    };
    frag.appendChild(btn);
  });
  container.appendChild(frag);
  updateHint();
}

function renderExtensionChecklist(containerId, selectedIds = null) {
  const container = $(containerId);
  const exts = state.libraryExtensions || [];
  if (!exts.length) {
    container.innerHTML = '<span class="muted">No extensions in library yet. Install them from the Extensions tab.</span>';
    return;
  }
  const selectedSet = Array.isArray(selectedIds)
    ? new Set(selectedIds)
    : new Set(exts.filter(e => e.enabled).map(e => e.id));

  container.innerHTML = exts.map(e => `
    <label class="ext-chip">
      <input type="checkbox" value="${escapeHtml(e.id)}" ${selectedSet.has(e.id) ? 'checked' : ''} />
      <span>${escapeHtml(e.name)}</span>
    </label>
  `).join('');
}

function getCheckedExtensionIds(containerId) {
  return Array.from($(containerId).querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value);
}

let modalSeq = 0;
let modalHadVault = false;

// Profile Modal
async function openProfileModal(profile = null) {
  const seq = ++modalSeq;
  modalHadVault = false;
  document.querySelectorAll('.tab-btn').forEach((b, i) => b.classList.toggle('active', i === 0));
  document.querySelectorAll('.tab-panel').forEach((p, i) => p.classList.toggle('active', i === 0));

  $('modal-profile-title').textContent = profile ? `Edit: ${profile.name}` : 'New profile';
  $('edit-id').value = profile ? profile.id : '';
  $('edit-name').value = profile ? profile.name : '';
  $('edit-folder').value = profile ? (profile.folder || 'Ungrouped') : (state.folder === 'all' ? 'Ungrouped' : state.folder);
  $('edit-tags').value = profile ? (profile.tags || []).join(', ') : '';
  $('edit-status-label').value = profile ? (profile.statusLabel || '') : '';
  $('edit-proxy').value = profile ? profile.proxy : '';
  $('edit-notes').value = profile ? (profile.notes || '') : '';
  $('edit-startup-pages').value = profile
    ? (Array.isArray(profile.startupPages) && profile.startupPages.length ? profile.startupPages.join('\n') : (profile.startUrl || ''))
    : '';
  $('edit-window-title').value = profile ? (profile.windowTitle || '') : '';
  $('edit-window-mode').value = profile ? (profile.windowMode || 'auto') : 'auto';
  $('edit-page-zoom').value = String(profile ? (profile.pageZoom || 100) : 100);
  if ($('edit-badge-text')) $('edit-badge-text').value = profile ? (profile.badgeText || '') : '';
  if ($('edit-badge-color')) $('edit-badge-color').value = profile ? (profile.badgeColor || '') : '';
  if ($('edit-badge-picker')) {
    const hex = profile?.badgeColor && /^#[0-9a-fA-F]{6}$/.test(profile.badgeColor) ? profile.badgeColor : '#059669';
    $('edit-badge-picker').value = hex;
  }
  $('edit-restore-tabs').checked = Boolean(profile?.restoreLastSession);
  $('edit-bookmarks').value = Array.isArray(profile?.bookmarks)
    ? profile.bookmarks.map(b => `${b.name || ''} | ${b.url}`).join('\n')
    : '';
  $('vault-email').value = '';
  $('vault-username').value = '';
  $('vault-password').value = '';
  $('vault-password').type = 'password';
  $('btn-toggle-vault-pass').textContent = 'Show';
  $('vault-totp-secret').value = '';
  $('vault-totp-display').textContent = '— — — — — —';
  $('proxy-test-result').textContent = '';
  if ($('edit-auto-geo')) {
    $('edit-auto-geo').checked = profile ? (profile.autoMatchProxy !== false) : true;
  }

  state.editPlatform = profile ? (profile.platform || '') : '';
  renderPlatformGrid('edit-platform-grid', 'edit-platform-hint', state.editPlatform, (id) => {
    state.editPlatform = id;
  });

  try {
    if (profile) {
      const full = await window.api.getProfile(profile.id);
      if (seq !== modalSeq) return;
      const fullFp = full?.fingerprint || profile.fingerprint;
      state.editingFp = JSON.parse(JSON.stringify(fullFp));
      $('edit-os').value = fullFp.osPreset || 'random';
      populateDeviceModels(fullFp.osPreset || 'random', fullFp.deviceProfileId || '');
      $('edit-restore-tabs').checked = Boolean(full?.restoreLastSession);
      if (Array.isArray(full?.bookmarks)) {
        $('edit-bookmarks').value = full.bookmarks.map(b => `${b.name || ''} | ${b.url}`).join('\n');
      }
      const acct = await window.api.getProfileAccount(profile.id).catch(() => null);
      if (seq !== modalSeq) return;
      if (acct) {
        modalHadVault = Boolean(acct.email || acct.username || acct.hasPassword || acct.hasTotp);
        $('vault-email').value = acct.email || '';
        $('vault-username').value = acct.username || '';
        $('vault-password').value = acct.password || '';
        $('vault-totp-secret').value = acct.totpSecret || '';
        if (acct.totpSecret) refreshVaultTotpDisplay();
      }
    } else {
      $('edit-os').value = 'random';
      const genFp = await window.api.generateFingerprint({ osPreset: 'random' });
      if (seq !== modalSeq) return;
      state.editingFp = genFp;
      populateDeviceModels('random', state.editingFp?.deviceProfileId || '');
    }
    $('edit-engine').value = profile ? (profile.browserEngine || 'chromium') : 'chromium';
    await populateBrowserBuilds(profile ? (profile.browserBuildPath || '') : '');
    if (seq !== modalSeq) return;
    state.libraryExtensions = await window.api.listExtensions();
    if (seq !== modalSeq) return;
    renderExtensionChecklist('edit-extensions-list', profile ? profile.extensionIds : null);
    renderFpFields();
    openModal('modal-profile');
  } catch (err) {
    showToast(err.message || 'Failed to open profile editor', true);
  }
}

async function populateBrowserBuilds(selectedPath = '') {
  const { installed, downloaded } = await window.api.getInstalledBrowsers();
  const all = [...installed, ...downloaded];
  const sel = $('edit-build');
  sel.innerHTML = '<option value="">Auto (Default installed)</option>' +
    all.map(b => `<option value="${escapeHtml(b.path)}">${escapeHtml(b.name)} ${b.version ? `(${b.version})` : ''}</option>`).join('');
  sel.value = selectedPath || '';
}

function populateDeviceModels(osKey, selectedDeviceId = '') {
  const presets = state.presets?.osPresets || [];
  let html = '<option value="">Random device (Coherent)</option>';
  const targets = (osKey && osKey !== 'random')
    ? presets.filter(p => p.key === osKey)
    : presets;
  for (const osItem of targets) {
    const devs = osItem.devices || [];
    if (!devs.length) continue;
    if (targets.length > 1) html += `<optgroup label="${escapeHtml(osItem.label)}">`;
    for (const d of devs) {
      html += `<option value="${escapeHtml(d.id)}">${escapeHtml(d.label)}</option>`;
    }
    if (targets.length > 1) html += '</optgroup>';
  }
  $('edit-device').innerHTML = html;
  $('fp-device').innerHTML = html;
  const val = selectedDeviceId || '';
  $('edit-device').value = val;
  $('fp-device').value = val;
}

function findOsForDeviceId(deviceId) {
  if (!deviceId) return '';
  for (const osItem of (state.presets?.osPresets || [])) {
    if ((osItem.devices || []).some(d => d.id === deviceId)) return osItem.key;
  }
  return '';
}

function renderFpFields() {
  const fp = state.editingFp || {};
  $('fp-ua-text').textContent = fp.userAgent || '';
  if ($('edit-device') && $('fp-device')) {
    const devId = fp.deviceProfileId || '';
    if (Array.from($('edit-device').options).some(o => o.value === devId)) {
      $('edit-device').value = devId;
      $('fp-device').value = devId;
    }
  }
  $('fp-platform').value = fp.platform || 'Win32';
  $('fp-os-ver').value = fp.userAgentData?.platformVersion || '15.0.0';
  $('fp-cores').value = String(fp.hardware?.hardwareConcurrency || 8);
  $('fp-mem').value = String(fp.hardware?.deviceMemory || 8);
  $('fp-touch').value = String(fp.hardware?.maxTouchPoints ?? 0);
  $('fp-dnt').value = fp.doNotTrack ?? '1';

  $('fp-scr-w').value = fp.screen?.width || 1920;
  $('fp-scr-h').value = fp.screen?.height || 1080;
  $('fp-avail-w').value = fp.screen?.availWidth || 1920;
  $('fp-avail-h').value = fp.screen?.availHeight || 1040;
  $('fp-color-depth').value = String(fp.screen?.colorDepth || 24);
  $('fp-dpr').value = fp.screen?.devicePixelRatio ?? 1;

  $('fp-canvas').value = fp.canvas?.mode || 'noise';
  $('fp-webgl-img').value = fp.webgl?.imageMode || 'real';
  $('fp-audio').value = fp.audio?.mode || 'noise';
  $('fp-rects').value = fp.clientRects?.mode || 'noise';
  $('fp-svg').value = fp.svg?.mode || 'noise';
  $('fp-gpu-vendor').value = fp.webgl?.vendor || '';
  $('fp-gpu-renderer').value = fp.webgl?.renderer || '';

  $('fp-fonts-mode').value = fp.fontsMode || 'custom';
  $('fp-fonts-list').value = (fp.fonts || []).join('\n');

  $('fp-mics').value = fp.media?.microphones ?? 1;
  $('fp-cams').value = fp.media?.cameras ?? 1;
  $('fp-spks').value = fp.media?.speakers ?? 1;
  $('fp-bat-charging').value = String(Boolean(fp.media?.batteryCharging));
  $('fp-bat-level').value = fp.media?.batteryLevel ?? 0.85;
  $('fp-rtt').value = fp.media?.rtt ?? 150;
  $('fp-downlink').value = fp.media?.downlink ?? 5.15;

  $('edit-tz').querySelectorAll('option[data-custom-tz="1"]').forEach(o => o.remove());
  if (fp.timezone && !Array.from($('edit-tz').options).some(o => o.value === fp.timezone)) {
    const opt = document.createElement('option');
    opt.value = fp.timezone; opt.textContent = fp.timezone;
    opt.dataset.customTz = '1';
    $('edit-tz').appendChild(opt);
  }
  $('edit-tz').value = fp.timezone || 'Asia/Karachi';
  $('fp-lang').value = fp.locale || 'en-PK';
  $('fp-geo-mode').value = fp.geolocationMode || 'proxy';
  $('fp-webrtc').value = fp.webrtc?.mode || 'disable_non_proxied_udp';
}

function collectFpFields() {
  const fp = state.editingFp || {};
  fp.platform = $('fp-platform').value.trim();
  if (fp.userAgentData) fp.userAgentData.platformVersion = $('fp-os-ver').value.trim();
  fp.hardware = {
    hardwareConcurrency: Number($('fp-cores').value) || 8,
    deviceMemory: Number($('fp-mem').value) || 8,
    maxTouchPoints: Number($('fp-touch').value) || 0
  };
  fp.doNotTrack = $('fp-dnt').value;
  fp.screen = {
    width: Number($('fp-scr-w').value) || 1920,
    height: Number($('fp-scr-h').value) || 1080,
    availWidth: Number($('fp-avail-w').value) || 1920,
    availHeight: Number($('fp-avail-h').value) || 1040,
    colorDepth: Number($('fp-color-depth').value) || 24,
    pixelDepth: Number($('fp-color-depth').value) || 24,
    devicePixelRatio: Number($('fp-dpr').value) || 0
  };
  fp.canvas = { mode: $('fp-canvas').value, noiseLevel: 2 };
  fp.webgl = {
    vendor: $('fp-gpu-vendor').value.trim(),
    renderer: $('fp-gpu-renderer').value.trim(),
    imageMode: $('fp-webgl-img').value
  };
  fp.audio = { mode: $('fp-audio').value };
  fp.clientRects = { mode: $('fp-rects').value };
  fp.svg = { mode: $('fp-svg').value };
  fp.fontsMode = $('fp-fonts-mode').value;
  fp.fonts = $('fp-fonts-list').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  fp.media = {
    microphones: Number.isFinite(Number($('fp-mics').value)) ? Number($('fp-mics').value) : 0,
    cameras: Number.isFinite(Number($('fp-cams').value)) ? Number($('fp-cams').value) : 0,
    speakers: Number.isFinite(Number($('fp-spks').value)) ? Number($('fp-spks').value) : 0,
    batteryCharging: $('fp-bat-charging').value === 'true',
    batteryLevel: Number.isFinite(Number($('fp-bat-level').value)) && $('fp-bat-level').value !== '' ? Number($('fp-bat-level').value) : 0.85,
    rtt: Number.isFinite(Number($('fp-rtt').value)) && $('fp-rtt').value !== '' ? Number($('fp-rtt').value) : 150,
    downlink: Number.isFinite(Number($('fp-downlink').value)) && $('fp-downlink').value !== '' ? Number($('fp-downlink').value) : 5.15
  };
  fp.timezone = $('edit-tz').value;
  fp.locale = $('fp-lang').value.trim() || 'en-PK';
  fp.languages = [fp.locale, 'en'];
  fp.geolocationMode = $('fp-geo-mode').value;
  fp.webrtc = { mode: $('fp-webrtc').value };
  return fp;
}

$('btn-randomize-fp').addEventListener('click', async () => {
  const osVal = $('edit-os').value;
  state.editingFp = await window.api.generateFingerprint({ osPreset: osVal, timezone: $('edit-tz').value });
  populateDeviceModels(osVal, state.editingFp?.deviceProfileId || '');
  renderFpFields();
});
$('edit-os').addEventListener('change', async () => {
  const osVal = $('edit-os').value;
  state.editingFp = await window.api.generateFingerprint({ osPreset: osVal, timezone: $('edit-tz').value });
  populateDeviceModels(osVal, state.editingFp?.deviceProfileId || '');
  renderFpFields();
});
async function applyDeviceSelection(deviceId) {
  const matchedOs = findOsForDeviceId(deviceId);
  const osVal = matchedOs || $('edit-os').value || 'random';
  if (matchedOs && $('edit-os').value !== matchedOs && $('edit-os').value !== 'random') {
    $('edit-os').value = matchedOs;
  }
  state.editingFp = await window.api.generateFingerprint({
    osPreset: osVal,
    timezone: $('edit-tz').value,
    deviceId: deviceId || undefined
  });
  $('edit-device').value = state.editingFp?.deviceProfileId || '';
  $('fp-device').value = state.editingFp?.deviceProfileId || '';
  renderFpFields();
}
$('edit-device').addEventListener('change', () => applyDeviceSelection($('edit-device').value));
$('fp-device').addEventListener('change', () => applyDeviceSelection($('fp-device').value));
$('edit-tz').addEventListener('change', () => {
  if (state.editingFp) state.editingFp.timezone = $('edit-tz').value;
});
if ($('edit-badge-picker') && $('edit-badge-color')) {
  $('edit-badge-picker').addEventListener('input', () => {
    $('edit-badge-color').value = $('edit-badge-picker').value;
  });
  $('edit-badge-color').addEventListener('input', () => {
    const v = $('edit-badge-color').value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) $('edit-badge-picker').value = v;
  });
}

async function refreshVaultTotpDisplay() {
  const secret = $('vault-totp-secret').value.trim();
  if (!secret) {
    $('vault-totp-display').textContent = '— — — — — —';
    return '';
  }
  try {
    const code = await window.api.generateTotp(secret);
    const rem = 30 - (Math.floor(Date.now() / 1000) % 30);
    $('vault-totp-display').textContent = `${code} (${rem}s)`;
    return code;
  } catch {
    $('vault-totp-display').textContent = 'Invalid secret';
    return '';
  }
}

$('btn-toggle-vault-pass').addEventListener('click', () => {
  const inp = $('vault-password');
  const isPass = inp.type === 'password';
  inp.type = isPass ? 'text' : 'password';
  $('btn-toggle-vault-pass').textContent = isPass ? 'Hide' : 'Show';
});
let vaultTotpTimer = null;
$('btn-refresh-totp').addEventListener('click', refreshVaultTotpDisplay);
$('vault-totp-secret').addEventListener('input', () => {
  clearTimeout(vaultTotpTimer);
  vaultTotpTimer = setTimeout(refreshVaultTotpDisplay, 150);
});
$('btn-copy-totp').addEventListener('click', async () => {
  const code = await refreshVaultTotpDisplay();
  if (!code) return showToast('Enter a valid 2FA secret first', true);
  try {
    await navigator.clipboard.writeText(code);
    showToast(`Copied 2FA code ${code}`);
  } catch {
    showToast(`2FA Code: ${code}`);
  }
});

$('btn-pick-unused-proxy').addEventListener('click', async () => {
  const px = await window.api.getUnusedProxy();
  if (!px) return showToast('No unused proxies left in Proxy Pool', true);
  $('edit-proxy').value = px.raw;
  showToast(`Picked unused proxy (${px.country || 'Pool'})`);
  if ($('edit-auto-geo').checked) $('btn-test-proxy').click();
});

$('btn-test-proxy').addEventListener('click', async () => {
  const raw = $('edit-proxy').value.trim();
  if (!raw) { $('proxy-test-result').textContent = 'Direct connection (Asia/Karachi).'; return; }
  $('proxy-test-result').textContent = 'Testing proxy & detecting location...';
  const res = await window.api.checkProxy(raw);
  if (res.ok) {
    const exitInfo = res.exitLatencyMs ? ` · exit ${res.exitLatencyMs}ms` : '';
    $('proxy-test-result').textContent = `OK (${res.latencyMs}ms${exitInfo}) — ${res.ip} · ${res.city}, ${res.country} · ${res.timezone}`;
    if ($('edit-auto-geo').checked && state.editingFp) {
      state.editingFp = await window.api.alignFingerprintToGeo(state.editingFp, res);
      renderFpFields();
    }
  } else {
    $('proxy-test-result').textContent = `Failed: ${res.error}`;
  }
});

$('btn-save-profile').addEventListener('click', async () => {
  const id = $('edit-id').value;
  const startupPages = $('edit-startup-pages').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const bookmarks = $('edit-bookmarks').value
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => {
      const idx = l.indexOf('|');
      if (idx > 0) return { name: l.slice(0, idx).trim(), url: l.slice(idx + 1).trim() };
      return { name: l, url: l };
    })
    .filter(b => /^https?:\/\//i.test(b.url));
  const payload = {
    name: $('edit-name').value.trim() || undefined,
    folder: $('edit-folder').value.trim() || 'Ungrouped',
    platform: state.editPlatform,
    browserEngine: $('edit-engine').value,
    browserBuildPath: $('edit-build').value,
    statusLabel: $('edit-status-label').value.trim(),
    tags: $('edit-tags').value.trim(),
    proxy: $('edit-proxy').value.trim(),
    startupPages,
    startUrl: startupPages[0] || '',
    windowTitle: $('edit-window-title').value.trim(),
    windowMode: $('edit-window-mode').value,
    pageZoom: Number($('edit-page-zoom').value) || 100,
    restoreLastSession: $('edit-restore-tabs').checked,
    bookmarks,
    badgeText: $('edit-badge-text') ? $('edit-badge-text').value.trim() : '',
    badgeColor: $('edit-badge-color') ? $('edit-badge-color').value.trim() : '',
    notes: $('edit-notes').value.trim(),
    extensionIds: getCheckedExtensionIds('edit-extensions-list'),
    autoMatchProxy: $('edit-auto-geo').checked,
    timezonePinned: !$('edit-auto-geo').checked && $('edit-tz').value !== 'auto',
    fingerprint: collectFpFields()
  };
  const vaultData = {
    email: $('vault-email').value.trim(),
    username: $('vault-username').value.trim(),
    password: $('vault-password').value,
    totpSecret: $('vault-totp-secret').value.trim()
  };
  const btn = $('btn-save-profile');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  try {
    let savedId = id;
    if (id) {
      await window.api.updateProfile(id, payload);
      showToast('Profile updated');
    } else {
      const created = await window.api.createProfile(payload);
      savedId = created?.id || '';
      showToast('Profile created');
    }
    const hasVaultInput = Boolean(vaultData.email || vaultData.username || vaultData.password || vaultData.totpSecret);
    if (savedId && (hasVaultInput || modalHadVault)) {
      await window.api.setProfileAccount(savedId, vaultData);
    }
    closeModal('modal-profile');
    refreshProfiles();
  } catch (err) {
    showToast(err.message || 'Save failed', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Profile';
  }
});

$('btn-bulk-create').addEventListener('click', async () => {
  renderPlatformGrid('bulk-platform-grid', 'bulk-platform-hint', state.bulkPlatform, (id) => {
    state.bulkPlatform = id;
  });
  state.libraryExtensions = await window.api.listExtensions();
  renderExtensionChecklist('bulk-extensions-list', null);
  openModal('modal-bulk');
});

$('bulk-count').addEventListener('input', () => {
  $('btn-run-bulk').textContent = `Create ${Math.min(1000, Math.max(1, Number($('bulk-count').value) || 1))}`;
});

$('btn-run-bulk').addEventListener('click', async () => {
  const count = Number($('bulk-count').value) || 10;
  const namePattern = $('bulk-pattern').value.trim() || 'Profile {n}';
  const firstNumber = Number($('bulk-first-num').value) || 1;
  const folder = $('bulk-folder').value.trim() || 'Ungrouped';
  const osPreset = $('bulk-os').value;
  const statusLabel = $('bulk-status-label').value.trim();
  const tags = $('bulk-tags').value.trim();
  const startUrl = $('bulk-start-url').value.trim();
  const windowTitlePattern = $('bulk-window-title').value.trim();
  const proxies = $('bulk-proxies').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const autoMatchProxy = $('bulk-auto-geo').checked;
  const extensionIds = getCheckedExtensionIds('bulk-extensions-list');

  const runBtn = $('btn-run-bulk');
  const prevLabel = runBtn.textContent;
  runBtn.disabled = true;
  runBtn.textContent = 'Creating...';
  try {
    const created = await window.api.bulkCreateProfiles({
      count, namePattern, firstNumber, folder, osPreset, statusLabel,
      platform: state.bulkPlatform, tags, startUrl, windowTitlePattern, proxies, autoMatchProxy, extensionIds
    });
    const actualCount = Array.isArray(created) ? created.length : count;
    closeModal('modal-bulk');
    showToast(`Created ${actualCount} profiles`);
    refreshProfiles();
  } catch (err) {
    showToast(err.message || 'Bulk create failed', true);
  } finally {
    runBtn.disabled = false;
    runBtn.textContent = prevLabel;
  }
});

// --- PROXIES VIEW ---
async function refreshProxies() {
  const list = await window.api.listProxies();
  $('count-proxies').textContent = list.length;
  const tbody = $('proxy-tbody');
  tbody.innerHTML = '';
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="7"><div class="empty-state"><h3>No saved proxies</h3><p>Add HTTP or SOCKS5 proxies to test and manage your pool.</p></div></td></tr>';
    return;
  }
  const frag = document.createDocumentFragment();
  list.forEach(px => {
    const safePxId = escapeHtml(px.id);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${escapeHtml(px.name || '—')}</strong></td>
      <td>${escapeHtml(maskProxy(px.raw))}</td>
      <td><span class="badge ${px.status === 'ok' ? 'badge-run' : 'badge-stop'}">${escapeHtml(px.status)}</span></td>
      <td class="muted">${escapeHtml(px.ip || '—')}</td>
      <td class="muted">${px.country ? `${escapeHtml(px.country)} (${escapeHtml(px.timezone)})` : '—'}</td>
      <td class="muted"${px.exitLatencyMs ? ` title="End-to-end exit check: ${px.exitLatencyMs}ms"` : ''}>${px.latencyMs ? `${px.latencyMs}ms` : '—'}</td>
      <td>
        <div class="toolbar">
          <button class="btn btn-dark btn-sm" data-px-test="${safePxId}">Test</button>
          ${px.changeIpUrl ? `<button class="btn btn-teal btn-sm" data-px-rotate="${safePxId}">Rotate IP</button>` : ''}
          <button class="btn btn-danger btn-sm" data-px-del="${safePxId}">Del</button>
        </div>
      </td>
    `;
    frag.appendChild(tr);
  });
  tbody.appendChild(frag);
}

$('btn-add-proxies').addEventListener('click', () => openModal('modal-add-proxies'));
$('btn-test-all-proxies').addEventListener('click', async () => {
  const btn = $('btn-test-all-proxies');
  btn.textContent = 'Testing...';
  btn.disabled = true;
  try {
    await window.api.testAllProxies();
    showToast('Finished testing all proxies');
    refreshProxies();
  } catch (err) {
    showToast(err.message || 'Proxy test failed', true);
  } finally {
    btn.textContent = 'Test All';
    btn.disabled = false;
  }
});
$('btn-del-failed-proxies').addEventListener('click', async () => {
  const removed = await window.api.deleteFailedProxies();
  showToast(`Removed ${removed} failed proxies`);
  refreshProxies();
});
$('btn-save-proxies').addEventListener('click', async () => {
  const lines = $('pool-proxies-input').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const added = await window.api.addProxies(lines);
  $('pool-proxies-input').value = '';
  closeModal('modal-add-proxies');
  showToast(`Added ${Array.isArray(added) ? added.length : lines.length} proxies`);
  refreshProxies();
});
$('proxy-tbody').addEventListener('click', async (e) => {
  const t = e.target.closest('[data-px-test]');
  const r = e.target.closest('[data-px-rotate]');
  const d = e.target.closest('[data-px-del]');
  if (t) {
    t.textContent = '...';
    t.disabled = true;
    try {
      await window.api.checkProxyPoolItem(t.dataset.pxTest);
      refreshProxies();
    } catch (err) {
      showToast(err.message || 'Proxy check failed', true);
      t.textContent = 'Test';
      t.disabled = false;
    }
  }
  if (r) {
    r.textContent = 'Rotating...';
    r.disabled = true;
    try {
      const res = await window.api.rotateProxyIp({ id: r.dataset.pxRotate });
      showToast(res.ok ? `IP Rotated (HTTP ${res.status})` : `Rotation returned HTTP ${res.status}`, !res.ok);
    } catch (err) {
      showToast(err.message || 'Rotate failed', true);
    } finally {
      refreshProxies();
    }
  }
  if (d) { await window.api.deleteProxyPoolItem(d.dataset.pxDel); refreshProxies(); }
});

// --- EXTENSIONS VIEW ---
async function refreshExtensions() {
  const [list, catalog] = await Promise.all([
    window.api.listExtensions(),
    window.api.getExtensionCatalog()
  ]);
  $('count-extensions').textContent = list.length;

  const installedIds = new Set(list.map(e => e.id));
  const catGrid = $('ext-catalog-grid');
  catGrid.innerHTML = '';
  catalog.forEach(item => {
    const isInstalled = installedIds.has(item.id);
    const card = document.createElement('div');
    card.className = 'cat-card';
    card.innerHTML = `
      <div class="cat-left">
        <span class="plat-badge" style="background:${item.color}">${escapeHtml(item.short)}</span>
        <div class="cat-info">
          <div class="cat-name">${escapeHtml(item.name)}</div>
          <div class="cat-desc">${escapeHtml(item.category)}: ${escapeHtml(item.desc)}</div>
        </div>
      </div>
      <button class="btn ${isInstalled ? 'btn-teal' : 'btn-dark'} btn-sm" data-cat-install="${item.id}" data-cat-name="${escapeHtml(item.name)}" ${isInstalled ? 'disabled' : ''}>
        ${isInstalled ? 'Installed' : 'Install'}
      </button>
    `;
    catGrid.appendChild(card);
  });

  const tbody = $('ext-tbody');
  tbody.innerHTML = '';
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="5"><div class="empty-state"><h3>Your library is empty</h3><p>Install one from the list above, or add a .crx, .zip or folder.</p></div></td></tr>';
    return;
  }
  list.forEach(ext => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${escapeHtml(ext.name)}</strong><div class="muted">${escapeHtml(ext.path)}</div></td>
      <td class="muted">${escapeHtml(ext.version || '1.0.0')}</td>
      <td class="muted">${escapeHtml(ext.source || 'Folder')}</td>
      <td><span class="badge ${ext.enabled ? 'badge-run' : 'badge-stop'}">${ext.enabled ? 'Enabled' : 'Disabled'}</span></td>
      <td>
        <div class="toolbar">
          <button class="btn btn-dark btn-sm" data-ext-toggle="${ext.id}">${ext.enabled ? 'Disable' : 'Enable'}</button>
          <button class="btn btn-danger btn-sm" data-ext-del="${ext.id}">Del</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

$('ext-catalog-grid').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-cat-install]');
  if (!btn) return;
  const orig = btn.textContent;
  btn.textContent = '...';
  btn.disabled = true;
  try {
    await window.api.installWebStoreExtension(btn.dataset.catInstall, btn.dataset.catName);
    showToast(`Installed ${btn.dataset.catName}`);
    refreshExtensions();
  } catch (err) {
    btn.textContent = orig;
    btn.disabled = false;
    showToast(err.message || 'Install failed', true);
  }
});

$('btn-install-webstore').addEventListener('click', async () => {
  const val = $('ext-webstore-input').value.trim();
  if (!val) return showToast('Enter a Chrome Web Store URL or extension ID', true);
  try {
    const ext = await window.api.installWebStoreExtension(val, '');
    $('ext-webstore-input').value = '';
    showToast(`Installed ${ext.name}`);
    refreshExtensions();
  } catch (err) {
    showToast(err.message || 'Web Store install failed', true);
  }
});

$('btn-add-ext-archive').addEventListener('click', async () => {
  try {
    const ext = await window.api.pickExtensionArchive();
    if (ext) { showToast(`Installed ${ext.name}`); refreshExtensions(); }
  } catch (err) {
    showToast(err.message || 'Archive install failed', true);
  }
});

$('btn-add-extension').addEventListener('click', async () => {
  const ext = await window.api.pickExtensionFolder();
  if (ext) { showToast(`Added extension: ${ext.name}`); refreshExtensions(); }
});
$('ext-tbody').addEventListener('click', async (e) => {
  const t = e.target.closest('[data-ext-toggle]');
  const d = e.target.closest('[data-ext-del]');
  if (t) { await window.api.toggleExtension(t.dataset.extToggle); refreshExtensions(); }
  if (d) { await window.api.deleteExtension(d.dataset.extDel); refreshExtensions(); }
});

// --- BROWSER VERSIONS ---
async function refreshBrowserInfo() {
  const { installed, downloaded } = await window.api.getInstalledBrowsers();
  const instEl = $('browsers-installed-list');
  const allLocal = [...installed, ...downloaded];

  if (!allLocal.length) {
    instEl.innerHTML = '<div class="muted">No browsers detected on this PC.</div>';
  } else {
    instEl.innerHTML = allLocal.map(b => `
      <div class="browser-row">
        <div>
          <strong>${escapeHtml(b.name)} ${b.version ? `(${escapeHtml(b.version)})` : ''}</strong>
          <div class="muted">${escapeHtml(b.path)} · Engine: ${escapeHtml(b.engine)}</div>
        </div>
        ${b.downloaded ? `<button class="btn btn-danger btn-sm" data-del-build="${escapeHtml(b.version)}">Delete</button>` : '<span class="badge badge-run">Detected</span>'}
      </div>
    `).join('');
  }

  const availEl = $('browsers-available-list');
  availEl.innerHTML = '<div class="muted">Fetching official Google Chrome for Testing builds...</div>';
  try {
    const avail = await window.api.getAvailableChromeBuilds();
    const dlVersions = new Set(downloaded.map(d => d.version));
    availEl.innerHTML = avail.map(a => {
      const isDl = dlVersions.has(a.version);
      return `
        <div class="browser-row">
          <div>
            <strong>Chrome ${escapeHtml(a.milestone)}</strong> <span class="tag-pill">${escapeHtml(a.channel)}</span>
            <div class="muted">${escapeHtml(a.version)}</div>
          </div>
          ${isDl
            ? '<span class="teal-text">Downloaded</span>'
            : `<button class="btn btn-dark btn-sm" data-dl-ver="${escapeHtml(a.version)}" data-dl-url="${escapeHtml(a.url)}">Download</button>`}
        </div>
      `;
    }).join('');
  } catch (err) {
    availEl.innerHTML = `<div class="muted">Could not fetch builds: ${escapeHtml(err.message)}</div>`;
  }
}

$('btn-recheck-browsers').addEventListener('click', refreshBrowserInfo);
$('btn-install-recommended').addEventListener('click', async () => {
  const btn = $('btn-install-recommended');
  btn.disabled = true;
  btn.textContent = 'Installing Chromium...';
  try {
    const res = await window.api.installRecommendedChromium();
    showToast(res.alreadyInstalled ? `Chrome ${res.version} already installed` : `Installed Chrome ${res.version}`);
    refreshBrowserInfo();
  } catch (err) {
    showToast(err.message || 'Install failed', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Install Recommended Chromium';
  }
});
$('browsers-installed-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-del-build]');
  if (!btn) return;
  await window.api.deleteChromeBuild(btn.dataset.delBuild);
  showToast(`Deleted build ${btn.dataset.delBuild}`);
  refreshBrowserInfo();
});
$('browsers-available-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-dl-ver]');
  if (!btn) return;
  btn.textContent = 'Downloading...';
  btn.disabled = true;
  try {
    await window.api.downloadChromeBuild(btn.dataset.dlVer, btn.dataset.dlUrl);
    showToast(`Downloaded Chrome ${btn.dataset.dlVer}`);
    refreshBrowserInfo();
  } catch (err) {
    btn.textContent = 'Download';
    btn.disabled = false;
    showToast(err.message || 'Download failed', true);
  }
});

// --- RUN WITH SYNC & SYNC GROUPS ---
let syncSelectedIds = new Set();

async function refreshSyncView(preferredLeaderId = '') {
  const [res, groups, syncStatus] = await Promise.all([
    window.api.listProfiles({ page: 1, pageSize: 200 }),
    window.api.listSyncGroups(),
    window.api.getSyncStatus()
  ]);

  $('sync-status-dot').classList.toggle('on', syncStatus.active);
  $('btn-stop-sync').classList.toggle('hidden', !syncStatus.active);
  $('btn-start-sync').classList.toggle('hidden', syncStatus.active);
  $('sync-status-banner').textContent = syncStatus.active
    ? `Sync active — Leader: ${syncStatus.leaderId} · Followers: ${syncStatus.followerIds.length} · Mirrored navigations: ${syncStatus.mirroredEvents}`
    : 'Select 2 or more profiles below to start a tiled Sync session.';

  const prevGroup = $('sync-group-select').value;
  $('sync-group-select').innerHTML = '<option value="">Custom selection below</option>' +
    groups.map(g => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)} (${g.profileIds.length})</option>`).join('');
  if (prevGroup) $('sync-group-select').value = prevGroup;

  $('sync-leader-select').innerHTML = res.items
    .map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
    .join('');
  if (preferredLeaderId) {
    $('sync-leader-select').value = preferredLeaderId;
  }

  const tbody = $('sync-profiles-tbody');
  tbody.innerHTML = '';
  const frag = document.createDocumentFragment();
  res.items.forEach(p => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="col-check"><input type="checkbox" class="sync-cb" data-id="${escapeHtml(p.id)}" ${syncSelectedIds.has(p.id) ? 'checked' : ''} /></td>
      <td><strong>${escapeHtml(p.name)}</strong></td>
      <td class="muted">${escapeHtml(p.folder || 'Ungrouped')}</td>
      <td class="muted">${escapeHtml(p.fingerprint?.osLabel || '')}</td>
      <td class="muted">${p.proxy ? escapeHtml(maskProxy(p.proxy)) : 'Direct'}</td>
    `;
    frag.appendChild(tr);
  });
  tbody.appendChild(frag);
}

$('sync-profiles-tbody').addEventListener('change', (e) => {
  const cb = e.target.closest('.sync-cb');
  if (!cb) return;
  if (cb.checked) syncSelectedIds.add(cb.dataset.id);
  else syncSelectedIds.delete(cb.dataset.id);
});

$('sync-group-select').addEventListener('change', async (e) => {
  if (!e.target.value) return;
  const groups = await window.api.listSyncGroups();
  const g = groups.find(x => x.id === e.target.value);
  if (g) {
    syncSelectedIds = new Set(g.profileIds);
    await refreshSyncView(g.leaderId || g.profileIds[0] || '');
  }
});

$('btn-start-sync').addEventListener('click', async () => {
  try {
    const ids = Array.from(syncSelectedIds);
    const leaderId = $('sync-leader-select').value;
    await window.api.startSync({ profileIds: ids, leaderId });
    showToast(`Started Sync session with ${ids.length} tiled windows`);
    refreshSyncView();
  } catch (err) {
    showToast(err.message || 'Sync start failed', true);
  }
});

$('btn-stop-sync').addEventListener('click', async () => {
  await window.api.stopSync();
  showToast('Sync session stopped');
  refreshSyncView();
});

async function refreshSyncGroups() {
  const groups = await window.api.listSyncGroups();
  const tbody = $('sg-tbody');
  tbody.innerHTML = '';
  if (!groups.length) {
    tbody.innerHTML = '<tr><td colspan="4"><div class="empty-state"><h3>No Sync groups yet</h3><p>Select profiles in Run with Sync, then save them as a group here.</p></div></td></tr>';
    return;
  }
  groups.forEach(g => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${escapeHtml(g.name)}</strong></td>
      <td class="muted">${g.profileIds.length} profiles</td>
      <td class="muted">${new Date(g.createdAt).toLocaleDateString()}</td>
      <td>
        <div class="toolbar">
          <button class="btn btn-teal btn-sm" data-sg-run="${g.id}">Run Sync</button>
          <button class="btn btn-danger btn-sm" data-sg-del="${g.id}">Del</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

$('btn-create-sg').addEventListener('click', async () => {
  const name = $('sg-name-input').value.trim();
  if (!name) return showToast('Enter a Sync group name', true);
  if (syncSelectedIds.size < 2) return showToast('Select at least 2 profiles in Run with Sync first', true);
  await window.api.createSyncGroup({
    name,
    profileIds: Array.from(syncSelectedIds),
    leaderId: $('sync-leader-select').value
  });
  $('sg-name-input').value = '';
  showToast(`Saved Sync group "${name}"`);
  refreshSyncGroups();
});

$('sg-tbody').addEventListener('click', async (e) => {
  const runBtn = e.target.closest('[data-sg-run]');
  const delBtn = e.target.closest('[data-sg-del]');
  if (runBtn) {
    const groups = await window.api.listSyncGroups();
    const g = groups.find(x => x.id === runBtn.dataset.sgRun);
    if (g) {
      await window.api.startSync({ profileIds: g.profileIds, leaderId: g.leaderId });
      showToast(`Started Sync group "${g.name}"`);
      switchView('sync');
    }
  }
  if (delBtn) {
    await window.api.deleteSyncGroup(delBtn.dataset.sgDel);
    refreshSyncGroups();
  }
});

// --- SESSION & COOKIE WARM-UP ---
const warmupSelectedIds = new Set();

async function refreshWarmupView() {
  const [res, status] = await Promise.all([
    window.api.listProfiles({ page: 1, pageSize: 200 }),
    window.api.getWarmupStatus()
  ]);
  updateWarmupUi(status);

  const tbody = $('warmup-profiles-tbody');
  tbody.innerHTML = '';
  const frag = document.createDocumentFragment();
  res.items.forEach(p => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="col-check"><input type="checkbox" class="wu-cb" data-id="${escapeHtml(p.id)}" ${warmupSelectedIds.has(p.id) ? 'checked' : ''} /></td>
      <td><strong>${escapeHtml(p.name)}</strong></td>
      <td class="muted">${escapeHtml(p.folder || 'Ungrouped')}</td>
      <td class="muted">${p.proxy ? escapeHtml(maskProxy(p.proxy)) : 'Direct'}</td>
      <td class="muted">${formatLastRun(p.lastUsedAt)}</td>
    `;
    frag.appendChild(tr);
  });
  tbody.appendChild(frag);
}

function updateWarmupUi(status) {
  $('warmup-status-dot').classList.toggle('on', Boolean(status.running));
  $('btn-stop-warmup').classList.toggle('hidden', !status.running);
  $('btn-start-warmup').classList.toggle('hidden', Boolean(status.running));
  $('warmup-progress-text').textContent = status.message || 'Idle';
}

$('warmup-profiles-tbody').addEventListener('change', (e) => {
  const cb = e.target.closest('.wu-cb');
  if (!cb) return;
  if (cb.checked) warmupSelectedIds.add(cb.dataset.id);
  else warmupSelectedIds.delete(cb.dataset.id);
});

$('warmup-select-all').addEventListener('change', (e) => {
  document.querySelectorAll('.wu-cb').forEach(cb => {
    cb.checked = e.target.checked;
    if (e.target.checked) warmupSelectedIds.add(cb.dataset.id);
    else warmupSelectedIds.delete(cb.dataset.id);
  });
});

$('btn-start-warmup').addEventListener('click', async () => {
  if (!warmupSelectedIds.size) return showToast('Select at least 1 profile to warm up', true);
  const customUrls = $('warmup-custom-urls').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  await window.api.startWarmup({
    profileIds: Array.from(warmupSelectedIds),
    preset: $('warmup-preset').value,
    customUrls,
    pagesPerProfile: Number($('warmup-pages').value) || 3,
    dwellSeconds: Number($('warmup-dwell').value) || 6
  });
  showToast('Session Warm-Up started');
});

$('btn-stop-warmup').addEventListener('click', async () => {
  await window.api.stopWarmup();
});

window.api.onWarmupProgress((status) => {
  updateWarmupUi(status);
});

// --- COOKIES IMPORT / EXPORT ---
$('btn-open-cookies').addEventListener('click', () => {
  if (!$('edit-id').value) return showToast('Save the profile first before importing/exporting cookies', true);
  $('cookies-textarea').value = '';
  openModal('modal-cookies');
});

$('btn-import-cookies').addEventListener('click', async () => {
  const profileId = $('edit-id').value;
  try {
    const res = await window.api.importCookies(profileId, $('cookies-textarea').value);
    showToast(`Imported ${res.count} cookies`);
    closeModal('modal-cookies');
  } catch (err) {
    showToast(err.message || 'Cookie import failed', true);
  }
});

$('btn-export-cookies').addEventListener('click', async () => {
  const profileId = $('edit-id').value;
  try {
    const cookies = await window.api.exportCookies(profileId);
    $('cookies-textarea').value = JSON.stringify(cookies, null, 2);
    showToast(`Exported ${cookies.length} cookies`);
  } catch (err) {
    showToast(err.message || 'Export failed', true);
  }
});

function renderAutoLoginProgress(p) {
  const running = Boolean(p?.running);
  $('autologin-status-dot').classList.toggle('on', running);
  $('btn-start-autologin').classList.toggle('hidden', running);
  $('btn-stop-autologin').classList.toggle('hidden', !running);
  const stats = p?.total ? ` (Logged in: ${p.loggedIn || 0}, Verify: ${p.needsVerify || 0}, Failed: ${p.failed || 0})` : '';
  $('al-progress-text').textContent = (p?.message || 'Idle') + stats;
}

async function refreshAutoLoginView() {
  const status = await window.api.getAutoLoginStatus();
  renderAutoLoginProgress(status);
}

$('btn-preview-autologin').addEventListener('click', async () => {
  const rawText = $('al-accounts-input').value;
  const defaultPlatform = $('al-platform').value;
  const res = await window.api.parseAccountBatch(rawText, defaultPlatform);
  const tbody = $('al-preview-tbody');
  tbody.innerHTML = '';
  if (!res.count) {
    tbody.innerHTML = '<tr><td colspan="5"><div class="empty-state" style="padding:32px 20px;"><h3>No valid accounts detected</h3></div></td></tr>';
    $('al-progress-text').textContent = '0 valid accounts parsed.';
    return;
  }
  res.preview.forEach((a, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="muted">${idx + 1}</td>
      <td><strong>${escapeHtml(a.username)}</strong></td>
      <td><span class="tag-pill">${escapeHtml(a.platform)}</span></td>
      <td>${a.hasCookies ? '<span class="badge badge-run">Yes</span>' : '<span class="badge badge-stop">No</span>'}</td>
      <td class="muted">${a.has2fa ? 'TOTP 2FA' : (a.hasOAuth ? 'OAuth2 Token' : 'Password only')}</td>
    `;
    tbody.appendChild(tr);
  });
  $('al-progress-text').textContent = `Parsed ${res.count} accounts${res.count > 20 ? ' (showing first 20 in preview)' : ''}. Ready to Start Auto-Login.`;
});

$('btn-start-autologin').addEventListener('click', async () => {
  const rawText = $('al-accounts-input').value.trim();
  if (!rawText) return showToast('Paste at least 1 account line first', true);
  try {
    const status = await window.api.startAutoLogin({
      rawText,
      defaultPlatform: $('al-platform').value,
      folder: $('al-folder').value.trim() || 'Auto-Login',
      osPreset: $('al-os').value || 'random',
      proxiesText: $('al-proxies-input').value,
      keepOpenOnVerify: $('al-keep-open-verify').checked,
      closeAfterLogin: $('al-close-after').checked
    });
    renderAutoLoginProgress(status);
  } catch (err) {
    showToast(err.message || 'Auto-Login failed to start', true);
  }
});

$('btn-stop-autologin').addEventListener('click', async () => {
  await window.api.stopAutoLogin();
  showToast('Stopping Auto-Login batch...');
});

window.api.onAutoLoginProgress((payload) => {
  renderAutoLoginProgress(payload);
  if (!payload.running && state.view === 'profiles') refreshProfiles();
});

// --- AUTO-PUBLISH CONTENT ---
const apSelectedIds = new Set();

function renderAutoPublishProgress(p) {
  const running = Boolean(p?.running);
  $('autopublish-status-dot').classList.toggle('on', running);
  $('btn-start-autopublish').classList.toggle('hidden', running);
  $('btn-stop-autopublish').classList.toggle('hidden', !running);
  const stats = p?.total ? ` (Published: ${p.published || 0}, Drafts: ${p.draftReady || 0}, Failed: ${p.failed || 0})` : '';
  $('ap-progress-text').textContent = (p?.message || 'Idle') + stats;
}

async function refreshAutoPublishView() {
  const [res, status] = await Promise.all([
    window.api.listProfiles({ page: 1, pageSize: 500 }),
    window.api.getAutoPublishStatus()
  ]);
  renderAutoPublishProgress(status);
  const tbody = $('ap-profiles-tbody');
  tbody.innerHTML = '';
  if (!res.items.length) {
    tbody.innerHTML = '<tr><td colspan="5"><div class="empty-state" style="padding:36px 20px;"><h3>No profiles found</h3></div></td></tr>';
    return;
  }
  const frag = document.createDocumentFragment();
  res.items.forEach(p => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="col-check"><input type="checkbox" class="ap-cb" data-id="${escapeHtml(p.id)}" ${apSelectedIds.has(p.id) ? 'checked' : ''} /></td>
      <td><strong>${escapeHtml(p.name)}</strong></td>
      <td><span class="tag-pill">${escapeHtml(p.platform || 'facebook')}</span></td>
      <td class="muted">${escapeHtml(p.folder || 'Ungrouped')}</td>
      <td class="muted">${escapeHtml(p.statusLabel || 'Ready')}</td>
    `;
    frag.appendChild(tr);
  });
  tbody.appendChild(frag);
}

$('ap-profiles-tbody').addEventListener('change', (e) => {
  const cb = e.target.closest('.ap-cb');
  if (!cb) return;
  if (cb.checked) apSelectedIds.add(cb.dataset.id);
  else apSelectedIds.delete(cb.dataset.id);
});

$('ap-select-all').addEventListener('change', (e) => {
  document.querySelectorAll('.ap-cb').forEach(cb => {
    cb.checked = e.target.checked;
    if (e.target.checked) apSelectedIds.add(cb.dataset.id);
    else apSelectedIds.delete(cb.dataset.id);
  });
});

$('btn-ap-pick-media').addEventListener('click', async () => {
  const files = await window.api.pickPublishMedia();
  if (files && files.length) {
    $('ap-media-files').value = files.join('\n');
  }
});

$('btn-ap-clear-media').addEventListener('click', () => {
  $('ap-media-files').value = '';
});

$('btn-start-autopublish').addEventListener('click', async () => {
  if (!apSelectedIds.size) return showToast('Select at least 1 profile to publish to', true);
  const mediaFiles = $('ap-media-files').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  try {
    const status = await window.api.startAutoPublish({
      profileIds: Array.from(apSelectedIds),
      postType: $('ap-post-type').value,
      platformOverride: $('ap-platform').value,
      title: $('ap-title').value,
      caption: $('ap-caption').value,
      hashtags: $('ap-hashtags').value,
      mediaFiles,
      delaySeconds: Number($('ap-delay').value) || 0,
      draftOnly: $('ap-draft-only').checked,
      closeAfterPublish: $('ap-close-after').checked
    });
    renderAutoPublishProgress(status);
    showToast('Auto-Publish started');
  } catch (err) {
    showToast(err.message || 'Auto-Publish failed', true);
  }
});

$('btn-stop-autopublish').addEventListener('click', async () => {
  await window.api.stopAutoPublish();
  showToast('Stopping Auto-Publish...');
});

window.api.onAutoPublishProgress((payload) => {
  renderAutoPublishProgress(payload);
  if (!payload.running && state.view === 'autopublish') refreshAutoPublishView();
  if (!payload.running && state.view === 'profiles') refreshProfiles();
});

// --- AUTO-DM LEAD MAGNET ---
const dmSelectedIds = new Set();

function renderAutoDmProgress(p) {
  const running = Boolean(p?.running);
  $('autodm-status-dot').classList.toggle('on', running);
  $('btn-start-autodm').classList.toggle('hidden', running);
  $('btn-stop-autodm').classList.toggle('hidden', !running);
  const stats = p?.total ? ` (Sent/Matched: ${p.dmsSent || 0}, Skipped: ${p.skipped || 0}, Failed: ${p.failed || 0})` : '';
  $('dm-progress-text').textContent = (p?.message || 'Idle') + stats;
}

async function refreshAutoDmView() {
  const [res, caps, history, status] = await Promise.all([
    window.api.listProfiles({ page: 1, pageSize: 500 }),
    window.api.getAutoDmPlatforms(),
    window.api.getAutoDmHistory(),
    window.api.getAutoDmStatus()
  ]);
  renderAutoDmProgress(status);
  $('dm-history-count').textContent = `${history.length} DMs recorded in dedup history`;

  const tbody = $('dm-profiles-tbody');
  tbody.innerHTML = '';
  if (!res.items.length) {
    tbody.innerHTML = '<tr><td colspan="5"><div class="empty-state" style="padding:36px 20px;"><h3>No profiles found</h3></div></td></tr>';
    return;
  }

  const frag = document.createDocumentFragment();
  res.items.forEach(p => {
    const plat = p.platform || 'instagram';
    const cap = caps[plat];
    const supported = Boolean(cap?.supported);
    if (!supported) dmSelectedIds.delete(p.id);
    const supportHtml = supported
      ? `<span class="badge badge-run">${escapeHtml((cap.triggers || []).join(', '))}</span>`
      : `<span class="badge badge-stop" title="${escapeHtml(cap?.reason || 'Not supported')}">Excluded: ${escapeHtml(cap?.reason || 'No DM support')}</span>`;

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="col-check"><input type="checkbox" class="dm-cb" data-id="${escapeHtml(p.id)}" ${supported ? '' : 'disabled'} ${supported && dmSelectedIds.has(p.id) ? 'checked' : ''} /></td>
      <td><strong>${escapeHtml(p.name)}</strong></td>
      <td><span class="tag-pill">${escapeHtml(plat)}</span></td>
      <td>${supportHtml}</td>
      <td class="muted">${escapeHtml(p.folder || 'Ungrouped')}</td>
    `;
    frag.appendChild(tr);
  });
  tbody.appendChild(frag);
}

$('dm-profiles-tbody').addEventListener('change', (e) => {
  const cb = e.target.closest('.dm-cb');
  if (!cb) return;
  if (cb.checked) dmSelectedIds.add(cb.dataset.id);
  else dmSelectedIds.delete(cb.dataset.id);
});

$('dm-select-all').addEventListener('change', (e) => {
  document.querySelectorAll('.dm-cb:not(:disabled)').forEach(cb => {
    cb.checked = e.target.checked;
    if (e.target.checked) dmSelectedIds.add(cb.dataset.id);
    else dmSelectedIds.delete(cb.dataset.id);
  });
});

$('btn-autodm-clear-history').addEventListener('click', async () => {
  await window.api.clearAutoDmHistory();
  showToast('Cleared Auto-DM dedup history');
  refreshAutoDmView();
});

$('btn-start-autodm').addEventListener('click', async () => {
  if (!dmSelectedIds.size) return showToast('Select at least 1 DM-capable profile', true);
  const triggers = Array.from(document.querySelectorAll('.dm-trig-cb:checked')).map(cb => cb.value);
  try {
    const status = await window.api.startAutoDm({
      profileIds: Array.from(dmSelectedIds),
      triggers,
      commentKeywords: $('dm-keywords').value,
      messageTemplate: $('dm-message').value,
      leadMagnetUrl: $('dm-url').value.trim(),
      maxDmsPerProfile: Number($('dm-max-per-profile').value) || 15,
      delayMinSec: Number($('dm-delay-min').value) || 15,
      delayMaxSec: Number($('dm-delay-max').value) || 35,
      dryRun: $('dm-dry-run').checked,
      closeAfterRun: $('dm-close-after').checked
    });
    renderAutoDmProgress(status);
    showToast('Auto-DM started');
  } catch (err) {
    showToast(err.message || 'Auto-DM failed to start', true);
  }
});

$('btn-stop-autodm').addEventListener('click', async () => {
  await window.api.stopAutoDm();
  showToast('Stopping Auto-DM...');
});

window.api.onAutoDmProgress((payload) => {
  renderAutoDmProgress(payload);
  if (!payload.running && state.view === 'autodm') refreshAutoDmView();
});

async function refreshLocalApi() {
  const info = await window.api.getLocalApiInfo();
  $('local-api-status').textContent = info.running ? 'Running' : 'Stopped';
  $('local-api-url').textContent = info.token ? `${info.baseUrl} (X-API-Key: ${info.token})` : info.baseUrl;
  $('api-status-dot').classList.toggle('on', info.running);
  if (info.mcpConfig && $('mcp-config-snippet')) {
    $('mcp-config-snippet').textContent = JSON.stringify(
      { mcpServers: { veilbrowser: info.mcpConfig } },
      null,
      2
    );
  }
}
$('btn-toggle-api').addEventListener('click', async () => {
  await window.api.toggleLocalApi();
  refreshLocalApi();
});
$('btn-copy-mcp-config').addEventListener('click', async () => {
  const snippet = $('mcp-config-snippet').textContent.trim();
  try {
    await navigator.clipboard.writeText(snippet);
    showToast('MCP config copied to clipboard');
  } catch {
    showToast('Copy failed — select and copy manually', true);
  }
});

async function refreshTrash() {
  const list = await window.api.listTrash();
  $('count-trash').textContent = list.length;
  const tbody = $('trash-tbody');
  tbody.innerHTML = '';
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="5"><div class="empty-state"><h3>Recycle bin is empty</h3></div></td></tr>';
    return;
  }
  const frag = document.createDocumentFragment();
  list.forEach(p => {
    const safeTrId = escapeHtml(p.id);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${escapeHtml(p.name)}</strong></td>
      <td class="muted">${escapeHtml(p.folder || 'Ungrouped')}</td>
      <td class="muted">${escapeHtml(p.fingerprint?.osLabel || '')}</td>
      <td class="muted">${new Date(p.deletedAt).toLocaleString()}</td>
      <td>
        <div class="toolbar">
          <button class="btn btn-teal btn-sm" data-tr-res="${safeTrId}">Restore</button>
          <button class="btn btn-danger btn-sm" data-tr-del="${safeTrId}">Delete</button>
        </div>
      </td>
    `;
    frag.appendChild(tr);
  });
  tbody.appendChild(frag);
}
$('trash-tbody').addEventListener('click', async (e) => {
  const r = e.target.closest('[data-tr-res]');
  const d = e.target.closest('[data-tr-del]');
  if (r) { await window.api.restoreProfile(r.dataset.trRes); showToast('Profile restored'); refreshTrash(); refreshProfiles(); }
  if (d) { await window.api.permanentDeleteProfile(d.dataset.trDel); showToast('Permanently deleted'); refreshTrash(); refreshProfiles(); }
});
$('btn-empty-trash').addEventListener('click', async () => {
  const list = await window.api.listTrash();
  if (!list.length) return showToast('Recycle bin is already empty');
  if (!window.confirm(`Permanently delete all ${list.length} profile(s) in the Recycle Bin? This cannot be undone.`)) return;
  const n = await window.api.emptyTrash();
  showToast(`Emptied ${n} profiles from Recycle bin`);
  refreshTrash();
  refreshProfiles();
});

// Settings & Filters & Pagination
$('btn-settings').addEventListener('click', async () => {
  const s = await window.api.getSettings();
  $('set-browser-path').value = s.browserPath || '';
  $('set-detected-path').textContent = s.detectedBrowserPath ? `Auto-detected: ${s.detectedBrowserPath}` : 'No browser auto-detected.';
  $('set-start-url').value = s.defaultStartUrl || '';
  if ($('set-default-timezone')) $('set-default-timezone').value = s.defaultTimezone || 'auto';
  $('set-max-concurrent').value = String(s.maxConcurrentProfiles ?? 2);
  $('set-low-ram').checked = Boolean(s.lowRamMode);
  $('set-clean-cache').checked = s.autoCleanCache !== false;
  $('set-auto-throttle').checked = s.autoThrottleRam !== false;
  $('set-team-name').value = s.teamMemberName || '';
  $('set-team-role').value = s.teamRole || 'admin';
  $('set-cloud-enabled').checked = Boolean(s.cloudSyncEnabled);
  $('set-cloud-auto').checked = s.cloudSyncAuto !== false;
  $('set-cloud-endpoint').value = s.cloudSyncEndpoint || '';
  $('set-cloud-region').value = s.cloudSyncRegion || 'auto';
  $('set-cloud-bucket').value = s.cloudSyncBucket || '';
  $('set-cloud-access-key').value = s.cloudSyncAccessKey || '';
  $('set-cloud-secret-key').value = s.cloudSyncSecretKey || '';
  $('set-cloud-password').value = s.cloudSyncPassword || '';
  $('set-auto-updates').checked = s.autoCheckUpdates !== false;
  $('set-update-url').value = s.updateFeedUrl || '';
  $('set-selector-url').value = s.selectorSyncUrl || '';
  $('diag-logs-box').classList.add('hidden');
  $('cloud-test-result').textContent = '';
  if (window.api.getSystemStats) {
    window.api.getSystemStats().then((st) => {
      if (st?.resources) {
        $('system-stats-text').textContent = `Free RAM: ${st.resources.freeMemMb}/${st.resources.totalMemMb} MB · CPUs: ${st.resources.cpus} · Profiles: ${st.storage?.activeCount ?? 0}`;
      }
    }).catch(() => {});
  }
  renderUpdaterStatus(await window.api.getUpdaterStatus());
  openModal('modal-settings');
});

$('btn-prune-cache').addEventListener('click', async () => {
  const btn = $('btn-prune-cache');
  btn.disabled = true;
  btn.textContent = 'Pruning...';
  try {
    const res = await window.api.pruneInactiveCaches(14);
    showToast(`Pruned ${res.cleanedProfiles} profile(s), freed ${res.freedMb} MB`);
    if (window.api.getSystemStats) {
      const st = await window.api.getSystemStats();
      if (st?.resources) {
        $('system-stats-text').textContent = `Free RAM: ${st.resources.freeMemMb}/${st.resources.totalMemMb} MB · CPUs: ${st.resources.cpus} · Profiles: ${st.storage?.activeCount ?? 0}`;
      }
    }
  } catch (err) {
    showToast(err.message || 'Prune failed', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Prune Stale Cache (14d+)';
  }
});

if ($('btn-clean-all-caches')) {
  $('btn-clean-all-caches').addEventListener('click', async () => {
    const btn = $('btn-clean-all-caches');
    btn.disabled = true;
    btn.textContent = 'Cleaning...';
    try {
      const res = await window.api.pruneInactiveCaches(0);
      showToast(`Cleaned ${res.cleanedProfiles} profile(s), freed ${res.freedMb} MB`);
    } catch (err) {
      showToast(err.message || 'Clean failed', true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Clean All Profile Caches Now';
    }
  });
}

function renderUpdaterStatus(u) {
  if (!u) return;
  $('updater-status-text').textContent = u.message || 'Ready';
  $('btn-download-update').classList.toggle('hidden', u.state !== 'available');
  $('btn-install-update').classList.toggle('hidden', u.state !== 'downloaded');
}

$('btn-check-updates').addEventListener('click', async () => {
  $('updater-status-text').textContent = 'Checking for updates...';
  const res = await window.api.checkForUpdates();
  renderUpdaterStatus(res);
});
$('btn-download-update').addEventListener('click', async () => {
  await window.api.downloadUpdate();
});
$('btn-install-update').addEventListener('click', async () => {
  await window.api.installUpdate();
});
$('btn-sync-selectors').addEventListener('click', async () => {
  const url = $('set-selector-url').value.trim();
  if (!url) return showToast('Enter a Remote Selector JSON URL first', true);
  try {
    await window.api.syncSelectors(url);
    showToast('Platform selectors updated live!');
  } catch (err) {
    showToast(err.message || 'Selector sync failed', true);
  }
});
$('btn-view-logs').addEventListener('click', async () => {
  const box = $('diag-logs-box');
  if (!box.classList.contains('hidden')) {
    box.classList.add('hidden');
    return;
  }
  const res = await window.api.readLogs();
  box.textContent = res.recent || `No logs yet (${res.logPath})`;
  box.classList.remove('hidden');
});
if (window.api.onUpdaterStatus) {
  window.api.onUpdaterStatus((u) => renderUpdaterStatus(u));
}
$('btn-test-cloud').addEventListener('click', async () => {
  $('cloud-test-result').textContent = 'Testing connection...';
  try {
    await window.api.testCloudSync({
      endpoint: $('set-cloud-endpoint').value.trim(),
      region: $('set-cloud-region').value.trim() || 'auto',
      bucket: $('set-cloud-bucket').value.trim(),
      accessKey: $('set-cloud-access-key').value.trim(),
      secretKey: $('set-cloud-secret-key').value.trim()
    });
    $('cloud-test-result').textContent = 'Connected successfully!';
  } catch (err) {
    $('cloud-test-result').textContent = `Failed: ${err.message}`;
  }
});
$('btn-save-settings').addEventListener('click', async () => {
  await window.api.saveSettings({
    browserPath: $('set-browser-path').value.trim(),
    defaultStartUrl: $('set-start-url').value.trim(),
    defaultTimezone: $('set-default-timezone') ? $('set-default-timezone').value : 'auto',
    maxConcurrentProfiles: Math.max(0, Number($('set-max-concurrent').value) || 0),
    lowRamMode: $('set-low-ram').checked,
    autoCleanCache: $('set-clean-cache').checked,
    autoThrottleRam: $('set-auto-throttle').checked,
    teamMemberName: $('set-team-name').value.trim() || 'Operator',
    teamRole: $('set-team-role').value || 'admin',
    cloudSyncEnabled: $('set-cloud-enabled').checked,
    cloudSyncAuto: $('set-cloud-auto').checked,
    cloudSyncEndpoint: $('set-cloud-endpoint').value.trim(),
    cloudSyncRegion: $('set-cloud-region').value.trim() || 'auto',
    cloudSyncBucket: $('set-cloud-bucket').value.trim(),
    cloudSyncAccessKey: $('set-cloud-access-key').value.trim(),
    cloudSyncSecretKey: $('set-cloud-secret-key').value.trim(),
    cloudSyncPassword: $('set-cloud-password').value,
    autoCheckUpdates: $('set-auto-updates').checked,
    updateFeedUrl: $('set-update-url').value.trim(),
    selectorSyncUrl: $('set-selector-url').value.trim()
  });
  closeModal('modal-settings');
  showToast('Settings saved');
});

let searchTimer = null;
$('search-input').addEventListener('input', (e) => {
  state.search = e.target.value;
  state.page = 1;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshProfiles, 180);
});
$('filter-status').addEventListener('change', (e) => { state.statusFilter = e.target.value; state.page = 1; refreshProfiles(); });
$('filter-os').addEventListener('change', (e) => { state.osFilter = e.target.value; state.page = 1; refreshProfiles(); });
$('page-size-select').addEventListener('change', (e) => {
  state.pageSize = Number(e.target.value) || 50;
  localStorage.setItem('adb_page_size', String(state.pageSize));
  state.page = 1;
  refreshProfiles();
});
$('btn-prev').addEventListener('click', () => { if (state.page > 1) { state.page--; refreshProfiles(); } });
$('btn-next').addEventListener('click', () => { if (state.page < state.totalPages) { state.page++; refreshProfiles(); } });

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const openModals = document.querySelectorAll('.modal:not(.hidden)');
    if (openModals.length) {
      openModals[openModals.length - 1].classList.add('hidden');
    } else {
      $('popover-filters').classList.add('hidden');
      $('popover-columns').classList.add('hidden');
    }
    return;
  }
  const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
  const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';
  if (!isTyping && ((e.ctrlKey && e.key.toLowerCase() === 'f') || e.key === '/')) {
    if (state.view === 'profiles') {
      e.preventDefault();
      $('search-input').focus();
      $('search-input').select();
    }
  }
});

function patchProfileRowStatus(profileId, isRunning) {
  const item = state.currentItems.find(x => x.id === profileId);
  if (item) item.running = isRunning;

  const tr = document.querySelector(`#profile-tbody tr[data-profile-id="${CSS.escape(profileId)}"]`);
  if (tr) {
    const badge = tr.querySelector('td[data-col="status"] .badge');
    if (badge) {
      badge.className = `badge ${isRunning ? 'badge-run' : 'badge-stop'}`;
      badge.textContent = isRunning ? 'Running' : 'Stopped';
    }
    const actBtn = tr.querySelector('button[data-act="launch"], button[data-act="stop"]');
    if (actBtn) {
      actBtn.disabled = false;
      actBtn.dataset.act = isRunning ? 'stop' : 'launch';
      actBtn.className = `btn ${isRunning ? 'btn-danger' : 'btn-teal'} btn-sm`;
      actBtn.textContent = isRunning ? 'Stop' : 'Launch';
    }
  }

  window.api.listProfiles({ page: 1, pageSize: 1 }).then((res) => {
    const runCount = Number(res?.runningCount) || 0;
    $('running-pill').textContent = `${runCount} running`;
    $('running-pill').classList.toggle('hidden', runCount === 0);
    $('btn-stop-all').classList.toggle('hidden', runCount === 0);
  }).catch(() => {});
}

window.api.onProfileStatus((payload) => {
  if (state.view !== 'profiles') return;
  if (state.statusFilter !== 'all' || !payload?.profileId) {
    refreshProfiles();
  } else {
    patchProfileRowStatus(payload.profileId, payload.status === 'running');
  }
});
let profilesChangedTimer = null;
if (window.api.onProfilesChanged) {
  window.api.onProfilesChanged(() => {
    if (state.view !== 'profiles') return;
    clearTimeout(profilesChangedTimer);
    profilesChangedTimer = setTimeout(refreshProfiles, 150);
  });
}

(async function init() {
  try {
    const savedCols = JSON.parse(localStorage.getItem('adb_hidden_cols') || '[]');
    if (Array.isArray(savedCols)) {
      state.hiddenCols = new Set(savedCols);
      document.querySelectorAll('#popover-columns input[data-col]').forEach(cb => {
        cb.checked = !state.hiddenCols.has(cb.dataset.col);
      });
    }
    const savedPageSize = Number(localStorage.getItem('adb_page_size'));
    if (savedPageSize && [25, 50, 100].includes(savedPageSize)) {
      state.pageSize = savedPageSize;
      $('page-size-select').value = String(savedPageSize);
    }
  } catch (_) {}

  state.presets = await window.api.getPresets();
  const osOptions = [
    '<option value="random">Random (Coherent Mix)</option>',
    ...state.presets.osPresets.map(o => `<option value="${o.key}">${o.label}</option>`)
  ].join('');
  $('edit-os').innerHTML = osOptions;
  $('bulk-os').innerHTML = osOptions;
  $('al-os').innerHTML = osOptions;
  $('al-platform').innerHTML = [
    '<option value="auto">Auto-Detect (Cookies / Email / ID)</option>',
    ...state.presets.platforms.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`)
  ].join('');
  $('ap-platform').innerHTML = [
    '<option value="auto">Use Each Profile\'s Platform</option>',
    ...state.presets.platforms.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`)
  ].join('');
  $('edit-tz').innerHTML = [
    '<option value="auto">Auto (Match Proxy IP / Settings)</option>',
    ...state.presets.timezones.map(tz => `<option value="${tz}">${tz}</option>`)
  ].join('');
  if ($('set-default-timezone')) {
    $('set-default-timezone').innerHTML = [
      '<option value="auto">Auto (Match Proxy IP / Location)</option>',
      ...state.presets.timezones.map(tz => `<option value="${tz}">${tz}</option>`)
    ].join('');
  }

  refreshLocalApi();
  refreshProfiles();
})();

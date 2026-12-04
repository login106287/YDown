const API_BASE = 'http://127.0.0.1:3845';

const els = {
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  openDirBtn: document.getElementById('openDirBtn'),
  refreshBtn: document.getElementById('refreshBtn'),
  offlineBanner: document.getElementById('offlineBanner'),
  activeBadge: document.getElementById('activeBadge'),
  tabs: document.querySelectorAll('.tab'),
  tabDownloads: document.getElementById('tab-downloads'),
  tabSettings: document.getElementById('tab-settings'),
  currentTabCard: document.getElementById('currentTabCard'),
  currentTabTitle: document.getElementById('currentTabTitle'),
  urlForm: document.getElementById('urlForm'),
  urlInput: document.getElementById('urlInput'),
  urlSubmitBtn: document.getElementById('urlSubmitBtn'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),
  jobsList: document.getElementById('jobsList'),
  // Settings
  setDownloadDir: document.getElementById('setDownloadDir'),
  pickFolderBtn: document.getElementById('pickFolderBtn'),
  setDefaultQuality: document.getElementById('setDefaultQuality'),
  setContainer: document.getElementById('setContainer'),
  setMaxConcurrent: document.getElementById('setMaxConcurrent'),
  setCookiesBrowser: document.getElementById('setCookiesBrowser'),
  setOneClick: document.getElementById('setOneClick'),
  setNotifications: document.getElementById('setNotifications'),
  setSubtitles: document.getElementById('setSubtitles'),
  setMetadata: document.getElementById('setMetadata'),
  engineMeta: document.getElementById('engineMeta'),
  updateEngineBtn: document.getElementById('updateEngineBtn'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  saveMsg: document.getElementById('saveMsg')
};

let serverOnline = false;
let jobs = [];
let eventSource = null;
let activeTabInfo = null;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isYouTubeVideoUrl(url = '') {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host === 'youtu.be' && u.pathname.length > 1) return true;
    if (!host.endsWith('youtube.com')) return false;
    return (
      (u.pathname === '/watch' && u.searchParams.has('v')) ||
      u.pathname.startsWith('/shorts/') ||
      u.pathname.startsWith('/live/')
    );
  } catch {
    return false;
  }
}

async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function switchTab(name) {
  els.tabs.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === name);
  });
  els.tabDownloads.classList.toggle('hidden', name !== 'downloads');
  els.tabSettings.classList.toggle('hidden', name !== 'settings');
}

els.tabs.forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

function renderJobs() {
  const activeCount = jobs.filter((j) =>
    ['queued', 'fetching', 'downloading', 'merging'].includes(j.status)
  ).length;

  if (activeCount > 0) {
    els.activeBadge.textContent = String(activeCount);
    els.activeBadge.classList.remove('hidden');
  } else {
    els.activeBadge.classList.add('hidden');
  }

  const hasFinished = jobs.some((j) => ['done', 'error', 'cancelled'].includes(j.status));
  els.clearHistoryBtn.classList.toggle('hidden', !hasFinished);

  if (!jobs.length) {
    els.jobsList.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon mono">&gt;_</div>
        <div class="empty-title">No downloads yet</div>
        <div class="empty-desc">Click <strong>YDown</strong> under any YouTube video or paste a URL above.</div>
      </div>
    `;
    return;
  }

  els.jobsList.innerHTML = jobs
    .map((job) => {
      const isRun = ['queued', 'fetching', 'downloading', 'merging'].includes(job.status);
      const isDone = job.status === 'done';
      const isErr = job.status === 'error' || job.status === 'cancelled';
      const pct = Math.round(job.percent || 0);

      const cardCls = isRun ? 'is-active' : isDone ? 'is-done' : isErr ? 'is-error' : '';
      const statusCls = isDone ? 'status-done' : isErr ? 'status-err' : 'status-run';

      const leftMetric = isDone
        ? `✓ Completed${job.totalSize ? ' · ' + job.totalSize : ''}`
        : isErr
        ? `✕ ${job.status === 'cancelled' ? 'Cancelled' : 'Failed'}`
        : `${job.stage || 'Working'} · ${pct}%`;

      const rightParts = [];
      if (isRun && job.speed) rightParts.push(job.speed);
      if (isRun && job.eta) rightParts.push(`ETA ${job.eta}`);
      if (isRun && job.totalSize) rightParts.push(job.totalSize);
      const rightMetric = rightParts.join(' · ');

      return `
        <div class="job-card ${cardCls}" data-id="${escapeHtml(job.id)}">
          <div class="job-top">
            ${
              job.thumbnail
                ? `<img class="job-thumb" src="${escapeHtml(job.thumbnail)}" alt="" />`
                : `<div class="job-thumb"></div>`
            }
            <div class="job-info">
              <div class="job-title" title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</div>
              <div class="job-sub mono">
                <span class="q-pill">${escapeHtml(job.qualityLabel)}</span>
                <span>${escapeHtml((job.container || 'mp4').toUpperCase())}</span>
              </div>
            </div>
            <div class="job-actions">
              ${
                isDone
                  ? `<button class="mini-btn btn-open" data-act="open" data-path="${escapeHtml(job.outputPath || '')}">Open</button>`
                  : ''
              }
              ${
                isRun
                  ? `<button class="mini-btn btn-danger" data-act="cancel" data-id="${escapeHtml(job.id)}">Cancel</button>`
                  : `<button class="mini-btn btn-danger" data-act="delete" data-id="${escapeHtml(job.id)}" title="Remove from list">×</button>`
              }
            </div>
          </div>

          <div class="progress-track">
            <div class="progress-fill ${isErr ? 'fill-error' : ''}" style="width:${isDone ? 100 : pct}%"></div>
          </div>

          <div class="job-metrics mono">
            <span class="${statusCls}">${escapeHtml(leftMetric)}</span>
            <span>${escapeHtml(rightMetric)}</span>
          </div>

          ${job.error && job.status === 'error' ? `<div class="job-err-text mono">${escapeHtml(job.error)}</div>` : ''}
        </div>
      `;
    })
    .join('');
}

els.jobsList.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  try {
    if (act === 'open') {
      await api('/api/open-folder', {
        method: 'POST',
        body: { path: btn.dataset.path || '' }
      });
    } else if (act === 'cancel') {
      await api(`/api/cancel/${encodeURIComponent(btn.dataset.id)}`, { method: 'POST' });
    } else if (act === 'delete') {
      await api(`/api/jobs/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
    }
  } catch (err) {
    console.warn('Action failed:', err.message);
  }
});

function connectSse() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  try {
    eventSource = new EventSource(`${API_BASE}/api/events`);
    eventSource.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'jobs_snapshot' && Array.isArray(msg.payload)) {
          jobs = msg.payload;
          renderJobs();
        } else if (msg.type === 'job_added') {
          jobs = [msg.payload, ...jobs.filter((j) => j.id !== msg.payload.id)];
          renderJobs();
        } else if (msg.type === 'job_updated') {
          const idx = jobs.findIndex((j) => j.id === msg.payload.id);
          if (idx >= 0) jobs[idx] = msg.payload;
          else jobs.unshift(msg.payload);
          renderJobs();
        } else if (msg.type === 'job_removed') {
          jobs = jobs.filter((j) => j.id !== msg.payload.id);
          renderJobs();
        }
      } catch {}
    };
  } catch {}
}

async function checkHealth() {
  els.statusDot.className = 'dot dot-loading';
  els.statusText.textContent = 'connecting...';

  try {
    const health = await api('/api/health');
    serverOnline = true;
    els.statusDot.className = 'dot dot-online';
    els.statusText.textContent = `Online · yt-dlp ${health.ytdlpVersion || '?'}`;
    els.offlineBanner.classList.add('hidden');
    els.engineMeta.textContent = `yt-dlp: ${health.ytdlpVersion || 'missing'} · ffmpeg: ${
      health.ffmpegVersion ? health.ffmpegVersion.slice(0, 18) : 'missing'
    }`;

    const jobsRes = await api('/api/jobs');
    jobs = jobsRes.jobs || [];
    renderJobs();
    connectSse();
    await loadSettings();
  } catch {
    serverOnline = false;
    els.statusDot.className = 'dot dot-offline';
    els.statusText.textContent = 'Offline (127.0.0.1:3845)';
    els.offlineBanner.classList.remove('hidden');
  }
}

async function loadActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && isYouTubeVideoUrl(tab.url)) {
      activeTabInfo = {
        url: tab.url,
        title: (tab.title || 'YouTube Video').replace(/\s*-\s*YouTube\s*$/i, '').trim()
      };
      els.currentTabTitle.textContent = activeTabInfo.title;
      els.currentTabCard.classList.remove('hidden');
    } else {
      activeTabInfo = null;
      els.currentTabCard.classList.add('hidden');
    }
  } catch {
    els.currentTabCard.classList.add('hidden');
  }
}

async function enqueueUrl(url, title = '', preset = '') {
  if (!serverOnline) {
    els.offlineBanner.classList.remove('hidden');
    return;
  }
  try {
    await chrome.runtime.sendMessage({
      type: 'YDOWN_DOWNLOAD',
      payload: {
        url,
        title: title || undefined,
        preset: preset || undefined
      }
    });
  } catch (err) {
    console.error(err);
  }
}

// Active YouTube tab quick buttons
els.currentTabCard.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-quick-preset]');
  if (!btn || !activeTabInfo) return;
  enqueueUrl(activeTabInfo.url, activeTabInfo.title, btn.dataset.quickPreset);
});

// Manual URL submit
els.urlForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = els.urlInput.value.trim();
  if (!url) return;
  els.urlSubmitBtn.disabled = true;
  try {
    await enqueueUrl(url);
    els.urlInput.value = '';
  } finally {
    els.urlSubmitBtn.disabled = false;
  }
});

// Header buttons
els.openDirBtn.addEventListener('click', () => {
  if (!serverOnline) return;
  api('/api/open-folder', { method: 'POST', body: {} }).catch(() => {});
});

els.refreshBtn.addEventListener('click', () => {
  checkHealth();
  loadActiveTab();
});

els.clearHistoryBtn.addEventListener('click', async () => {
  if (!serverOnline) return;
  await api('/api/jobs/clear', { method: 'POST' });
});

// --- Settings ---
function flashSaveMsg(text, isError = false) {
  els.saveMsg.textContent = text;
  els.saveMsg.style.color = isError ? '#f87171' : '#34d399';
  els.saveMsg.classList.remove('hidden');
  els.saveMsg.scrollIntoView({ block: 'nearest' });
  setTimeout(() => els.saveMsg.classList.add('hidden'), 3500);
}

async function loadSettings() {
  const res = await chrome.runtime.sendMessage({ type: 'YDOWN_GET_SETTINGS' });
  const s = res?.settings || {};
  els.setDownloadDir.value = s.downloadDir || '';
  els.setDefaultQuality.value = s.defaultQuality || 'best_mp4';
  els.setContainer.value = s.preferredContainer || 'mp4';
  els.setMaxConcurrent.value = String(s.maxConcurrent || 2);
  els.setCookiesBrowser.value = s.cookiesBrowser || '';
  els.setOneClick.checked = Boolean(s.oneClickMode);
  els.setNotifications.checked = s.notifications !== false;
  els.setSubtitles.checked = Boolean(s.downloadSubtitles);
  els.setMetadata.checked = s.embedMetadata !== false;
}

els.pickFolderBtn.addEventListener('click', async () => {
  if (!serverOnline) return flashSaveMsg('Server is offline.', true);
  els.pickFolderBtn.disabled = true;
  els.pickFolderBtn.textContent = '...';
  try {
    const res = await api('/api/pick-folder', { method: 'POST' });
    if (res.ok && res.path) {
      els.setDownloadDir.value = res.path;
      flashSaveMsg('✓ Folder updated.');
    }
  } catch (err) {
    flashSaveMsg(err.message, true);
  } finally {
    els.pickFolderBtn.disabled = false;
    els.pickFolderBtn.textContent = 'Browse...';
  }
});

els.saveSettingsBtn.addEventListener('click', async () => {
  if (!serverOnline) return flashSaveMsg('Server is offline.', true);
  els.saveSettingsBtn.disabled = true;
  try {
    const payload = {
      downloadDir: els.setDownloadDir.value.trim(),
      defaultQuality: els.setDefaultQuality.value,
      preferredContainer: els.setContainer.value,
      maxConcurrent: Number(els.setMaxConcurrent.value) || 2,
      cookiesBrowser: els.setCookiesBrowser.value,
      oneClickMode: els.setOneClick.checked,
      notifications: els.setNotifications.checked,
      downloadSubtitles: els.setSubtitles.checked,
      embedMetadata: els.setMetadata.checked
    };
    const res = await chrome.runtime.sendMessage({
      type: 'YDOWN_SAVE_SETTINGS',
      settings: payload
    });
    if (res?.ok) {
      flashSaveMsg('✓ Settings saved.');
    } else {
      flashSaveMsg(res?.error || 'Failed to save settings', true);
    }
  } finally {
    els.saveSettingsBtn.disabled = false;
  }
});

els.updateEngineBtn.addEventListener('click', async () => {
  if (!serverOnline) return flashSaveMsg('Server is offline.', true);
  els.updateEngineBtn.disabled = true;
  els.updateEngineBtn.textContent = 'Updating...';
  try {
    const res = await api('/api/update-engine', { method: 'POST' });
    flashSaveMsg(`✓ yt-dlp ${res.ytdlpVersion || 'updated'}`);
    checkHealth();
  } catch (err) {
    flashSaveMsg(err.message, true);
  } finally {
    els.updateEngineBtn.disabled = false;
    els.updateEngineBtn.textContent = 'Update yt-dlp';
  }
});

window.addEventListener('unload', () => {
  if (eventSource) eventSource.close();
});

loadActiveTab();
checkHealth();

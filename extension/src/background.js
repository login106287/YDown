const DEFAULT_API_BASE = 'http://127.0.0.1:3845';
const POLL_ALARM = 'ydown-sync-badge';

const DEFAULT_EXT_PREFS = {
  apiBase: DEFAULT_API_BASE,
  notifications: true,
  oneClickMode: false,
  defaultQuality: 'best_mp4'
};

// Track last known statuses in session storage to notify on newly completed jobs
async function getSessionMap(key) {
  const res = await chrome.storage.session.get(key);
  return res[key] || {};
}

async function setSessionMap(key, val) {
  await chrome.storage.session.set({ [key]: val });
}

async function getPrefs() {
  const res = await chrome.storage.local.get('ydownPrefs');
  return { ...DEFAULT_EXT_PREFS, ...(res.ydownPrefs || {}) };
}

async function savePrefs(partial) {
  const current = await getPrefs();
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ ydownPrefs: next });
  return next;
}

async function apiRequest(path, options = {}) {
  const prefs = await getPrefs();
  const base = (prefs.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || 50000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${base}${path}`, {
      method: options.method || 'GET',
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { ok: res.ok, raw: text };
    }
    if (!res.ok) {
      throw new Error(json?.error || `HTTP ${res.status}`);
    }
    return json;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('Request to YDown Local Server timed out.');
    }
    if (
      err instanceof TypeError ||
      /Failed to fetch|NetworkError|fetch failed|ERR_CONNECTION_REFUSED/i.test(err.message || '')
    ) {
      throw new Error('SERVER_OFFLINE');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function updateBadgeFromJobs() {
  try {
    const data = await apiRequest('/api/jobs', { timeoutMs: 3000 });
    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    const active = jobs.filter((j) =>
      ['queued', 'fetching', 'downloading', 'merging'].includes(j.status)
    );

    const prevStatuses = await getSessionMap('jobStatuses');
    const prefs = await getPrefs();
    const nextStatuses = {};

    for (const job of jobs) {
      nextStatuses[job.id] = job.status;
      const wasActive = ['queued', 'fetching', 'downloading', 'merging'].includes(
        prevStatuses[job.id]
      );
      if (wasActive && job.status === 'done' && prefs.notifications) {
        chrome.notifications.create(`ydown-done-${job.id}`, {
          type: 'basic',
          iconUrl: chrome.runtime.getURL('assets/icon-128.png'),
          title: 'YDown — Download Complete',
          message: `${job.title} (${job.qualityLabel}${job.totalSize ? ' · ' + job.totalSize : ''})`
        });
      }
    }
    await setSessionMap('jobStatuses', nextStatuses);

    if (active.length > 0) {
      await chrome.action.setBadgeText({ text: String(active.length) });
      await chrome.action.setBadgeBackgroundColor({ color: '#06B6D4' });
      await chrome.action.setBadgeTextColor({ color: '#04131A' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
    return { online: true, activeCount: active.length, jobs };
  } catch {
    await chrome.action.setBadgeText({ text: '' });
    return { online: false, activeCount: 0, jobs: [] };
  }
}

let activePollTimer = null;
function kickShortPoll() {
  if (activePollTimer) return;
  let ticks = 0;
  activePollTimer = setInterval(async () => {
    ticks++;
    const status = await updateBadgeFromJobs();
    if (!status.online || status.activeCount === 0 || ticks > 90) {
      clearInterval(activePollTimer);
      activePollTimer = null;
    }
  }, 2500);
}

// --- Top-level MV3 Event Listeners (synchronous registration) ---

chrome.runtime.onInstalled.addListener(async () => {
  await getPrefs();
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: 0.5 });
  updateBadgeFromJobs();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: 0.5 });
  updateBadgeFromJobs();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) {
    updateBadgeFromJobs();
  }
});

chrome.notifications.onClicked.addListener(async (notifId) => {
  if (notifId.startsWith('ydown-done-')) {
    const jobId = notifId.replace('ydown-done-', '');
    try {
      const data = await apiRequest('/api/jobs', { timeoutMs: 3000 });
      const job = (data.jobs || []).find((j) => j.id === jobId);
      await apiRequest('/api/open-folder', {
        method: 'POST',
        body: { path: job?.outputPath || '' },
        timeoutMs: 3000
      });
    } catch {}
    chrome.notifications.clear(notifId);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  (async () => {
    try {
      switch (message.type) {
        case 'YDOWN_HEALTH': {
          const data = await apiRequest('/api/health', { timeoutMs: 2500 });
          sendResponse({ ok: true, data });
          break;
        }
        case 'YDOWN_INFO': {
          const qs = encodeURIComponent(message.url || '');
          const data = await apiRequest(`/api/info?url=${qs}`, { timeoutMs: 50000 });
          sendResponse({ ok: true, data: data.data });
          break;
        }
        case 'YDOWN_DOWNLOAD': {
          const data = await apiRequest('/api/download', {
            method: 'POST',
            body: message.payload,
            timeoutMs: 10000
          });
          await updateBadgeFromJobs();
          kickShortPoll();
          sendResponse({ ok: true, job: data.job });
          break;
        }
        case 'YDOWN_JOBS': {
          const data = await apiRequest('/api/jobs', { timeoutMs: 4000 });
          sendResponse({ ok: true, jobs: data.jobs || [] });
          break;
        }
        case 'YDOWN_CANCEL': {
          const data = await apiRequest(`/api/cancel/${encodeURIComponent(message.jobId)}`, {
            method: 'POST',
            timeoutMs: 5000
          });
          await updateBadgeFromJobs();
          sendResponse({ ok: true, job: data.job });
          break;
        }
        case 'YDOWN_OPEN_FOLDER': {
          await apiRequest('/api/open-folder', {
            method: 'POST',
            body: { path: message.path || '' },
            timeoutMs: 4000
          });
          sendResponse({ ok: true });
          break;
        }
        case 'YDOWN_GET_SETTINGS': {
          const prefs = await getPrefs();
          try {
            const srv = await apiRequest('/api/settings', { timeoutMs: 2500 });
            const merged = { ...prefs, ...srv.settings };
            await savePrefs({
              oneClickMode: Boolean(merged.oneClickMode),
              defaultQuality: merged.defaultQuality || 'best_mp4'
            });
            sendResponse({ ok: true, online: true, settings: merged });
          } catch {
            sendResponse({ ok: true, online: false, settings: prefs });
          }
          break;
        }
        case 'YDOWN_SAVE_SETTINGS': {
          const { notifications, ...serverPayload } = message.settings || {};
          if (typeof notifications === 'boolean') {
            await savePrefs({ notifications });
          }
          await savePrefs({
            oneClickMode: Boolean(serverPayload.oneClickMode),
            defaultQuality: serverPayload.defaultQuality || 'best_mp4'
          });
          const srv = await apiRequest('/api/settings', {
            method: 'PUT',
            body: serverPayload,
            timeoutMs: 4000
          });
          sendResponse({ ok: true, settings: { ...(await getPrefs()), ...srv.settings } });
          break;
        }
        default:
          sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message || 'Unknown error' });
    }
  })();

  return true; // keep channel open for async response
});

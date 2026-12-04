(() => {
  const HOST_ID = 'ydown-action-host';
  const POPOVER_ID = 'ydown-quality-popover';
  const TOAST_ID = 'ydown-progress-toast';

  let currentVideoUrl = '';
  let popoverEl = null;
  let toastEl = null;
  let trackedJobId = null;
  let toastPollTimer = null;
  let injectDebounce = null;

  const DOWNLOAD_SVG = `
    <svg class="ydown-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 3v12"></path>
      <path d="m7 11 5 5 5-5"></path>
      <path d="M5 20h14"></path>
    </svg>
  `;

  const BOLT_SVG = `
    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z"/>
    </svg>
  `;

  function isExtensionAlive() {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  function isDarkTheme() {
    if (document.documentElement.hasAttribute('dark')) return true;
    if (document.body?.classList.contains('dark-theme')) return true;
    // Check explicit YouTube light vs dark background without falling back to OS dark mode
    try {
      const bg = getComputedStyle(document.body || document.documentElement).backgroundColor;
      const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (m) {
        const lum = 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]);
        return lum < 128;
      }
    } catch {}
    return false;
  }

  function syncThemeClasses() {
    const dark = isDarkTheme();
    const host = document.getElementById(HOST_ID);
    if (host) host.classList.toggle('ydown-dark', dark);
    if (popoverEl) popoverEl.classList.toggle('ydown-dark', dark);
    if (toastEl) toastEl.classList.toggle('ydown-dark', dark);
  }

  function sendBg(message) {
    return new Promise((resolve) => {
      if (!isExtensionAlive()) {
        resolve({ ok: false, error: 'Extension was updated. Please reload the page (F5).' });
        return;
      }
      chrome.runtime.sendMessage(message, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(res || { ok: false, error: 'No response from extension background.' });
      });
    });
  }

  function isWatchPage() {
    return location.pathname === '/watch' && new URLSearchParams(location.search).has('v');
  }

  function isShortsPage() {
    return location.pathname.startsWith('/shorts/');
  }

  function getCurrentPageTitle() {
    const h1 =
      document.querySelector('ytd-watch-metadata h1 yt-formatted-string') ||
      document.querySelector('h1.ytd-watch-metadata') ||
      document.querySelector('ytd-reel-video-renderer[is-active] h2');
    const title = h1?.textContent?.trim();
    if (title) return title;
    return document.title.replace(/\s*-\s*YouTube\s*$/i, '').trim() || 'YouTube Video';
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function closePopover() {
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
  }

  function stopToastPoll() {
    if (toastPollTimer) {
      clearInterval(toastPollTimer);
      toastPollTimer = null;
    }
  }

  function closeToast() {
    stopToastPoll();
    trackedJobId = null;
    if (toastEl) {
      toastEl.remove();
      toastEl = null;
    }
  }

  function renderToast(job) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = TOAST_ID;
      document.body.appendChild(toastEl);
    }
    toastEl.className = `ydown-toast ${isDarkTheme() ? 'ydown-dark' : ''}`;

    const isDone = job.status === 'done';
    const isErr = job.status === 'error' || job.status === 'cancelled';
    const pct = Math.round(job.percent || 0);

    const statusClass = isDone ? 'is-done' : isErr ? 'is-error' : '';
    const statusText = isDone
      ? `✓ DONE · ${job.qualityLabel}`
      : isErr
      ? `✕ ${job.status.toUpperCase()}`
      : `↓ ${job.stage || 'Downloading'} · ${pct}%`;

    const metaParts = [];
    if (job.speed) metaParts.push(job.speed);
    if (job.eta) metaParts.push(`ETA ${job.eta}`);
    if (job.totalSize) metaParts.push(job.totalSize);
    const footLeft = isErr
      ? escapeHtml(job.error || 'Cancelled')
      : metaParts.join(' · ') || (isDone ? 'Saved to disk' : 'Initializing...');

    toastEl.innerHTML = `
      <div class="ydown-toast-top">
        <div class="ydown-toast-status ${statusClass}">${escapeHtml(statusText)}</div>
        <button class="ydown-pop-close" data-action="close-toast" title="Close">×</button>
      </div>
      <div class="ydown-toast-title" title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</div>
      <div class="ydown-progress-track">
        <div class="ydown-progress-fill" style="width:${isDone ? 100 : pct}%"></div>
      </div>
      <div class="ydown-toast-foot">
        <span>${footLeft}</span>
        ${
          isDone
            ? `<button class="ydown-toast-link" data-action="open-folder">Open Folder</button>`
            : !isErr
            ? `<button class="ydown-toast-link" style="background:rgba(239,68,68,0.14);color:#ef4444" data-action="cancel-job">Cancel</button>`
            : ''
        }
      </div>
    `;

    toastEl.querySelector('[data-action="close-toast"]')?.addEventListener('click', closeToast);
    toastEl.querySelector('[data-action="open-folder"]')?.addEventListener('click', () => {
      sendBg({ type: 'YDOWN_OPEN_FOLDER', path: job.outputPath || '' });
    });
    toastEl.querySelector('[data-action="cancel-job"]')?.addEventListener('click', async () => {
      await sendBg({ type: 'YDOWN_CANCEL', jobId: job.id });
    });
  }

  function trackJobToast(initialJob) {
    trackedJobId = initialJob.id;
    renderToast(initialJob);
    stopToastPoll();

    toastPollTimer = setInterval(async () => {
      if (!trackedJobId) return stopToastPoll();
      const res = await sendBg({ type: 'YDOWN_JOBS' });
      if (!res.ok) return;
      const found = (res.jobs || []).find((j) => j.id === trackedJobId);
      if (!found) {
        stopToastPoll();
        return;
      }
      renderToast(found);
      if (['done', 'error', 'cancelled'].includes(found.status)) {
        stopToastPoll();
        if (found.status === 'done') {
          setTimeout(() => {
            if (trackedJobId === found.id) closeToast();
          }, 9000);
        }
      }
    }, 650);
  }

  async function triggerDownload(payload) {
    closePopover();
    const res = await sendBg({
      type: 'YDOWN_DOWNLOAD',
      payload: {
        url: location.href,
        title: getCurrentPageTitle(),
        ...payload
      }
    });

    if (!res.ok) {
      if (res.error === 'SERVER_OFFLINE') {
        const host = document.getElementById(HOST_ID);
        if (host) openPopover(host, true);
        renderToast({
          id: 'offline',
          title: 'Local Engine (127.0.0.1:3845) is offline',
          qualityLabel: 'Offline',
          status: 'error',
          percent: 0,
          error: 'Run start-ydown.vbs and try again.'
        });
      } else {
        renderToast({
          id: 'err',
          title: getCurrentPageTitle(),
          qualityLabel: 'Error',
          status: 'error',
          percent: 0,
          error: res.error
        });
      }
      return;
    }

    if (res.job) {
      trackJobToast(res.job);
    }
  }

  function positionPopover(anchorEl) {
    if (!popoverEl || !anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const popRect = popoverEl.getBoundingClientRect();
    const popWidth = popRect.width || 344;
    const popHeight = popRect.height || 260;

    // Align horizontally to pill, snapping right-edge if near right viewport edge
    let left = rect.left;
    if (left + popWidth > window.innerWidth - 12) {
      left = Math.max(12, Math.min(rect.right - popWidth, window.innerWidth - popWidth - 12));
    }
    left = Math.max(12, left);

    // Prefer opening below with exact 8px gap; flip cleanly 8px above if insufficient space below
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    let top;
    if (spaceBelow >= popHeight + 8 || spaceBelow >= spaceAbove) {
      top = Math.min(rect.bottom + 8, window.innerHeight - popHeight - 12);
    } else {
      top = Math.max(12, rect.top - popHeight - 8);
    }

    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(Math.max(12, top))}px`;
  }

  async function openPopover(anchorEl, forceOfflineNotice = false) {
    if (popoverEl && !forceOfflineNotice) {
      closePopover();
      return;
    }
    closePopover();

    popoverEl = document.createElement('div');
    popoverEl.id = POPOVER_ID;
    popoverEl.className = `ydown-popover ${isDarkTheme() ? 'ydown-dark' : ''}`;
    popoverEl.innerHTML = `
      <div class="ydown-pop-header">
        <div class="ydown-pop-brand">
          ${DOWNLOAD_SVG}
          <span>YDown</span>
          <span class="ydown-pop-brand-tag">HQ ENGINE</span>
        </div>
        <button class="ydown-pop-close" title="Close (Esc)">×</button>
      </div>
      <div class="ydown-pop-body">
        <div class="ydown-state-box">
          <div class="ydown-spinner"></div>
          <div class="ydown-state-title">Scanning available streams...</div>
          <div class="ydown-state-desc">Querying Local Engine (yt-dlp) for available resolutions &amp; codecs</div>
        </div>
      </div>
    `;
    document.body.appendChild(popoverEl);
    positionPopover(anchorEl);
    popoverEl.querySelector('.ydown-pop-close')?.addEventListener('click', closePopover);

    const bodyEl = popoverEl.querySelector('.ydown-pop-body');

    const renderOffline = () => {
      if (!popoverEl) return;
      bodyEl.innerHTML = `
        <div class="ydown-state-box">
          <div class="ydown-state-title">Local Engine Offline</div>
          <div class="ydown-state-desc">
            YDown requires the Local Companion Server on <code>127.0.0.1:3845</code> to download 1080p/4K and merge streams with ffmpeg.
          </div>
          <div class="ydown-code-pill">server\\scripts\\start-ydown.vbs</div>
          <button class="ydown-action-btn" data-action="retry">Retry Connection</button>
        </div>
      `;
      bodyEl.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
        openPopover(anchorEl, false);
      });
      positionPopover(anchorEl);
    };

    if (forceOfflineNotice) {
      renderOffline();
      return;
    }

    const res = await sendBg({ type: 'YDOWN_INFO', url: location.href });
    if (!popoverEl) return;

    if (!res.ok) {
      if (res.error === 'SERVER_OFFLINE') {
        renderOffline();
        return;
      }
      bodyEl.innerHTML = `
        <div class="ydown-state-box">
          <div class="ydown-state-title">Failed to analyze video</div>
          <div class="ydown-state-desc">${escapeHtml(res.error)}</div>
          <button class="ydown-action-btn" data-action="retry">Retry</button>
        </div>
      `;
      bodyEl.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
        openPopover(anchorEl, false);
      });
      positionPopover(anchorEl);
      return;
    }

    const info = res.data;
    const videos = (info.qualities || []).filter((q) => q.type === 'video');
    const audios = (info.qualities || []).filter((q) => q.type === 'audio');

    const renderRow = (q) => {
      const badgeCls =
        q.badge === '4K'
          ? 'badge-4k'
          : q.badge === '2K'
          ? 'badge-2k'
          : q.badge === 'FHD'
          ? 'badge-fhd'
          : '';
      const tech = [q.codec, q.hdr ? 'HDR' : '', q.container.toUpperCase()]
        .filter(Boolean)
        .join(' · ');
      return `
        <button class="ydown-quality-row" data-qid="${escapeHtml(q.id)}">
          <div class="ydown-q-left">
            <span class="ydown-q-badge ${badgeCls}">${escapeHtml(q.badge)}</span>
            <div>
              <div class="ydown-q-title">${escapeHtml(q.label)}</div>
              <div class="ydown-q-sub">${escapeHtml(tech)}</div>
            </div>
          </div>
          <div class="ydown-q-right">
            <span>${escapeHtml(q.estimatedSize || 'Auto')}</span>
            ${DOWNLOAD_SVG}
          </div>
        </button>
      `;
    };

    bodyEl.innerHTML = `
      <div class="ydown-video-meta">${escapeHtml(info.title)}</div>
      <div class="ydown-section-label">Video + Audio (Auto Merge)</div>
      <div class="ydown-quality-list">
        ${videos.map(renderRow).join('')}
      </div>
      <div class="ydown-section-label">Audio Only</div>
      <div class="ydown-quality-list">
        ${audios.map(renderRow).join('')}
      </div>
    `;

    const allQualities = [...videos, ...audios];
    bodyEl.querySelectorAll('.ydown-quality-row').forEach((btn) => {
      btn.addEventListener('click', () => {
        const qid = btn.getAttribute('data-qid');
        const chosen = allQualities.find((q) => q.id === qid);
        if (!chosen) return;
        triggerDownload({
          url: info.url || location.href,
          videoId: info.id,
          title: info.title,
          channel: info.channel,
          thumbnail: info.thumbnail,
          type: chosen.type,
          qualityLabel: `${chosen.badge} · ${chosen.label}`,
          formatSelector: chosen.formatSelector,
          container: chosen.container,
          estimatedSize: chosen.estimatedSize || ''
        });
      });
    });
    positionPopover(anchorEl);
  }

  function createButtonHost(isShorts = false, isTall = false) {
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.className = `ydown-host ${isShorts ? 'ydown-shorts-float' : ''} ${
      isTall ? 'ydown-tall' : ''
    } ${isDarkTheme() ? 'ydown-dark' : ''}`;

    host.innerHTML = `
      <div class="ydown-pill">
        <button class="ydown-btn ydown-btn-main" type="button" title="YDown — Select quality & download">
          ${DOWNLOAD_SVG}
          <span>YDown</span>
        </button>
        <button class="ydown-btn ydown-btn-quick" type="button" title="Instant download with default preset (1-Click)">
          ${BOLT_SVG}
          <span>Best</span>
        </button>
      </div>
    `;

    const mainBtn = host.querySelector('.ydown-btn-main');
    const quickBtn = host.querySelector('.ydown-btn-quick');

    mainBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const prefsRes = await sendBg({ type: 'YDOWN_GET_SETTINGS' });
      if (prefsRes?.settings?.oneClickMode) {
        triggerDownload({});
      } else {
        openPopover(host);
      }
    });

    quickBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      triggerDownload({});
    });

    return host;
  }

  function injectButton() {
    if (!isExtensionAlive()) return;

    const existing = document.getElementById(HOST_ID);

    if (isWatchPage()) {
      // Remove Shorts floating button if we navigated from Shorts -> Watch
      if (existing && existing.classList.contains('ydown-shorts-float')) {
        existing.remove();
      } else if (existing && existing.isConnected) {
        return;
      }

      const actionsBar =
        document.querySelector('ytd-watch-metadata #actions #top-level-buttons-computed') ||
        document.querySelector('ytd-watch-metadata #actions-inner #top-level-buttons-computed') ||
        document.querySelector('#above-the-fold #top-level-buttons-computed') ||
        document.querySelector('ytd-watch-metadata #actions');

      if (!actionsBar) return;

      // Dynamically match YouTube action button height (40px on modern YouTube, 36px on compact layouts)
      const siblingBtn = actionsBar.querySelector('button');
      const isTall = siblingBtn ? siblingBtn.getBoundingClientRect().height >= 38 : false;

      const host = createButtonHost(false, isTall);
      actionsBar.appendChild(host);
      return;
    }

    if (isShortsPage()) {
      if (existing && !existing.classList.contains('ydown-shorts-float')) {
        existing.remove();
      } else if (existing && existing.isConnected) {
        return;
      }
      const host = createButtonHost(true);
      document.body.appendChild(host);
      return;
    }

    // Not on Watch or Shorts -> clean up
    if (existing) existing.remove();
    closePopover();
  }

  function scheduleInject() {
    clearTimeout(injectDebounce);
    injectDebounce = setTimeout(injectButton, 220);
  }

  function onNavigate() {
    if (location.href !== currentVideoUrl) {
      currentVideoUrl = location.href;
      closePopover();
    }
    scheduleInject();
    // Retry shortly after SPA hydration completes
    setTimeout(injectButton, 900);
    setTimeout(injectButton, 2000);
  }

  // Close popover when clicking outside or pressing Escape
  document.addEventListener('click', (e) => {
    if (!popoverEl) return;
    const host = document.getElementById(HOST_ID);
    if (!popoverEl.contains(e.target) && (!host || !host.contains(e.target))) {
      closePopover();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePopover();
  });

  // YouTube SPA navigation events
  window.addEventListener('yt-navigate-finish', onNavigate);
  window.addEventListener('yt-page-data-updated', scheduleInject);
  window.addEventListener('popstate', onNavigate);

  // Lightweight MutationObserver for late-rendered YouTube action bar
  const observer = new MutationObserver(() => {
    if ((isWatchPage() || isShortsPage()) && !document.getElementById(HOST_ID)) {
      scheduleInject();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  // Observe dark attribute changes on <html> to live-sync theme
  new MutationObserver(syncThemeClasses).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['dark']
  });

  onNavigate();
})();

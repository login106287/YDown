import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { getBinaries } from './binaries.mjs';
import { loadConfig, HISTORY_PATH, ensureDownloadDir } from './config.mjs';

const INFO_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_HISTORY = 50;

export function isValidYouTubeUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'youtube.com' ||
      host === 'www.youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'youtu.be'
    );
  } catch {
    return false;
  }
}

export function normalizeYouTubeUrl(rawUrl) {
  const u = new URL(rawUrl);
  // Strip playlist/index params so single video downloads fast without scanning playlists
  if (u.pathname === '/watch' && u.searchParams.has('v')) {
    return `https://www.youtube.com/watch?v=${u.searchParams.get('v')}`;
  }
  if (u.hostname === 'youtu.be' && u.pathname.length > 1) {
    const id = u.pathname.slice(1).split('/')[0];
    return `https://www.youtube.com/watch?v=${id}`;
  }
  if (u.pathname.startsWith('/shorts/')) {
    const id = u.pathname.split('/')[2];
    if (id) return `https://www.youtube.com/shorts/${id}`;
  }
  if (u.pathname.startsWith('/live/')) {
    const id = u.pathname.split('/')[2];
    if (id) return `https://www.youtube.com/watch?v=${id}`;
  }
  return rawUrl;
}

function formatBytes(bytes) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 100 ? 0 : 1)} ${units[idx]}`;
}

function friendlyCodec(vcodec = '') {
  const c = String(vcodec).toLowerCase();
  if (c.startsWith('avc1') || c.includes('h264')) return 'H.264';
  if (c.startsWith('av01') || c.includes('av1')) return 'AV1';
  if (c.startsWith('vp09') || c.startsWith('vp9')) return 'VP9';
  if (c.startsWith('hev') || c.startsWith('hvc')) return 'HEVC';
  return c.split('.')[0].toUpperCase() || 'VIDEO';
}

function resolutionBadge(height) {
  if (height >= 2160) return '4K';
  if (height >= 1440) return '2K';
  if (height >= 1080) return 'FHD';
  if (height >= 720) return 'HD';
  return 'SD';
}

function estimateStreamBytes(fmt, durationSec) {
  if (fmt.filesize && fmt.filesize > 0) return fmt.filesize;
  if (fmt.filesize_approx && fmt.filesize_approx > 0) return fmt.filesize_approx;
  if (fmt.tbr && durationSec) return Math.round((fmt.tbr * 1000 / 8) * durationSec);
  return 0;
}

export function buildQualityOptions(info, preferredContainer = 'mp4') {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  const duration = Number(info.duration) || 0;

  // Find best audio streams
  const audioFormats = formats.filter(
    (f) => f.vcodec === 'none' && f.acodec && f.acodec !== 'none'
  );
  const bestAudio =
    audioFormats
      .slice()
      .sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0))[0] || null;
  const bestAudioBytes = bestAudio ? estimateStreamBytes(bestAudio, duration) : 0;

  // Group video streams by standard height buckets
  const videoFormats = formats.filter(
    (f) => f.vcodec && f.vcodec !== 'none' && Number(f.height) >= 360
  );

  const byHeight = new Map();
  for (const f of videoFormats) {
    const h = Number(f.height);
    if (!h) continue;
    const existing = byHeight.get(h);
    const score = (x) => {
      const fpsScore = (Number(x.fps) || 30) * 10;
      const isH264 = String(x.vcodec || '').startsWith('avc1') ? 1 : 0;
      const preferH264Bonus = h <= 1080 && preferredContainer === 'mp4' ? isH264 * 500 : 0;
      const bitrateScore = (Number(x.vbr || x.tbr) || 0) / 100;
      return fpsScore + preferH264Bonus + bitrateScore;
    };
    if (!existing || score(f) > score(existing)) {
      byHeight.set(h, f);
    }
  }

  const sortedHeights = Array.from(byHeight.keys()).sort((a, b) => b - a);
  const options = [];

  for (const h of sortedHeights) {
    const f = byHeight.get(h);
    const fps = Math.round(Number(f.fps) || 0);
    const isHighFps = fps >= 50;
    const isHdr = String(f.dynamic_range || '').toUpperCase().includes('HDR');
    const videoBytes = estimateStreamBytes(f, duration);
    const hasAudioAlready = f.acodec && f.acodec !== 'none';
    const totalBytes = videoBytes + (hasAudioAlready ? 0 : bestAudioBytes);

    const container = preferredContainer === 'mkv' ? 'mkv' : 'mp4';
    const formatSelector =
      h <= 1080 && container === 'mp4'
        ? `bestvideo[height<=${h}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${h}]+bestaudio/best[height<=${h}]`
        : `bestvideo[height<=${h}]+bestaudio/best[height<=${h}]`;

    options.push({
      id: `video_${h}`,
      type: 'video',
      height: h,
      label: `${h}p${isHighFps ? fps : ''}`,
      badge: resolutionBadge(h),
      fps: fps || null,
      hdr: isHdr,
      codec: friendlyCodec(f.vcodec),
      container,
      estimatedBytes: totalBytes || null,
      estimatedSize: formatBytes(totalBytes),
      formatSelector
    });
  }

  // Always add clean Audio-only options
  options.push({
    id: 'audio_mp3',
    type: 'audio',
    height: 0,
    label: 'Audio MP3',
    badge: '320K',
    fps: null,
    hdr: false,
    codec: 'MP3',
    container: 'mp3',
    estimatedBytes: bestAudioBytes || null,
    estimatedSize: formatBytes(bestAudioBytes),
    formatSelector: 'bestaudio/best'
  });

  options.push({
    id: 'audio_m4a',
    type: 'audio',
    height: 0,
    label: 'Audio M4A',
    badge: 'AAC',
    fps: null,
    hdr: false,
    codec: 'M4A',
    container: 'm4a',
    estimatedBytes: bestAudioBytes || null,
    estimatedSize: formatBytes(bestAudioBytes),
    formatSelector: 'bestaudio[ext=m4a]/bestaudio/best'
  });

  return options;
}

export function resolvePresetFormat(preset, preferredContainer = 'mp4') {
  const container = preferredContainer === 'mkv' ? 'mkv' : 'mp4';
  switch (preset) {
    case '2160':
      return {
        qualityId: 'video_2160',
        qualityLabel: '4K · 2160p',
        type: 'video',
        container,
        formatSelector: 'bestvideo[height<=2160]+bestaudio/best[height<=2160]'
      };
    case '1440':
      return {
        qualityId: 'video_1440',
        qualityLabel: '2K · 1440p',
        type: 'video',
        container,
        formatSelector: 'bestvideo[height<=1440]+bestaudio/best[height<=1440]'
      };
    case '1080':
      return {
        qualityId: 'video_1080',
        qualityLabel: 'FHD · 1080p',
        type: 'video',
        container,
        formatSelector:
          container === 'mp4'
            ? 'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best[height<=1080]'
            : 'bestvideo[height<=1080]+bestaudio/best[height<=1080]'
      };
    case '720':
      return {
        qualityId: 'video_720',
        qualityLabel: 'HD · 720p',
        type: 'video',
        container,
        formatSelector:
          container === 'mp4'
            ? 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720]+bestaudio/best[height<=720]'
            : 'bestvideo[height<=720]+bestaudio/best[height<=720]'
      };
    case 'audio_mp3':
      return {
        qualityId: 'audio_mp3',
        qualityLabel: 'Audio MP3',
        type: 'audio',
        container: 'mp3',
        formatSelector: 'bestaudio/best'
      };
    case 'audio_m4a':
      return {
        qualityId: 'audio_m4a',
        qualityLabel: 'Audio M4A',
        type: 'audio',
        container: 'm4a',
        formatSelector: 'bestaudio[ext=m4a]/bestaudio/best'
      };
    case 'best_mp4':
    default:
      return {
        qualityId: 'best_mp4',
        qualityLabel: 'Best Quality',
        type: 'video',
        container,
        formatSelector: 'bestvideo+bestaudio/best'
      };
  }
}

export class DownloadManager extends EventEmitter {
  constructor() {
    super();
    this.jobs = [];
    this.processes = new Map(); // jobId -> ChildProcess
    this.infoCache = new Map(); // normalizedUrl -> { ts, data }
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    this.initialized = true;
    try {
      const raw = await fs.readFile(HISTORY_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Mark any previously interrupted active jobs as error/cancelled
        this.jobs = parsed.slice(0, MAX_HISTORY).map((j) => {
          if (['queued', 'fetching', 'downloading', 'merging'].includes(j.status)) {
            return { ...j, status: 'cancelled', error: 'Server restarted before completion' };
          }
          return j;
        });
      }
    } catch {
      this.jobs = [];
    }
  }

  async saveHistory() {
    try {
      const trimmed = this.jobs.slice(0, MAX_HISTORY);
      await fs.writeFile(HISTORY_PATH, JSON.stringify(trimmed, null, 2), 'utf8');
    } catch (err) {
      console.warn('[YDown] Failed to save history:', err.message);
    }
  }

  getJobs() {
    return this.jobs;
  }

  getCounts() {
    let activeCount = 0;
    let queuedCount = 0;
    for (const j of this.jobs) {
      if (['fetching', 'downloading', 'merging'].includes(j.status)) activeCount++;
      else if (j.status === 'queued') queuedCount++;
    }
    return { activeCount, queuedCount };
  }

  emitUpdate(eventType, payload) {
    this.emit('event', { type: eventType, payload, ts: Date.now() });
  }

  async fetchVideoInfo(rawUrl) {
    if (!isValidYouTubeUrl(rawUrl)) {
      throw new Error('Invalid URL or not a supported YouTube link.');
    }
    const url = normalizeYouTubeUrl(rawUrl);
    const cached = this.infoCache.get(url);
    if (cached && Date.now() - cached.ts < INFO_CACHE_TTL_MS) {
      return cached.data;
    }

    const config = await loadConfig();
    const { ytdlp } = getBinaries();

    const args = [
      '--dump-single-json',
      '--no-playlist',
      '--no-warnings',
      '--js-runtimes',
      'node'
    ];
    if (config.cookiesBrowser) {
      args.push('--cookies-from-browser', config.cookiesBrowser);
    }
    args.push(url);

    const rawJson = await new Promise((resolve, reject) => {
      const child = spawn(ytdlp, args, { windowsHide: true });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {}
        reject(new Error('Timed out while analyzing video (45s).'));
      }, 45000);

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`Failed to launch yt-dlp: ${err.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          const msg = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' | ');
          reject(new Error(msg || `yt-dlp exited with code ${code}`));
        } else {
          resolve(stdout);
        }
      });
    });

    const info = JSON.parse(rawJson);
    const qualities = buildQualityOptions(info, config.preferredContainer);

    const data = {
      id: info.id,
      url,
      title: info.title || 'YouTube Video',
      channel: info.channel || info.uploader || '',
      duration: Number(info.duration) || 0,
      durationString: info.duration_string || '',
      thumbnail: info.thumbnail || `https://i.ytimg.com/vi/${info.id}/hqdefault.jpg`,
      isShort: rawUrl.includes('/shorts/'),
      qualities
    };

    this.infoCache.set(url, { ts: Date.now(), data });
    return data;
  }

  async enqueueDownload(req) {
    if (!req?.url || !isValidYouTubeUrl(req.url)) {
      throw new Error('Invalid YouTube URL.');
    }

    const config = await loadConfig();
    const url = normalizeYouTubeUrl(req.url);

    // Resolve format either from explicit selection or default preset
    const fallbackPreset = resolvePresetFormat(
      req.preset || config.defaultQuality,
      config.preferredContainer
    );

    const isAudio =
      req.type === 'audio' ||
      req.container === 'mp3' ||
      req.container === 'm4a' ||
      fallbackPreset.type === 'audio';

    const container = req.container || fallbackPreset.container;
    const formatSelector = req.formatSelector || fallbackPreset.formatSelector;
    const qualityLabel = req.qualityLabel || fallbackPreset.qualityLabel;

    // Extract videoId for fallback thumbnail
    let videoId = req.videoId || '';
    try {
      const parsed = new URL(url);
      if (parsed.searchParams.has('v')) videoId = parsed.searchParams.get('v');
      else if (parsed.pathname.startsWith('/shorts/')) videoId = parsed.pathname.split('/')[2] || '';
    } catch {}

    const job = {
      id: crypto.randomUUID().slice(0, 8),
      url,
      videoId,
      title: req.title || 'Fetching video info...',
      channel: req.channel || '',
      thumbnail:
        req.thumbnail || (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : ''),
      type: isAudio ? 'audio' : 'video',
      qualityLabel,
      formatSelector,
      container,
      subtitles: req.subtitles ?? config.downloadSubtitles,
      status: 'queued',
      stage: 'Queued',
      percent: 0,
      speed: '',
      eta: '',
      totalSize: req.estimatedSize || '',
      downloadedSize: '',
      streamIndex: 0,
      outputPath: '',
      fileName: '',
      error: null,
      createdAt: Date.now(),
      finishedAt: null,
      logs: []
    };

    this.jobs.unshift(job);
    if (this.jobs.length > MAX_HISTORY) {
      this.jobs = this.jobs.slice(0, MAX_HISTORY);
    }
    await this.saveHistory();
    this.emitUpdate('job_added', job);

    // Trigger queue processor
    this.processQueue();
    return job;
  }

  async processQueue() {
    const config = await loadConfig();
    const { activeCount } = this.getCounts();
    if (activeCount >= config.maxConcurrent) return;

    const nextJob = [...this.jobs].reverse().find((j) => j.status === 'queued');
    if (!nextJob) return;

    this.runJob(nextJob, config);
    // Check if another slot is available
    if (activeCount + 1 < config.maxConcurrent) {
      setTimeout(() => this.processQueue(), 50);
    }
  }

  async runJob(job, config) {
    await ensureDownloadDir(config.downloadDir);
    const { ytdlp, binDir } = getBinaries();

    job.status = 'fetching';
    job.stage = 'Resolving streams...';
    this.emitUpdate('job_updated', job);

    const outputTemplate =
      job.type === 'audio'
        ? path.join(config.downloadDir, '%(title).120B.%(ext)s')
        : path.join(config.downloadDir, '%(title).120B [%(height)sp].%(ext)s');

    const args = [
      '--no-playlist',
      '--newline',
      '--progress',
      '--no-warnings',
      '--windows-filenames',
      '--restrict-filenames',
      '--js-runtimes',
      'node',
      '--concurrent-fragments',
      String(config.concurrentFragments || 4),
      '-f',
      job.formatSelector,
      '-o',
      outputTemplate,
      '--progress-template',
      'download:YDOWN_PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress._total_bytes_str)s|%(progress._total_bytes_estimate_str)s|%(progress._downloaded_bytes_str)s',
      '--print',
      'before_dl:YDOWN_TITLE|%(title)s',
      '--print',
      'after_move:YDOWN_FILE|%(filepath)s'
    ];

    if (binDir) {
      args.push('--ffmpeg-location', binDir);
    }

    if (job.type === 'audio') {
      args.push('-x', '--audio-format', job.container === 'm4a' ? 'm4a' : 'mp3', '--audio-quality', '0');
    } else {
      args.push('--merge-output-format', job.container === 'mkv' ? 'mkv' : 'mp4');
    }

    if (config.embedMetadata) {
      args.push('--embed-metadata');
    }
    if (config.embedThumbnail && job.container !== 'mkv') {
      args.push('--embed-thumbnail');
    }
    if (job.subtitles) {
      args.push(
        '--write-subs',
        '--write-auto-subs',
        '--sub-langs',
        config.subtitleLangs || 'en',
        '--embed-subs'
      );
    }
    if (config.cookiesBrowser) {
      args.push('--cookies-from-browser', config.cookiesBrowser);
    }

    args.push(job.url);

    const child = spawn(ytdlp, args, {
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1' }
    });
    this.processes.set(job.id, child);

    let lastEmitTs = 0;
    const pushLog = (line) => {
      if (!line) return;
      job.logs.push(line);
      if (job.logs.length > 20) job.logs.shift();
    };

    const handleLine = (rawLine) => {
      if (job.status === 'cancelled') return;
      const line = rawLine.trim();
      if (!line) return;

      if (line.startsWith('YDOWN_TITLE|')) {
        const t = line.slice('YDOWN_TITLE|'.length).trim();
        if (t) {
          job.title = t;
          this.emitUpdate('job_updated', job);
        }
        return;
      }

      if (line.startsWith('YDOWN_FILE|')) {
        const fp = line.slice('YDOWN_FILE|'.length).trim();
        if (fp) {
          job.outputPath = fp;
          job.fileName = path.basename(fp);
          this.emitUpdate('job_updated', job);
        }
        return;
      }

      if (line.startsWith('YDOWN_PROG|')) {
        const parts = line.split('|');
        const pctStr = (parts[1] || '').replace('%', '').trim();
        const speedStr = (parts[2] || '').trim();
        const etaStr = (parts[3] || '').trim();
        const totalStr = (parts[4] || '').trim();
        const estStr = (parts[5] || '').trim();
        const dlStr = (parts[6] || '').trim();

        const pct = parseFloat(pctStr);
        if (!Number.isNaN(pct)) {
          // Detect start of stream 2 (e.g. audio after video hit ~100%)
          if (job.status === 'downloading' && pct < 10 && job.percent > 85) {
            job.streamIndex = Math.max(2, job.streamIndex + 1);
          } else if (job.streamIndex === 0) {
            job.streamIndex = 1;
          }
          job.status = 'downloading';
          job.stage =
            job.type === 'audio'
              ? 'Downloading audio'
              : job.streamIndex > 1
              ? 'Downloading audio stream'
              : 'Downloading video stream';
          job.percent = Math.min(100, Math.max(0, pct));
        }

        if (speedStr && speedStr !== 'N/A' && speedStr !== 'Unknown B/s') {
          job.speed = speedStr;
        }
        if (etaStr && etaStr !== 'N/A' && etaStr !== 'Unknown') {
          job.eta = etaStr;
        }
        const chosenTotal =
          totalStr && totalStr !== 'N/A'
            ? totalStr
            : estStr && estStr !== 'N/A'
            ? estStr.replace(/^~/, '')
            : '';
        if (chosenTotal) job.totalSize = chosenTotal;
        if (dlStr && dlStr !== 'N/A') job.downloadedSize = dlStr;

        const now = Date.now();
        if (now - lastEmitTs >= 180 || job.percent >= 100) {
          lastEmitTs = now;
          this.emitUpdate('job_updated', job);
        }
        return;
      }

      // Detect merging / postprocessing stages
      if (
        line.includes('[Merger]') ||
        line.includes('[ExtractAudio]') ||
        line.includes('[Metadata]') ||
        line.includes('[EmbedThumbnail]') ||
        line.includes('Merging formats into')
      ) {
        job.status = 'merging';
        job.stage = line.includes('[ExtractAudio]')
          ? 'Converting audio (ffmpeg)...'
          : 'Merging streams (ffmpeg)...';
        job.percent = 99;
        job.speed = '';
        job.eta = '';
        pushLog(line);
        this.emitUpdate('job_updated', job);
        return;
      }

      if (line.includes('has already been downloaded')) {
        const m = line.match(/\[download\]\s+(.+?)\s+has already been downloaded/);
        if (m && m[1]) {
          job.outputPath = m[1].trim();
          job.fileName = path.basename(job.outputPath);
        }
      }

      pushLog(line);
    };

    let stdoutBuf = '';
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const l of lines) handleLine(l);
    });

    let stderrBuf = '';
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const lines = stderrBuf.split(/\r?\n/);
      stderrBuf = lines.pop() || '';
      for (const l of lines) {
        const trimmed = l.trim();
        if (trimmed) pushLog(trimmed);
      }
    });

    child.on('error', async (err) => {
      this.processes.delete(job.id);
      if (job.status !== 'cancelled') {
        job.status = 'error';
        job.stage = 'Failed';
        job.error = err.message;
        job.finishedAt = Date.now();
        await this.saveHistory();
        this.emitUpdate('job_updated', job);
      }
      this.processQueue();
    });

    child.on('close', async (code) => {
      this.processes.delete(job.id);
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      if (stderrBuf.trim()) pushLog(stderrBuf.trim());

      if (job.status === 'cancelled') {
        job.finishedAt = Date.now();
        await this.saveHistory();
        this.emitUpdate('job_updated', job);
        this.processQueue();
        return;
      }

      if (code === 0) {
        job.status = 'done';
        job.stage = 'Completed';
        job.percent = 100;
        job.speed = '';
        job.eta = '';
        job.finishedAt = Date.now();
        // If outputPath exists, check real final file size
        if (job.outputPath) {
          try {
            const st = await fs.stat(job.outputPath);
            job.totalSize = formatBytes(st.size) || job.totalSize;
          } catch {}
        }
      } else {
        job.status = 'error';
        job.stage = 'Error';
        const lastErr = job.logs.filter((l) => /ERROR:/i.test(l)).slice(-1)[0];
        job.error = lastErr || `yt-dlp exited with code ${code}`;
        job.finishedAt = Date.now();
      }

      await this.saveHistory();
      this.emitUpdate('job_updated', job);
      this.processQueue();
    });
  }

  async cancelJob(jobId) {
    const job = this.jobs.find((j) => j.id === jobId);
    if (!job) return null;

    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.stage = 'Cancelled';
      job.finishedAt = Date.now();
      await this.saveHistory();
      this.emitUpdate('job_updated', job);
      return job;
    }

    const child = this.processes.get(jobId);
    if (child && child.pid) {
      job.status = 'cancelled';
      job.stage = 'Cancelled';
      job.speed = '';
      job.eta = '';
      this.emitUpdate('job_updated', job);

      if (process.platform === 'win32') {
        execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      } else {
        try {
          child.kill('SIGTERM');
        } catch {}
      }
      this.processes.delete(jobId);
      await this.saveHistory();
      return job;
    }

    return job;
  }

  async deleteJob(jobId) {
    const idx = this.jobs.findIndex((j) => j.id === jobId);
    if (idx === -1) return false;
    const job = this.jobs[idx];
    if (['fetching', 'downloading', 'merging'].includes(job.status)) {
      await this.cancelJob(jobId);
    }
    this.jobs.splice(idx, 1);
    await this.saveHistory();
    this.emitUpdate('job_removed', { id: jobId });
    return true;
  }

  async clearFinished() {
    this.jobs = this.jobs.filter((j) =>
      ['queued', 'fetching', 'downloading', 'merging'].includes(j.status)
    );
    await this.saveHistory();
    this.emitUpdate('jobs_snapshot', this.jobs);
    return this.jobs;
  }
}

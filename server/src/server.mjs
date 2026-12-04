import http from 'node:http';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig, saveConfig } from './config.mjs';
import { getBinaryVersions, updateYtDlp } from './binaries.mjs';
import { DownloadManager } from './downloader.mjs';

const execFileAsync = promisify(execFile);
const SERVER_VERSION = '1.0.0';
const startedAt = Date.now();

const manager = new DownloadManager();
const sseClients = new Set();

function isAllowedOrigin(origin) {
  if (!origin) return true;
  return (
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('http://127.0.0.1:') ||
    origin.startsWith('http://localhost:')
  );
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
      if (raw.length > 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function broadcastSse(eventObj) {
  const payload = `data: ${JSON.stringify(eventObj)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

manager.on('event', (ev) => {
  broadcastSse(ev);
});

async function openInExplorer(targetPath) {
  const config = await loadConfig();
  const chosen = targetPath && typeof targetPath === 'string' ? targetPath : config.downloadDir;

  if (process.platform === 'win32') {
    if (fs.existsSync(chosen) && fs.statSync(chosen).isFile()) {
      execFile('explorer.exe', ['/select,', chosen], () => {});
    } else {
      const dirToOpen = fs.existsSync(chosen) ? chosen : config.downloadDir;
      execFile('explorer.exe', [dirToOpen], () => {});
    }
  }
}

async function pickWindowsFolder(initialDir) {
  const psScript = `
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = "Select default download folder for YDown"
$dlg.ShowNewFolderButton = $true
if (Test-Path '${String(initialDir || '').replace(/'/g, "''")}') {
  $dlg.SelectedPath = '${String(initialDir || '').replace(/'/g, "''")}'
}
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.StartPosition = 'CenterScreen'
if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dlg.SelectedPath
}
`;
  const { stdout } = await execFileAsync(
    'powershell',
    ['-NoProfile', '-STA', '-Command', psScript],
    { timeout: 120000 }
  );
  return stdout.trim() || null;
}

async function handleRequest(req, res) {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = parsedUrl.pathname;

  try {
    // Health & engine status
    if (req.method === 'GET' && pathname === '/api/health') {
      const versions = await getBinaryVersions();
      const counts = manager.getCounts();
      const config = await loadConfig();
      return sendJson(res, 200, {
        ok: true,
        service: 'ydown-local-server',
        version: SERVER_VERSION,
        ytdlpVersion: versions.ytdlpVersion,
        ffmpegVersion: versions.ffmpegVersion,
        enginesReady: Boolean(versions.ytdlpVersion && versions.ffmpegVersion),
        activeCount: counts.activeCount,
        queuedCount: counts.queuedCount,
        downloadDir: config.downloadDir,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000)
      });
    }

    // Real-time Server-Sent Events stream
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      res.write(
        `data: ${JSON.stringify({
          type: 'jobs_snapshot',
          payload: manager.getJobs(),
          ts: Date.now()
        })}\n\n`
      );
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    // Fetch video formats & metadata
    if (req.method === 'GET' && pathname === '/api/info') {
      const targetUrl = parsedUrl.searchParams.get('url');
      if (!targetUrl) {
        return sendJson(res, 400, { ok: false, error: 'Missing url parameter' });
      }
      const info = await manager.fetchVideoInfo(targetUrl);
      return sendJson(res, 200, { ok: true, data: info });
    }

    // List jobs
    if (req.method === 'GET' && pathname === '/api/jobs') {
      return sendJson(res, 200, { ok: true, jobs: manager.getJobs() });
    }

    // Start / enqueue download
    if (req.method === 'POST' && pathname === '/api/download') {
      const body = await readJsonBody(req);
      const job = await manager.enqueueDownload(body);
      return sendJson(res, 200, { ok: true, job });
    }

    // Cancel a job
    const cancelMatch = pathname.match(/^\/api\/cancel\/([^/]+)$/);
    if (req.method === 'POST' && cancelMatch) {
      const job = await manager.cancelJob(cancelMatch[1]);
      if (!job) return sendJson(res, 404, { ok: false, error: 'Job not found' });
      return sendJson(res, 200, { ok: true, job });
    }

    // Delete a single job from history
    const deleteMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
    if (req.method === 'DELETE' && deleteMatch) {
      const removed = await manager.deleteJob(deleteMatch[1]);
      return sendJson(res, removed ? 200 : 404, { ok: removed });
    }

    // Clear finished history
    if (req.method === 'POST' && pathname === '/api/jobs/clear') {
      const jobs = await manager.clearFinished();
      return sendJson(res, 200, { ok: true, jobs });
    }

    // Open folder / reveal file in Windows Explorer
    if (req.method === 'POST' && pathname === '/api/open-folder') {
      const body = await readJsonBody(req);
      await openInExplorer(body?.path);
      return sendJson(res, 200, { ok: true });
    }

    // Native Windows folder picker
    if (req.method === 'POST' && pathname === '/api/pick-folder') {
      const config = await loadConfig();
      const selected = await pickWindowsFolder(config.downloadDir);
      if (selected) {
        const updated = await saveConfig({ downloadDir: selected });
        return sendJson(res, 200, { ok: true, path: selected, settings: updated });
      }
      return sendJson(res, 200, { ok: false, cancelled: true });
    }

    // Settings
    if (req.method === 'GET' && pathname === '/api/settings') {
      const settings = await loadConfig();
      return sendJson(res, 200, { ok: true, settings });
    }

    if (req.method === 'PUT' && pathname === '/api/settings') {
      const body = await readJsonBody(req);
      const settings = await saveConfig(body);
      broadcastSse({ type: 'settings_updated', payload: settings, ts: Date.now() });
      return sendJson(res, 200, { ok: true, settings });
    }

    // Self-update yt-dlp
    if (req.method === 'POST' && pathname === '/api/update-engine') {
      const result = await updateYtDlp();
      return sendJson(res, 200, { ok: true, ...result });
    }

    return sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    console.error(`[YDown] ${req.method} ${pathname} error:`, err.message);
    return sendJson(res, 500, { ok: false, error: err.message || 'Internal Server Error' });
  }
}

async function main() {
  const config = await loadConfig();
  await manager.init();

  const server = http.createServer(handleRequest);

  // Heartbeat keep-alive for SSE clients every 20s
  setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 20000);

  server.listen(config.port, config.host, async () => {
    const versions = await getBinaryVersions();
    console.log(`[YDown] Local Server listening on http://${config.host}:${config.port}`);
    console.log(`[YDown] Download dir : ${config.downloadDir}`);
    console.log(`[YDown] yt-dlp       : ${versions.ytdlpVersion || 'NOT FOUND'}`);
    console.log(`[YDown] ffmpeg       : ${versions.ffmpegVersion || 'NOT FOUND'}`);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[YDown] Port ${config.port} is already in use (YDown server may already be running).`);
      process.exit(0);
    }
    console.error('[YDown] Server error:', err);
    process.exit(1);
  });
}

main();

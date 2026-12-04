import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BIN_DIR } from './config.mjs';

const execFileAsync = promisify(execFile);

function resolveBinary(exeName) {
  const localPath = path.join(BIN_DIR, exeName);
  if (fs.existsSync(localPath)) {
    return localPath;
  }
  return exeName;
}

export function getBinaries() {
  const ytdlp = resolveBinary('yt-dlp.exe');
  const ffmpeg = resolveBinary('ffmpeg.exe');
  const ffprobe = resolveBinary('ffprobe.exe');
  return {
    ytdlp,
    ffmpeg,
    ffprobe,
    binDir: fs.existsSync(path.join(BIN_DIR, 'ffmpeg.exe')) ? BIN_DIR : null
  };
}

let cachedVersions = null;

export async function getBinaryVersions(forceRefresh = false) {
  if (cachedVersions && !forceRefresh) return cachedVersions;

  const { ytdlp, ffmpeg } = getBinaries();
  let ytdlpVersion = null;
  let ffmpegVersion = null;

  try {
    const { stdout } = await execFileAsync(ytdlp, ['--version'], {
      timeout: 8000,
      windowsHide: true
    });
    ytdlpVersion = stdout.trim();
  } catch {
    ytdlpVersion = null;
  }

  try {
    const { stdout } = await execFileAsync(ffmpeg, ['-version'], {
      timeout: 8000,
      windowsHide: true
    });
    const firstLine = stdout.split(/\r?\n/)[0] || '';
    const m = firstLine.match(/ffmpeg version\s+([^\s]+)/i);
    ffmpegVersion = m ? m[1] : firstLine.trim();
  } catch {
    ffmpegVersion = null;
  }

  cachedVersions = { ytdlpVersion, ffmpegVersion };
  return cachedVersions;
}

export async function updateYtDlp() {
  const { ytdlp } = getBinaries();
  const { stdout, stderr } = await execFileAsync(ytdlp, ['-U'], {
    timeout: 60000,
    windowsHide: true
  });
  const versions = await getBinaryVersions(true);
  return {
    output: (stdout + '\n' + stderr).trim(),
    ytdlpVersion: versions.ytdlpVersion
  };
}

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(__dirname, '..');
export const BIN_DIR = path.join(SERVER_ROOT, 'bin');
export const CONFIG_PATH = path.join(SERVER_ROOT, 'config.json');
export const HISTORY_PATH = path.join(SERVER_ROOT, 'history.json');

export const DEFAULT_CONFIG = {
  host: '127.0.0.1',
  port: 3845,
  downloadDir: path.join(os.homedir(), 'Downloads', 'YDown'),
  defaultQuality: 'best_mp4', // best_mp4 | 2160 | 1440 | 1080 | 720 | audio_mp3 | audio_m4a
  preferredContainer: 'mp4', // mp4 | mkv
  embedMetadata: true,
  embedThumbnail: false,
  downloadSubtitles: false,
  subtitleLangs: 'en',
  maxConcurrent: 2,
  concurrentFragments: 4,
  oneClickMode: false,
  cookiesBrowser: '' // '' | 'chrome' | 'edge' | 'brave'
};

let cachedConfig = null;

export async function loadConfig() {
  if (cachedConfig) return cachedConfig;
  try {
    const raw = await fs.readFile(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    cachedConfig = { ...DEFAULT_CONFIG, ...parsed };
  } catch {
    cachedConfig = { ...DEFAULT_CONFIG };
    await saveConfig(cachedConfig);
  }
  await ensureDownloadDir(cachedConfig.downloadDir);
  return cachedConfig;
}

export async function saveConfig(next) {
  const merged = {
    ...DEFAULT_CONFIG,
    ...(cachedConfig || {}),
    ...next
  };
  // Enforce safe constraints
  merged.host = '127.0.0.1';
  merged.port = Number(merged.port) || 3845;
  merged.maxConcurrent = Math.max(1, Math.min(4, Number(merged.maxConcurrent) || 2));
  merged.concurrentFragments = Math.max(1, Math.min(8, Number(merged.concurrentFragments) || 4));
  if (!merged.downloadDir || typeof merged.downloadDir !== 'string') {
    merged.downloadDir = DEFAULT_CONFIG.downloadDir;
  }
  merged.downloadDir = merged.downloadDir.trim();
  await ensureDownloadDir(merged.downloadDir);

  cachedConfig = merged;
  await fs.writeFile(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

export async function ensureDownloadDir(dir) {
  try {
    await fs.mkdir(dir, { recursive: true });
  } catch (err) {
    console.warn(`[YDown] Could not create downloadDir "${dir}":`, err.message);
  }
}

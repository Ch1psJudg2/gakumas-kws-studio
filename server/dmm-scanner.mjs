// Node wrapper for read-only DMM PC Gakumas directory scanning & 2D background extraction.

import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function createDmmScanner({ toolsDir, mediaDir }) {
  const scriptPath = path.join(toolsDir, 'dmm_extract.py');

  async function scan(gameDir) {
    if (!gameDir || !String(gameDir).trim()) {
      return { ok: false, error: '请先填写本机 DMM 版《学园偶像大师》安装目录' };
    }
    try {
      const { stdout } = await execFileAsync(
        'python',
        [scriptPath, 'scan', '--game', String(gameDir).trim()],
        { timeout: 60000, maxBuffer: 10 * 1024 * 1024 }
      );
      return JSON.parse(stdout || '{}');
    } catch (err) {
      return { ok: false, error: `扫描失败: ${err?.stderr || err?.message || err}` };
    }
  }

  async function extractBackgrounds(gameDir, limit = 30) {
    const outDir = path.join(mediaDir, 'backgrounds', 'dmm');
    try {
      const { stdout } = await execFileAsync(
        'python',
        [scriptPath, 'extract-bg', '--game', String(gameDir).trim(), '--out', outDir, '--limit', String(limit)],
        { timeout: 180000, maxBuffer: 10 * 1024 * 1024 }
      );
      return JSON.parse(stdout || '{}');
    } catch (err) {
      return { ok: false, error: `提取失败: ${err?.stderr || err?.message || err}` };
    }
  }

  return { scan, extractBackgrounds };
}

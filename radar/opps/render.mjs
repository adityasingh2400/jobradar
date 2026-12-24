// The text of a page that is empty until its scripts run. Headless Chrome with a throwaway profile: no accounts, no cookies.

import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as http from '../lib/http.mjs';

const CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find(existsSync); // the Mac, GitHub's runners

export const textOf = (html) => http.htmlText(html.replace(/<(script|style|svg|noscript)[\s\S]*?<\/\1>/gi, ' '));

export function renderText(url, ms = 45_000) {
  if (!CHROME) return Promise.reject(new Error('no Chrome here'));
  const dir = mkdtempSync(join(tmpdir(), 'opps-page-'));
  return new Promise((ok, no) => {
    execFile(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--mute-audio', '--disable-extensions', `--user-data-dir=${dir}`, '--virtual-time-budget=12000', '--timeout=25000', '--dump-dom', url],
      { timeout: ms, killSignal: 'SIGKILL', maxBuffer: 1 << 26 }, (e, out) => {
        try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* Chrome is still letting go of it */ }
        const t = textOf(out || '');
        t.length > 40 ? ok(t) : no(new Error(e ? `render failed: ${e.message.slice(0, 60)}` : 'renders empty'));
      });
  });
}

// A daily copy of each bet log (backups/ev-bot-store-2026-12-10.json ...), the last 14 days kept. The bet log is
// the only record of results the bot can't fetch again (dry runs, CLV, its own grades): one bad write shouldn't
// lose it. Never committed (backups/ is in .gitignore).
import fs from 'node:fs';
import path from 'node:path';

const DATED = /^(.+)-(\d{4}-\d{2}-\d{2})\.json$/;

/** Copy each existing store file to dir as <name>-<date>.json (today's copy refreshed), and drop ones past keepDays. */
export function backupStores(paths, { dir = 'backups', keepDays = 14, now = new Date(), fsImpl = fs, log = console } = {}) {
  const day = new Date(now).toLocaleDateString('en-CA'); // YYYY-MM-DD, this PC's date
  let copied = 0;
  try {
    fsImpl.mkdirSync(dir, { recursive: true });
    for (const p of paths) {
      if (!fsImpl.existsSync(p)) continue;
      JSON.parse(fsImpl.readFileSync(p, 'utf8')); // never back up a broken file over a good one
      fsImpl.copyFileSync(p, path.join(dir, `${path.basename(p, '.json')}-${day}.json`));
      copied++;
    }
    const cutoff = +new Date(day) - keepDays * 86_400_000;
    for (const f of fsImpl.readdirSync(dir)) {
      const m = DATED.exec(f);
      if (m && +new Date(m[2]) < cutoff) fsImpl.unlinkSync(path.join(dir, f));
    }
  } catch (e) {
    log.warn?.(`backup: ${e.message}`);
  }
  return copied;
}

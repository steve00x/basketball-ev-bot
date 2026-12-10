import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupStores } from '../src/backup.js';

test('daily copies of the bet logs, 14 days kept, a broken file never copied', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));
  const store = path.join(root, 'ev-bot-store.json'), dad = path.join(root, 'ev-bot-store-dad.json'), dir = path.join(root, 'backups');
  fs.writeFileSync(store, '{"bets":[1]}'); fs.writeFileSync(dad, '{"bets":[2]}');
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'ev-bot-store-2026-11-01.json'), '{}'); fs.writeFileSync(path.join(dir, 'ev-bot-store-2026-12-01.json'), '{}');
  const now = new Date('2026-12-10T12:00:00');
  assert.equal(backupStores([store, dad, path.join(root, 'missing.json')], { dir, now, log: {} }), 2);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['ev-bot-store-2026-12-01.json', 'ev-bot-store-2026-12-10.json', 'ev-bot-store-dad-2026-12-10.json']);
  fs.writeFileSync(store, '{"bets":[1,'); // half-written
  assert.equal(backupStores([store], { dir, now, log: {} }), 0);
  assert.equal(fs.readFileSync(path.join(dir, 'ev-bot-store-2026-12-10.json'), 'utf8'), '{"bets":[1]}');
});

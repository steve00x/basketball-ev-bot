import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BetikaAPI } from '../src/betika/api.js';
import { betikaPaused, resumeBetika } from '../src/betika/pause.js';

test('Betika blocking this connection (403): its odds are paused 30 min, not hammered; the live feed is separate; a good reply resumes', async () => {
  let calls = 0;
  const reply = { status: 403 };
  const api = new BetikaAPI({ fetchImpl: async () => { calls++; return { ok: reply.status === 200, status: reply.status, text: async () => '{"data":[]}' }; } });
  await assert.rejects(api.getJson('https://api.betika.com/v1/uo/matches'), /HTTP 403 \(blocked\).*paused until/);
  assert.ok(betikaPaused('api'));
  await assert.rejects(api.getJson('https://api.betika.com/v1/uo/matches'), /paused until/);
  assert.equal(calls, 1); // the second call never reached Betika
  reply.status = 200;
  assert.deepEqual(await api.getJson('https://live.betika.com/v1/uo/matches'), { data: [] }); // live feed not paused
  assert.equal(calls, 2);
  resumeBetika('api'); // (30 min later)
  assert.deepEqual(await api.getJson('https://api.betika.com/v1/uo/matches'), { data: [] });
  assert.equal(betikaPaused('api'), null);
});

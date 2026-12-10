import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory, memoryCommand, secretLike } from '../src/memory.js';
import { think, forget } from '../src/brain.js';

test('memory: remember, list, forget by words, forget that, forget everything', () => {
  const m = new Memory(':memory:');
  assert.match(memoryCommand('remember that I support Arsenal', m, { brainOn: true }).lines[0], /^Noted: I support Arsenal\.$/);
  memoryCommand('Remember my daily budget is 500 shillings.', m);
  memoryCommand('keep in mind that I prefer short answers', m);
  assert.deepEqual(m.list(), ['I support Arsenal', 'my daily budget is 500 shillings', 'I prefer short answers']);
  const shown = memoryCommand('what do you remember?', m).lines;
  assert.match(shown[0], /3 things/); assert.equal(shown[1], 'I prefer short answers.');
  assert.match(memoryCommand('forget arsenal', m).lines[0], /Forgotten: I support Arsenal/);
  assert.match(memoryCommand('forget that', m).lines[0], /Forgotten: I prefer short answers/);
  assert.equal(memoryCommand('forget it', m), null); // just talk
  assert.equal(memoryCommand('remember when we won?', m), null); // a question, not a note
  assert.match(memoryCommand('forget everything', m).lines[0], /all 1 things/);
  assert.equal(m.list().length, 0);
});

test('memory: no passwords, PINs, codes or account numbers', () => {
  const m = new Memory(':memory:');
  for (const t of ['remember my mpesa pin is 1234', 'remember my password is hunter2', 'remember my number 0712 345 678', 'remember key abcdefghijklmnopqrstuvwxyz123'])
    assert.match(memoryCommand(t, m).lines[0], /rather not/, t);
  assert.equal(m.list().length, 0);
  assert.equal(secretLike('I won 1,500,000 shillings'), false);
});

test('memory survives a restart (file), and duplicates are not kept twice', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jm-')), 'jarvis-memory.json');
  const a = new Memory(file);
  a.add('I support Arsenal'); a.add('i support arsenal');
  assert.deepEqual(new Memory(file).list(), ['i support arsenal']);
});

test('the brain gets the memories and learns from REMEMBER: lines without saying them', async () => {
  forget();
  const cfg = { url: 'https://llm.test/v1', model: 'm', key: 'k', local: false, timeoutMs: 1000 };
  let sys;
  const f = async (url, opts) => { sys = JSON.parse(opts.body).messages[0].content;
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Splendid choice, Sam.\nREMEMBER: The user supports Arsenal' } }] }) }; };
  const r = await think('I support Arsenal by the way', [], { cfg, fetchFn: f, memories: ["The user's name is Sam"] });
  assert.match(sys, /WHAT YOU REMEMBER ABOUT THE USER:\n- The user's name is Sam/);
  assert.deepEqual(r.lines, ['Splendid choice, Sam.']);
  assert.deepEqual(r.learned, ['The user supports Arsenal']);
  forget();
});

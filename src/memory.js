// Jarvis's long-term memory: things you tell it ("Jarvis, remember that I support Arsenal") and things it picks up
// in conversation, kept in jarvis-memory.json in the bot's folder (never committed) so they survive restarts.
// The AI brain gets them with every question, so its answers grow to fit you. They don't change how the bot bets.
// It won't keep passwords, PINs, codes or account numbers.
import fs from 'node:fs';

const MAX_NOTES = 200, MAX_LEN = 300;

/** Looks like something that must not be written down: a password, PIN, code, key or account number. */
export function secretLike(text) {
  const t = String(text ?? '');
  return /\b(passwords?|passcodes?|pins?|otps?|api ?keys?|tokens?|secrets?|cvv|security code|login code)\b/i.test(t)
    || /[A-Za-z0-9_-]{24,}/.test(t) || /\d[\d -]{6,}\d/.test(t.replace(/\b\d{1,3}(,\d{3})+\b/g, ''));
}

export class Memory {
  constructor(path = process.env.JARVIS_MEMORY_PATH || 'jarvis-memory.json', { fsImpl = fs } = {}) {
    this.path = path; this.fs = fsImpl; this.notes = [];
    if (path === ':memory:') return;
    try { const d = JSON.parse(fsImpl.readFileSync(path, 'utf8')); if (Array.isArray(d.notes)) this.notes = d.notes; } catch { /* none yet */ }
  }

  save() {
    if (this.path === ':memory:') return;
    const tmp = `${this.path}.tmp`;
    this.fs.writeFileSync(tmp, JSON.stringify({ notes: this.notes }, null, 2));
    this.fs.renameSync(tmp, this.path);
  }

  /** Newest last. */
  list() { return this.notes.map((n) => n.text); }

  /** Keep a note. by: 'you' (you asked) or 'jarvis' (it picked it up). Returns { note } or { error }. */
  add(text, { by = 'you', now = new Date() } = {}) {
    const t = String(text ?? '').replace(/\s+/g, ' ').trim().replace(/^(that|this)\s+/i, '').replace(/[.!]+$/, '').slice(0, MAX_LEN);
    if (t.length < 3) return { error: 'empty' };
    if (secretLike(t)) return { error: 'secret' };
    const same = this.notes.findIndex((n) => n.text.toLowerCase() === t.toLowerCase());
    if (same >= 0) this.notes.splice(same, 1);
    this.notes.push({ text: t, by, at: new Date(now).toISOString() });
    while (this.notes.length > MAX_NOTES) this.notes.shift();
    this.save();
    return { note: t };
  }

  /** Forget notes containing all the given words; no words = the newest note. Returns what was forgotten. */
  forget(phrase = '') {
    const words = String(phrase).toLowerCase().split(/\W+/).filter((w) => w.length > 2 && !['that', 'about', 'the', 'what', 'you', 'told'].includes(w));
    if (!words.length && String(phrase).trim()) return [];
    const gone = words.length
      ? this.notes.filter((n) => words.every((w) => n.text.toLowerCase().includes(w)))
      : this.notes.slice(-1);
    this.notes = this.notes.filter((n) => !gone.includes(n));
    if (gone.length) this.save();
    return gone.map((n) => n.text);
  }

  clear() { const n = this.notes.length; this.notes = []; this.save(); return n; }
}

/**
 * "remember that ...", "what do you remember?", "forget ...": answered here, instantly. question: what was said,
 * without "Jarvis". Returns a reply ({ title, lines, suggest }) or null when it isn't a memory command.
 */
export function memoryCommand(question, memory, { now = new Date(), brainOn = false } = {}) {
  if (!memory) return null;
  const raw = String(question ?? '').replace(/[’]/g, "'").trim();
  const q = raw.toLowerCase();
  const reply = (lines, suggest = ['What do you remember?']) => ({ title: 'Jarvis', lines, suggest });
  let m = /^(?:please |can you |could you )?(?:remember|note|keep in mind|don't forget|do not forget|make a note)(?: that| this)?[:,]?\s+(.+)$/i.exec(raw);
  if (m && !/^(?:remember|note) (?:when|what|who|how|if|the score)\b/i.test(raw)) {
    const r = memory.add(m[1], { now });
    if (r.error === 'secret') return reply(["I'd rather not keep passwords, PINs, codes or account numbers - keep those somewhere safe."]);
    if (r.error) return reply(['Remember what? Say "remember that" and then the thing.']);
    return reply([`Noted: ${r.note}.${brainOn ? '' : ' (I use what I remember in conversation once the AI brain is set up.)'}`]);
  }
  if (/^(what do you (remember|know)( about me)?|what have i told you|what('s| is) in your memory|show (me )?(your )?memor(y|ies)|list (your )?memor(y|ies)|your memor(y|ies))\b/.test(q)) {
    const notes = memory.list();
    if (!notes.length) return reply(['Nothing yet. Tell me things with "remember that ...", and I will keep them.'], []);
    const shown = notes.slice(-15).reverse();
    return reply([`I remember ${notes.length} thing${notes.length === 1 ? '' : 's'}${notes.length > 15 ? ' - the latest 15' : ''}:`, ...shown.map((n) => `${n}.`),
      'Say "forget" and a few of its words to drop one, or "forget everything".'], []);
  }
  if (/^(forget|erase|wipe|clear) (everything|all( of it)?|all memories|your memory|my memories)\b/.test(q)) {
    const n = memory.clear();
    return reply([n ? `Done - I have forgotten all ${n} things you told me.` : 'There was nothing to forget.'], []);
  }
  if (/^(?:please )?(?:forget|delete|erase) (?:that|the last (?:one|note)|what i just (?:said|told you))$/.test(q)) {
    const gone = memory.forget('');
    return reply([gone.length ? `Forgotten: ${gone[0]}.` : 'There was nothing to forget.']);
  }
  // "forget it" / "forget about it" are just talk; "forget arsenal" drops the notes with "arsenal" in them
  m = /^(?:please )?(?:forget|delete|erase)(?: about| the note| the memory)? (?!(?:about )?it$)(.{3,})$/i.exec(raw);
  if (m) {
    const gone = memory.forget(m[1]);
    if (!gone.length) return reply([`I don't have anything about "${m[1].trim()}". Ask "what do you remember?" to see the list.`]);
    return reply([`Forgotten: ${gone.join('; ')}.`]);
  }
  return null;
}

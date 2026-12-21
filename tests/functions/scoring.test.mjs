// يُشغَّل داخل محاكي Firestore والدوال:
// npx firebase emulators:exec --project demo-kas --only firestore,functions "node --test tests/functions/scoring.test.mjs"
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp, getApps } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const fnIndex = require('./index.js');
const sweepExpired = fnIndex._sweepExpired;

if (!getApps().length) initializeApp({ projectId: 'demo-kas' });
const db = getFirestore();
const KEY = Array.from({ length: 15 }, (_, i) => i % 4);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ms = (d) => Timestamp.fromMillis(Date.now() + d);

async function reset() {
  await fetch('http://127.0.0.1:8181/emulator/v1/projects/demo-kas/databases/(default)/documents', { method: 'DELETE' });
  await db.doc('config/main').set({ limit: 15 });
  await db.doc('plans/T1').set({ did: 'D1', slots: {
    A1: { n: 1, o: ms(-3600e3), c: ms(3600e3) },
    A2: { n: 1, o: ms(-7200e3), c: ms(-300e3) }, // أُغلق قبل 5 دقائق
  } });
  await db.doc('keys/A1').set({ k: KEY });
  await db.doc('keys/A2').set({ k: KEY });
  await db.doc('depts/D1').set({ name: 'd', points: 0, last: null });
}
async function poll(ref, pred, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const s = (await ref.get()).data();
    if (pred(s)) return s;
    await wait(250);
  }
  return (await ref.get()).data();
}

before(reset);

test('submit: server computes score and adds dept points once', async () => {
  await reset();
  const ref = db.doc('attempts/T1_A1');
  const ans = KEY.map((v, i) => (i < 12 ? v : (v + 1) % 4)); // 12 صحيحة، 3 خاطئة
  await ref.set({ tid: 'T1', aid: 'A1', did: 'D1', n: 1, start: Timestamp.now(), ans });
  await ref.update({ sub: Timestamp.now() });
  const s = await poll(ref, (d) => d.score !== undefined);
  assert.equal(s.score, 12);
  const d = (await db.doc('depts/D1').get()).data();
  assert.equal(d.points, 12);
  assert.equal(d.last, 'T1_A1');
  // تسليم مكرر لا يضيف شيئًا
  await ref.update({ sub: Timestamp.now() });
  await wait(2000);
  assert.equal((await db.doc('depts/D1').get()).data().points, 12);
});

test('sweep: expired attempt without submit is scored', async () => {
  await reset();
  const ref = db.doc('attempts/T1_A2');
  await ref.set({ tid: 'T1', aid: 'A2', did: 'D1', n: 1, start: Timestamp.fromMillis(Date.now() - 7200e3), ans: KEY });
  const done = await sweepExpired();
  assert.equal(done, 1);
  const s = (await ref.get()).data();
  assert.equal(s.score, 15);
  assert.equal((await db.doc('depts/D1').get()).data().points, 15);
});

test('sweep: attempt still open is left alone', async () => {
  await reset();
  const ref = db.doc('attempts/T1_A1');
  await ref.set({ tid: 'T1', aid: 'A1', did: 'D1', n: 1, start: Timestamp.now(), ans: KEY });
  const done = await sweepExpired();
  assert.equal(done, 0);
  assert.equal((await ref.get()).data().score, undefined);
});

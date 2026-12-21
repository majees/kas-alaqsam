import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, getDocs, collection, query, where, writeBatch, serverTimestamp, Timestamp, increment, deleteDoc } from 'firebase/firestore';

let env;
const ms = (d) => Timestamp.fromMillis(Date.now() + d);
const T = 'T1', A = 'A1', ATT = `${T}_${A}`, CODE = 'abcdefgh';
const ANS_OK = Array(15).fill(0).map((_, i) => i % 4); // answers
const KEY = ANS_OK.slice();                              // correct = same
const WRONG = Array(15).fill(9);

// seed helper, bypasses rules
async function seed(fn) { await env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore())); }

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-kas',
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8181 },
  });
});
after(async () => { await env.cleanup(); });

// baseline data: admin, teacher, open slot, article, keys, dept, unused code
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    await setDoc(doc(db, 'config/owner'), { uid: 'admin1' });
    await setDoc(doc(db, 'admins/admin1'), { role: 'admin', email: 'a@x.com' });
    await setDoc(doc(db, 'admins/view1'), { role: 'viewer', email: 'v@x.com' });
    await setDoc(doc(db, 'config/main'), { limit: 15, start: ms(-3600e3), season: Timestamp.fromMillis(0) });
    await setDoc(doc(db, 'teachers', T), { name: 'م', subj: 'x', active: true });
    await setDoc(doc(db, 'plans', T), { did: 'D1', slots: { [A]: { n: 1, o: ms(-3600e3), c: ms(3600e3) } } });
    await setDoc(doc(db, 'articles', A), { title: 't', body: 'b', qs: [] });
    await setDoc(doc(db, 'keys', A), { k: KEY });
    await setDoc(doc(db, 'depts', 'D1'), { name: 'd', points: 0, last: null });
    await setDoc(doc(db, 'codes', CODE), { tid: T, uid: null });
  });
});

const dbOf = (uid, claims) => env.authenticatedContext(uid, claims).firestore();
const student = () => dbOf('stu1', { firebase: { sign_in_provider: 'anonymous' } });
const adminDb = () => dbOf('admin1', { firebase: { sign_in_provider: 'password' } });
const viewerDb = () => dbOf('view1', { firebase: { sign_in_provider: 'password' } });

// activate a device for the student (batch, as the app does)
async function activate(db = student()) {
  const b = writeBatch(db);
  b.set(doc(db, 'devices/stu1'), { tid: T, code: CODE });
  b.update(doc(db, 'codes', CODE), { uid: 'stu1', at: serverTimestamp() });
  await assertSucceeds(b.commit());
}
async function startAttempt(db = student()) {
  await assertSucceeds(setDoc(doc(db, 'attempts', ATT), {
    tid: T, aid: A, did: 'D1', n: 1, start: serverTimestamp(), ans: Array(15).fill(-1),
  }));
}

test('bootstrap: first password account can become admin and owner', async () => {
  await env.clearFirestore(); // no owner yet
  const db = dbOf('boot', { firebase: { sign_in_provider: 'password' } });
  const b = writeBatch(db);
  b.set(doc(db, 'config/owner'), { uid: 'boot' });
  b.set(doc(db, 'admins/boot'), { role: 'admin', email: 'b@x.com' });
  await assertSucceeds(b.commit());
});

test('bootstrap: anonymous user cannot take ownership', async () => {
  await env.clearFirestore();
  const db = dbOf('evil', { firebase: { sign_in_provider: 'anonymous' } });
  const b = writeBatch(db);
  b.set(doc(db, 'config/owner'), { uid: 'evil' });
  b.set(doc(db, 'admins/evil'), { role: 'admin', email: 'e@x.com' });
  await assertFails(b.commit());
});

test('bootstrap: second owner is refused once owner exists', async () => {
  const db = dbOf('evil2', { firebase: { sign_in_provider: 'password' } });
  const b = writeBatch(db);
  b.set(doc(db, 'admins/evil2'), { role: 'admin', email: 'e@x.com' });
  await assertFails(b.commit());
});

test('keys: admin can read, student and teacher device cannot', async () => {
  await activate();
  await assertSucceeds(getDoc(doc(adminDb(), 'keys', A)));
  await assertFails(getDoc(doc(student(), 'keys', A)));
  await assertFails(getDoc(doc(viewerDb(), 'keys', A)));
});

test('activation: a code can be bound once; second device refused', async () => {
  await activate();
  await assertFails(setDoc(doc(dbOf('stu2', { firebase: { sign_in_provider: 'anonymous' } }), 'devices/stu2'),
    { tid: T, code: CODE }));
});

test('attempt: device creates an attempt and answers in the window', async () => {
  await activate();
  await startAttempt();
  await assertSucceeds(updateDoc(doc(student(), 'attempts', ATT), { ans: ANS_OK }));
});

test('article: readable during open attempt only', async () => {
  await activate();
  await startAttempt();
  await assertSucceeds(getDoc(doc(student(), 'articles', A)));
  // submit, then the article must close
  await assertSucceeds(updateDoc(doc(student(), 'attempts', ATT), { ans: ANS_OK, sub: serverTimestamp() }));
  await assertFails(getDoc(doc(student(), 'articles', A)));
});

test('scoring: correct total accepted with dept points in same batch', async () => {
  await activate();
  await startAttempt();
  const db = student();
  await updateDoc(doc(db, 'attempts', ATT), { ans: ANS_OK, sub: serverTimestamp() });
  const b = writeBatch(db);
  b.update(doc(db, 'attempts', ATT), { score: 15 });
  b.update(doc(db, 'depts', 'D1'), { points: increment(15), last: ATT });
  await assertSucceeds(b.commit());
});

test('scoring: a wrong total is refused', async () => {
  await activate();
  await startAttempt();
  const db = student();
  await updateDoc(doc(db, 'attempts', ATT), { ans: ANS_OK, sub: serverTimestamp() });
  const b = writeBatch(db);
  b.update(doc(db, 'attempts', ATT), { score: 14 });
  b.update(doc(db, 'depts', 'D1'), { points: increment(14), last: ATT });
  await assertFails(b.commit());
});

test('scoring: a score cannot be overwritten once set', async () => {
  await activate();
  await startAttempt();
  const db = student();
  await updateDoc(doc(db, 'attempts', ATT), { ans: ANS_OK, sub: serverTimestamp() });
  const b = writeBatch(db);
  b.update(doc(db, 'attempts', ATT), { score: 15 });
  b.update(doc(db, 'depts', 'D1'), { points: increment(15), last: ATT });
  await b.commit();
  await assertFails(updateDoc(doc(db, 'attempts', ATT), { score: 15 }));
});

test('answers: locked after submission', async () => {
  await activate();
  await startAttempt();
  const db = student();
  await updateDoc(doc(db, 'attempts', ATT), { ans: ANS_OK, sub: serverTimestamp() });
  await assertFails(updateDoc(doc(db, 'attempts', ATT), { ans: WRONG }));
});

test('answers: must keep 15 slots', async () => {
  await activate();
  await startAttempt();
  await assertFails(updateDoc(doc(student(), 'attempts', ATT), { ans: [0, 1] }));
});

test('attempt: a second device cannot read or answer another device attempt', async () => {
  await activate();
  await startAttempt();
  const other = dbOf('stu9', { firebase: { sign_in_provider: 'anonymous' } });
  await assertFails(getDoc(doc(other, 'attempts', ATT)));
  await assertFails(updateDoc(doc(other, 'attempts', ATT), { ans: ANS_OK }));
});

test('viewer: can read results but not write', async () => {
  await activate();
  await startAttempt();
  await assertSucceeds(getDocs(collection(viewerDb(), 'attempts')));
  await assertFails(setDoc(doc(viewerDb(), 'config/main'), { limit: 0 }));
});

// Known issue in the app: DD creates the new user while signed in as that
// user, so the admins/{uid} write comes from a non-admin and must be refused.
test('KNOWN BUG: app viewer creation is refused by the rules', async () => {
  // a freshly created user writes its own admins doc while not yet an admin
  const newUser = dbOf('newview', { firebase: { sign_in_provider: 'password' } });
  await assertFails(setDoc(doc(newUser, 'admins/newview'), { role: 'viewer', email: 'n@x.com' }));
});

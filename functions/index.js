// يحسب درجة المحاولة من الخادم، فلا يحتاج المتصفح إلى مفاتيح الإجابات.
// يعمل بالتوازي مع القواعد: القواعد لا تسمح للعميل بكتابة score أو points.
const { onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');

initializeApp();
const db = getFirestore();
const N = 15; // عدد الأسئلة في المحاولة، ويطابق Bn في التطبيق وقاعدة ans.size()

// يطابق منطق القواعد: الموعد هو المؤقت أو وقت الإغلاق، أيهما أسبق
function deadlineOf(attempt, slot, limitMinutes) {
  const close = slot.c.toMillis();
  if (!limitMinutes) return close;
  const timer = attempt.start.toMillis() + limitMinutes * 60000;
  return timer > close ? close : timer;
}

// يحسب الدرجة ويكتبها مرة واحدة فقط، ويضيف النقاط للقسم في العملية نفسها
async function scoreAttempt(id) {
  const ref = db.doc(`attempts/${id}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const a = snap.data();
    if (a.score !== undefined) return false;
    const keySnap = await tx.get(db.doc(`keys/${a.aid}`));
    if (!keySnap.exists) return false;
    const key = keySnap.data().k || [];
    const ans = a.ans || [];
    let score = 0;
    for (let i = 0; i < N; i++) if (ans[i] === key[i]) score++;
    tx.update(ref, { score });
    tx.update(db.doc(`depts/${a.did}`), { points: FieldValue.increment(score), last: id });
    return true;
  });
}

// عند التسليم: يُشغَّل حين تُضاف sub إلى المحاولة
exports.scoreOnSubmit = onDocumentUpdated('attempts/{id}', async (event) => {
  const before = event.data.before.data();
  const after = event.data.after.data();
  if (!after || after.score !== undefined) return;
  if (before && before.sub !== undefined) return;
  if (after.sub === undefined) return;
  await scoreAttempt(event.params.id);
});

// المحاولات التي انتهى وقتها دون تسليم: تُحسب دوريًا، وتتجاهل المحاولات القديمة جدًا
async function sweepExpired(now = Date.now()) {
  const config = (await db.doc('config/main').get()).data() || {};
  const since = Timestamp.fromMillis(now - 24 * 3600 * 1000);
  const snaps = await db.collection('attempts').where('start', '>=', since).get();
  let done = 0;
  for (const doc of snaps.docs) {
    const a = doc.data();
    if (a.score !== undefined || a.sub !== undefined) continue;
    const plan = (await db.doc(`plans/${a.tid}`).get()).data();
    const slot = plan && plan.slots && plan.slots[a.aid];
    if (!slot) continue;
    if (now > deadlineOf(a, slot, config.limit || 0) + 2 * 60000) {
      if (await scoreAttempt(doc.id)) done++;
    }
  }
  return done;
}

exports.scoreExpired = onSchedule('every 5 minutes', async () => {
  await sweepExpired();
});

exports._sweepExpired = sweepExpired; // لاختبارات المحاكي فقط

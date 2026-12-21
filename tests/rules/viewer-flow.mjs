import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, setDoc, getDoc, writeBatch, getDocs, collection } from 'firebase/firestore';
import assert from 'node:assert/strict';

const cfg = { apiKey: 'fake', projectId: 'demo-kas' };
// start from an empty database so the bootstrap batch is the first owner write
await fetch('http://127.0.0.1:8181/emulator/v1/projects/demo-kas/databases/(default)/documents', { method: 'DELETE' });
// admin session
const adminApp = initializeApp(cfg, 'admin');
const adminAuth = getAuth(adminApp); connectAuthEmulator(adminAuth, 'http://127.0.0.1:9099', { disableWarnings: true });
const adminDb = getFirestore(adminApp); connectFirestoreEmulator(adminDb, '127.0.0.1', 8181);
await signInWithEmailAndPassword(adminAuth, 'a@x.com', 'secret1').catch(async () => {
  await createUserWithEmailAndPassword(adminAuth, 'a@x.com', 'secret1');
});
const adminUid = adminAuth.currentUser.uid;
const boot = writeBatch(adminDb);
boot.set(doc(adminDb, 'config/owner'), { uid: adminUid });
boot.set(doc(adminDb, 'admins', adminUid), { role: 'admin', email: 'a@x.com' });
await boot.commit();

// helper app, as the app does with Tm("maker")
const makerApp = initializeApp(cfg, 'maker');
const makerAuth = getAuth(makerApp); connectAuthEmulator(makerAuth, 'http://127.0.0.1:9099', { disableWarnings: true });
const newUser = (await createUserWithEmailAndPassword(makerAuth, 'v@x.com', 'secret2')).user;

// admin writes the viewer doc with the admin's Firestore instance
await setDoc(doc(adminDb, 'admins', newUser.uid), { role: 'viewer', email: 'v@x.com' });
await signOut(makerAuth);
assert.equal(adminAuth.currentUser?.uid, adminUid, 'admin session must survive');
const back = await getDoc(doc(adminDb, 'admins', newUser.uid));
assert.equal(back.data().role, 'viewer');
console.log('FLOW OK: viewer created, admin still signed in');
process.exit(0);

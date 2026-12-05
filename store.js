// Saves games outside the server's memory, so a restart (Cloud Run shutting an idle server down,
// or a new version being deployed) doesn't lose them. A reload or rejoin then picks up where it was.
//
// On Cloud Run, games go to Firestore. For local runs and tests, set STORE_DIR to save them as
// files in that folder instead; with neither, nothing is saved (handy for quick local play).
//
// Each game is one record, minus everyone's drawings, which are stored one per player so a big
// group can't push a game past Firestore's 1 MB record limit.

const fs = require('fs');
const path = require('path');

const COLLECTION = 'rooms';
const MAX_AGE_MS = 24 * 60 * 60 * 1000; // a saved game older than a day is ignored

// Sets don't survive JSON on their own; these turn them into { __set: [...] } and back.
const replacer = (k, v) => (v instanceof Set ? { __set: [...v] } : v);
const reviver = (k, v) => (v && typeof v === 'object' && Array.isArray(v.__set) ? new Set(v.__set) : v);

function firestoreStore() {
  const { Firestore } = require('@google-cloud/firestore');
  const db = new Firestore();
  const doc = (code) => db.collection(COLLECTION).doc(code);
  return {
    async save(code, json, avatars) {
      await doc(code).set({ json, updated: Date.now() });
      await Promise.all(Object.entries(avatars).map(([token, avatar]) => doc(code).collection('avatars').doc(token).set({ avatar })));
    },
    async load(code) {
      const snap = await doc(code).get();
      if (!snap.exists || Date.now() - snap.get('updated') > MAX_AGE_MS) return null;
      const pics = await doc(code).collection('avatars').get();
      return { json: snap.get('json'), avatars: Object.fromEntries(pics.docs.map((d) => [d.id, d.get('avatar')])) };
    },
    async exists(code) {
      const snap = await doc(code).get();
      return snap.exists && Date.now() - snap.get('updated') <= MAX_AGE_MS;
    },
    async remove(code) {
      const pics = await doc(code).collection('avatars').get();
      await Promise.all(pics.docs.map((d) => d.ref.delete()));
      await doc(code).delete();
    },
  };
}

function fileStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (code) => path.join(dir, `${code.replace(/[^A-Z]/g, '')}.json`);
  return {
    async save(code, json, avatars) {
      const old = fs.existsSync(file(code)) ? JSON.parse(fs.readFileSync(file(code), 'utf8')) : { avatars: {} };
      fs.writeFileSync(file(code), JSON.stringify({ json, updated: Date.now(), avatars: { ...old.avatars, ...avatars } }));
    },
    async load(code) {
      if (!fs.existsSync(file(code))) return null;
      const saved = JSON.parse(fs.readFileSync(file(code), 'utf8'));
      return Date.now() - saved.updated > MAX_AGE_MS ? null : saved;
    },
    async exists(code) { return !!(await this.load(code)); },
    async remove(code) { fs.rmSync(file(code), { force: true }); },
  };
}

const noStore = {
  async save() {}, async load() { return null; }, async exists() { return false; }, async remove() {},
};

const store = process.env.K_SERVICE ? firestoreStore() : process.env.STORE_DIR ? fileStore(process.env.STORE_DIR) : noStore;

module.exports = {
  /** Save a game. `avatars` holds only drawings not saved before (token -> PNG data URL). */
  save: (code, room, avatars) => store.save(code, JSON.stringify(room, replacer), avatars),
  /** Load a saved game, or null. Returns the room (with Sets restored) and every saved drawing. */
  async load(code) {
    const saved = await store.load(code);
    return saved && { room: JSON.parse(saved.json, reviver), avatars: saved.avatars };
  },
  exists: (code) => store.exists(code),
  remove: (code) => store.remove(code),
};

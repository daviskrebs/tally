// Cloud sync through Firebase: events, shared votes, photos, and judging groups.
// Firestore layout:
//   events/{EVENT}               the event: name, layout, categories, criteria, entries, organizer
// and under each event:
//   votes/{uid}__{address}     one judge's vote for one house
//   photos/{uid}__{address}    that vote's photo, kept apart so vote lists stay small
//   sessions/{CODE}            hostUid, status: active|ended, current: {street, num, cat, callId} | null,
//                              cancelled: [callId] (houses opened by mistake; their votes don't count)
//   sessions/{CODE}/judges/{uid}  name, doneCallId (last called house they finished)
// Firestore's offline cache queues writes when a phone loses signal.
(function () {
  const cfg = window.TALLY_FIREBASE;
  const listeners = new Set();
  const emit = kind => listeners.forEach(fn => { try { fn(kind); } catch (e) { console.error(e); } });

  const Cloud = {
    enabled: !!(cfg && window.TALLY_FB),
    eventId: null,
    uid: null, votes: [], cancelled: new Set(), session: null, sessionCode: null, judges: [], online: navigator.onLine,
    onChange(fn) { listeners.add(fn); },
  };
  window.Cloud = Cloud;
  if (!Cloud.enabled) return;

  const F = window.TALLY_FB;
  const app = F.initializeApp(cfg);
  const auth = F.getAuth(app);
  let db;
  try {
    db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
  } catch (e) {
    db = F.initializeFirestore(app, {}); // Private browsing can block the offline cache.
  }
  if (cfg.useEmulator) {
    F.connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
    F.connectFirestoreEmulator(db, 'localhost', 8080);
  }

  // Everything below the event lives under events/{EVENT}; set by Cloud.startEvent.
  let base = null;
  const ref = (...p) => F.doc(db, ...base, ...p);
  const col = (...p) => F.collection(db, ...base, ...p);
  const sessionKey = () => 'tally_session_' + Cloud.eventId;
  const slug = s => s.replace(/[^A-Za-z0-9]+/g, '_');
  Cloud.voteId = address => Cloud.uid + '__' + slug(address);

  addEventListener('online', () => { Cloud.online = true; emit('online'); });
  addEventListener('offline', () => { Cloud.online = false; emit('online'); });

  Cloud.ready = new Promise((resolve, reject) => {
    F.onAuthStateChanged(auth, user => {
      if (!user) { F.signInAnonymously(auth).catch(err => { emit('error'); reject(err); }); return; }
      Cloud.uid = user.uid;
      resolve(user.uid);
    });
  });

  // ---- Events ----
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
  const newCode = n => Array.from({ length: n }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  const eventRef = id => F.doc(db, 'events', id);
  // Create an event from a definition (see templates.js for the shape). Returns its code.
  // wanted: an optional code the organizer chose (e.g. "DAVID"); otherwise a random one.
  Cloud.createEvent = async (def, wanted) => {
    await Cloud.ready;
    for (let tries = 0; tries < 5; tries++) {
      const code = wanted || newCode(6);
      if ((await F.getDoc(eventRef(code))).exists()) {
        if (wanted) throw new Error(`The code ${wanted} is already taken. Pick another, or leave it blank.`);
        continue;
      }
      await F.setDoc(eventRef(code), {
        ...def, status: 'active', createdBy: Cloud.uid, createdAt: F.serverTimestamp(), year: new Date().getFullYear(),
        categoryKeys: def.categories.map(c => c.key), criteriaKeys: def.criteria.map(c => c.key),
      });
      return code;
    }
    throw new Error('Could not create an event code. Try again.');
  };
  Cloud.getEvent = async id => {
    await Cloud.ready;
    const snap = await F.getDoc(eventRef(id.toUpperCase()));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  };
  // Events in progress (active, started in the last 60 days), newest first.
  Cloud.listActiveEvents = async () => {
    await Cloud.ready;
    const snap = await F.getDocs(F.query(F.collection(db, 'events'), F.where('status', '==', 'active')));
    const cutoff = Date.now() - 60 * 24 * 3600 * 1000;
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .map(e => ({ ...e, createdMs: e.createdAt && e.createdAt.toMillis ? e.createdAt.toMillis() : Date.now() }))
      .filter(e => e.createdMs >= cutoff).sort((a, b) => b.createdMs - a.createdMs);
  };
  Cloud.endEvent = () => F.updateDoc(eventRef(Cloud.eventId), { status: 'ended', endedAt: F.serverTimestamp() });
  // Start syncing one event: its votes, cancelled calls, and this phone's group.
  Cloud.startEvent = id => {
    Cloud.eventId = id; base = ['events', id];
    return Cloud.ready.then(() => {
      F.onSnapshot(eventRef(id), snap => { if (snap.exists()) { Cloud.event = { id, ...snap.data() }; emit('event'); } }, err => console.error(err));
      startListeners();
    });
  };
  function startListeners() {
    F.onSnapshot(col('votes'), snap => {
      // Skip malformed documents so one bad write can't break standings.
      Cloud.votes = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(v => typeof v.address === 'string' && typeof v.total === 'number');
      emit('votes');
    }, err => { console.error(err); emit('error'); });
    // Calls the host cancelled (wrong house), across every group in this event.
    F.onSnapshot(col('sessions'), snap => {
      Cloud.cancelled = new Set(snap.docs.flatMap(d => d.data().cancelled || []));
      emit('votes');
    }, err => console.error(err));
    const saved = localStorage.getItem(sessionKey());
    if (saved) watchSession(saved);
  }

  // ---- Votes and photos ----
  // keepPhoto: the saved photo hasn't finished downloading, so leave it exactly as it is.
  Cloud.putVote = async (vote, photo, keepPhoto) => {
    const id = Cloud.voteId(vote.address);
    const data = { ...vote, judgeId: Cloud.uid, hasPhoto: !!photo || !!keepPhoto, updatedAt: F.serverTimestamp() };
    delete data.photo;
    upsertLocal({ id, ...data });
    if (keepPhoto) { F.setDoc(ref('votes', id), data).catch(err => { console.error(err); emit('error'); }); return; }
    if (photo) photoCache.set(id, photo);
    else photoCache.delete(id);
    // Not awaited: with the offline cache, writes apply locally at once and sync when online.
    F.setDoc(ref('votes', id), data).catch(err => { console.error(err); emit('error'); });
    if (photo) F.setDoc(ref('photos', id), { data: photo, judgeId: Cloud.uid }).catch(console.error);
    else F.deleteDoc(ref('photos', id)).catch(() => {});
  };
  Cloud.removeVote = address => {
    const id = Cloud.voteId(address);
    photoCache.delete(id);
    Cloud.votes = Cloud.votes.filter(v => v.id !== id);
    F.deleteDoc(ref('votes', id)).catch(console.error);
    F.deleteDoc(ref('photos', id)).catch(() => {});
  };
  // Apply a write to the in-memory list now; the snapshot listener confirms it shortly after.
  function upsertLocal(v) {
    const i = Cloud.votes.findIndex(x => x.id === v.id);
    if (i >= 0) Cloud.votes[i] = v; else Cloud.votes.push(v);
  }
  const photoCache = new Map();
  Cloud.photo = async id => {
    if (photoCache.has(id)) return photoCache.get(id);
    const snap = await F.getDoc(ref('photos', id));
    const data = snap.exists() ? snap.data().data : null;
    photoCache.set(id, data);
    return data;
  };

  // ---- Sessions ----
  let unsubSession = null, unsubJudges = null;
  function watchSession(code) {
    stopWatching();
    Cloud.sessionCode = code;
    localStorage.setItem(sessionKey(), code);
    unsubSession = F.onSnapshot(ref('sessions', code), snap => {
      if (!snap.exists()) { Cloud.leaveSession(); emit('session-missing'); return; }
      if (snap.data().status === 'ended') { dropOut(); emit('ended'); emit('session'); return; }
      Cloud.session = snap.data();
      emit('session');
    }, err => { console.error(err); emit('error'); });
    unsubJudges = F.onSnapshot(col('sessions', code, 'judges'), snap => {
      Cloud.judges = snap.docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name));
      // The host removed this judge (or their entry is gone): drop out locally; they can rejoin by code.
      if (Cloud.uid && !snap.metadata.hasPendingWrites && !Cloud.judges.some(j => j.uid === Cloud.uid)) {
        dropOut(); emit('removed'); emit('session'); return;
      }
      emit('judges');
    });
  }
  // Leave locally without touching the server (group ended, or we were removed).
  function dropOut() {
    stopWatching(); Cloud.sessionCode = null; localStorage.removeItem(sessionKey());
  }
  function stopWatching() {
    unsubSession && unsubSession();
    unsubJudges && unsubJudges();
    unsubSession = unsubJudges = null;
    Cloud.session = null; Cloud.judges = [];
  }
  Cloud.createSession = async name => {
    await Cloud.ready;
    for (let tries = 0; tries < 5; tries++) {
      const code = newCode(4);
      const r = ref('sessions', code);
      if ((await F.getDoc(r)).exists()) continue;
      await F.setDoc(r, { hostUid: Cloud.uid, hostName: name, status: 'active', current: null, createdAt: F.serverTimestamp() });
      await F.setDoc(ref('sessions', code, 'judges', Cloud.uid), { name, joinedAt: F.serverTimestamp(), doneCallId: null });
      watchSession(code);
      return code;
    }
    throw new Error('Could not create a session code. Try again.');
  };
  Cloud.joinSession = async (code, name) => {
    await Cloud.ready;
    code = code.trim().toUpperCase();
    const s = await F.getDoc(ref('sessions', code));
    if (!s.exists()) throw new Error('No group with code ' + code);
    if (s.data().status === 'ended') throw new Error('That judging group has ended');
    await F.setDoc(ref('sessions', code, 'judges', Cloud.uid), { name, joinedAt: F.serverTimestamp(), doneCallId: null });
    watchSession(code);
  };
  // Groups judging right now (started in the last 18 hours, not ended), with judge counts.
  Cloud.listActiveSessions = async () => {
    await Cloud.ready;
    const snap = await F.getDocs(F.query(col('sessions'), F.where('status', '==', 'active')));
    const cutoff = Date.now() - 18 * 3600 * 1000;
    const out = [];
    for (const d of snap.docs) {
      const s = d.data(), t = s.createdAt && s.createdAt.toMillis ? s.createdAt.toMillis() : Date.now();
      if (t < cutoff) continue;
      const judges = (await F.getDocs(col('sessions', d.id, 'judges'))).size;
      if (judges) out.push({ code: d.id, hostName: s.hostName, judges, createdAt: t });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  };
  // Host only: end the group for everyone. Votes already cast are kept.
  Cloud.endSession = () => {
    if (!Cloud.isHost()) return Promise.resolve();
    return F.updateDoc(ref('sessions', Cloud.sessionCode), { status: 'ended', current: null, endedAt: F.serverTimestamp() });
  };
  Cloud.leaveSession = () => {
    const code = Cloud.sessionCode;
    // A host leaving closes any open house so judges aren't left waiting on it.
    if (Cloud.isHost() && Cloud.session.current) F.updateDoc(ref('sessions', code), { current: null }).catch(() => {});
    if (code && Cloud.uid) F.deleteDoc(ref('sessions', code, 'judges', Cloud.uid)).catch(() => {});
    stopWatching();
    Cloud.sessionCode = null;
    localStorage.removeItem(sessionKey());
    emit('session');
  };
  // Host only: take a judge out of the session (left early, phone died). Their votes stay.
  Cloud.removeJudge = uid => {
    if (!Cloud.isHost() || uid === Cloud.uid) return;
    F.deleteDoc(ref('sessions', Cloud.sessionCode, 'judges', uid)).catch(console.error);
  };
  // Host hands hosting to another judge in the session.
  Cloud.makeHost = uid => {
    const j = Cloud.judges.find(j => j.uid === uid);
    if (!Cloud.isHost() || !j) return Promise.resolve();
    return F.updateDoc(ref('sessions', Cloud.sessionCode), { hostUid: uid, hostName: j.name });
  };
  // Any judge takes over hosting (the host is stuck or gone).
  Cloud.claimHost = name => F.updateDoc(ref('sessions', Cloud.sessionCode), { hostUid: Cloud.uid, hostName: name });
  Cloud.isHost = () => !!(Cloud.session && Cloud.session.hostUid === Cloud.uid);
  // Host only: send every judge in the session to this house.
  // cat: the category every judge scores this house in, chosen by the host.
  Cloud.callHouse = (street, num, cat) => {
    if (!Cloud.isHost()) return;
    if (street && (Cloud.session.current || !cat)) return; // one open house at a time, category required
    const current = street ? { street, num: String(num), cat, callId: Date.now().toString(36) } : null;
    F.updateDoc(ref('sessions', Cloud.sessionCode), { current }).catch(console.error);
  };
  // Host only: close the open house and void its votes (opened the wrong house or category).
  Cloud.cancelHouse = () => {
    const c = Cloud.isHost() && Cloud.session.current;
    if (!c) return Promise.resolve();
    Cloud.cancelled.add(c.callId);
    return F.updateDoc(ref('sessions', Cloud.sessionCode), { current: null, cancelled: F.arrayUnion(c.callId) });
  };
  // Tell the host this judge is finished with the called house (scored or skipped).
  Cloud.markDone = callId => {
    if (!Cloud.sessionCode) return;
    F.updateDoc(ref('sessions', Cloud.sessionCode, 'judges', Cloud.uid), { doneCallId: callId }).catch(console.error);
  };
})();

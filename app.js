(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const SB = window.SKSupabase;
  const Voice = window.SKVoice;

  const STATE_KEY = 'offline-scorekeeper-v1';
  const SESSIONS_KEY = 'c211-scorekeeper-sessions-v1';
  const ROSTER_KEY = 'c211-scorekeeper-roster-v1';
  const ALIASES_KEY = 'c211-scorekeeper-aliases-v1';
  const HISTORY_KEY = 'c211-scorekeeper-history-v1';
  const DELETED_KEY = 'c211-scorekeeper-deleted-v1';
  const SYNC_META_KEY = 'c211-scorekeeper-syncmeta-v1';
  const SOUND_KEY = 'c211-scorekeeper-sound-v1';
  const VOICE_KEY = 'c211-scorekeeper-voice-v1';
  const IDB_NAME = 'c211-scorekeeper-db';
  const IDB_STORE = 'kv';

  const DEFAULT_ROSTER = ['ali', 'rafi', 'loren', 'suns'];

  function makeEmptyState(names) {
    const cleanNames = Array.isArray(names) && names.length ? [...names] : [...DEFAULT_ROSTER];
    return {
      names: cleanNames,
      rounds: Array.from({ length: 7 }, () => cleanNames.map(() => 0))
    };
  }

  let playerRoster = [...DEFAULT_ROSTER];
  let nameAliases = {};
  let editingRosterKey = null;
  let sessions = [{
    id: 'game-1',
    title: 'Game 1',
    updatedAt: new Date().toISOString(),
    state: makeEmptyState()
  }];
  let activeSessionId = 'game-1';
  let state = sessions[0].state;
  let localHistory = [];
  let deletedIds = [];
  let sessionsUpdatedAt = 0;
  let clearTs = 0;
  let lastLocalEditAt = 0;
  let cloudMode = 'local'; // 'supabase' | 'local'
  let supabaseTableMissing = false;
  let cloudPushTimer = null;
  let cloudPollTimer = null;
  let isApplyingRemote = false;
  let autoSound = true;
  let voiceEnabled = true;
  let r = 0, c = 0, active = false, fresh = true, undoStack = [];
  let toastTimer = null, confirmClear = false, openPickerCol = null, historyPeriod = 'all';
  let hasLocalBoard = false;
  let hasLocalHistory = false;
  let hasLocalRoster = false;
  let hasLocalAliases = false;
  let userEditedState = false;
  let userEditedHistory = false;
  let lsAvailable = false;

  try {
    const probeKey = '__c211_probe__';
    localStorage.setItem(probeKey, '1');
    localStorage.removeItem(probeKey);
    lsAvailable = true;
  } catch (e) {}

  function isValidState(s) {
    return (
      s &&
      Array.isArray(s.names) && s.names.length > 0 &&
      Array.isArray(s.rounds) && s.rounds.length > 0 &&
      s.rounds.every(a => Array.isArray(a) && a.length === s.names.length && a.every(Number.isSafeInteger))
    );
  }

  function sanitizeMatches(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.filter(item =>
      item &&
      typeof item.date === 'string' &&
      !Number.isNaN(new Date(item.date).getTime()) &&
      Array.isArray(item.players) &&
      item.players.length > 0
    ).map((item, idx) => ({
      ...item,
      id: item.id != null ? String(item.id) : `legacy-${item.date}-${idx}`
    }));
  }

  function toBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }

  function fromBase64(b64) {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  function isValidSessionsPayload(p) {
    return (
      p &&
      Array.isArray(p.sessions) &&
      p.sessions.length > 0 &&
      p.sessions.every(item => item && typeof item.id === 'string' && isValidState(item.state))
    );
  }

  function sanitizeRoster(arr) {
    if (!Array.isArray(arr)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of arr) {
      const clean = String(raw || '').trim().slice(0, 30);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(clean);
      }
    }
    return out;
  }

  function sanitizeAliases(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const cleanK = String(k || '').trim().toLowerCase();
      const cleanV = String(v || '').trim().slice(0, 30);
      if (cleanK && cleanV && cleanK !== cleanV.toLowerCase()) {
        out[cleanK] = cleanV;
      }
    }
    return out;
  }

  function resolveCanonicalName(rawName) {
    const clean = String(rawName || 'Player').trim() || 'Player';
    return nameAliases[clean.toLowerCase()] || clean;
  }

  function ensureRosterCoversBoard() {
    const seen = new Set(playerRoster.map(n => n.toLowerCase()));
    let added = false;
    for (const sess of sessions) {
      for (const n of sess.state.names) {
        const clean = String(n || '').trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase());
          playerRoster.push(clean);
          added = true;
        }
      }
    }
    if (added) saveRosterOnly();
  }

  function saveRosterOnly() {
    try {
      localStorage.setItem(ROSTER_KEY, JSON.stringify(playerRoster));
      localStorage.setItem(ALIASES_KEY, JSON.stringify(nameAliases));
    } catch (e) {}
    idbSet(ROSTER_KEY, playerRoster);
    idbSet(ALIASES_KEY, nameAliases);
  }

  function applyRemoteClearTs(remoteClearTs) {
    const rClear = Number(remoteClearTs) || 0;
    if (rClear > clearTs) {
      clearTs = rClear;
      localHistory = localHistory.filter(m => new Date(m.date).getTime() > clearTs);
      saveSyncMeta();
      saveHistory(true);
      if (!$('historyModal').hidden) renderHistoryModal();
    }
  }

  function applySessionsPayload(p) {
    const metaHolder = p.sessions.find(item => Array.isArray(item?.roster) || (item?.aliases && typeof item.aliases === 'object') || Number(item?.clearTs) > 0);
    if (metaHolder?.clearTs) applyRemoteClearTs(metaHolder.clearTs);
    if (metaHolder?.aliases && typeof metaHolder.aliases === 'object') {
      nameAliases = sanitizeAliases(metaHolder.aliases);
    }
    if (Array.isArray(metaHolder?.roster) && metaHolder.roster.length) {
      const cleaned = sanitizeRoster(metaHolder.roster);
      if (cleaned.length) {
        playerRoster = cleaned;
        saveRosterOnly();
      }
    }
    sessions = p.sessions.map((item, idx) => ({
      id: String(item.id),
      title: String(item.title || ('Game ' + (idx + 1))),
      updatedAt: item.updatedAt || new Date().toISOString(),
      state: item.state
    }));
    const found = sessions.find(s => s.id === p.activeSessionId) || sessions[0];
    activeSessionId = found.id;
    state = found.state;
    ensureRosterCoversBoard();
  }

  function getActiveSession() {
    let found = sessions.find(s => s.id === activeSessionId);
    if (!found) {
      found = sessions[0];
      activeSessionId = found.id;
    }
    found.state = state;
    return found;
  }

  function switchSession(id) {
    const target = sessions.find(s => s.id === id);
    if (!target) return;
    getActiveSession();
    activeSessionId = target.id;
    state = target.state;
    undoStack = [];
    r = 0; c = 0; active = false; fresh = true;
    saveState();
    render();
  }

  function createNewSession(customNames) {
    getActiveSession();
    const nextNum = sessions.length + 1;
    const newId = 'game-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5);
    const newSess = {
      id: newId,
      title: 'Game ' + nextNum,
      updatedAt: new Date().toISOString(),
      state: makeEmptyState(customNames || state.names)
    };
    sessions.push(newSess);
    activeSessionId = newSess.id;
    state = newSess.state;
    undoStack = [];
    r = 0; c = 0; active = false; fresh = true;
    saveState();
    render();
    return newSess;
  }

  function syncHashFallback() {
    if (lsAvailable || typeof history === 'undefined' || !history.replaceState) return;
    try {
      const activeSess = getActiveSession();
      const payload = JSON.stringify({
        sessions,
        activeSessionId: activeSess.id,
        playerRoster,
        nameAliases,
        localHistory
      });
      const encoded = toBase64(payload);
      if (encoded.length < 30000) {
        history.replaceState(null, '', '#d=' + encoded);
      }
    } catch (e) {}
  }

  function openIdb() {
    return new Promise(resolve => {
      if (!('indexedDB' in window)) return resolve(null);
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
  }

  const idbPromise = openIdb();

  function idbSet(key, val) {
    idbPromise.then(db => {
      if (!db) return;
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(val, key);
      } catch (e) {}
    });
  }

  function idbGet(key) {
    return idbPromise.then(db => new Promise(resolve => {
      if (!db) return resolve(undefined);
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(undefined);
      } catch (e) {
        resolve(undefined);
      }
    }));
  }

  try {
    const rr = sanitizeRoster(JSON.parse(localStorage.getItem(ROSTER_KEY)));
    if (rr.length) {
      playerRoster = rr;
      hasLocalRoster = true;
    }
  } catch (e) {}

  try {
    const rawAliases = localStorage.getItem(ALIASES_KEY);
    if (rawAliases !== null) {
      nameAliases = sanitizeAliases(JSON.parse(rawAliases));
      hasLocalAliases = true;
    }
  } catch (e) {}

  try {
    const sp = JSON.parse(localStorage.getItem(SESSIONS_KEY));
    if (isValidSessionsPayload(sp)) {
      applySessionsPayload(sp);
      hasLocalBoard = true;
    } else {
      const s = JSON.parse(localStorage.getItem(STATE_KEY));
      if (isValidState(s)) {
        sessions[0].state = s;
        state = s;
        hasLocalBoard = true;
      }
    }
  } catch (e) {}

  try {
    const rawH = localStorage.getItem(HISTORY_KEY);
    if (rawH !== null) {
      localHistory = sanitizeMatches(JSON.parse(rawH));
      hasLocalHistory = true;
    }
  } catch (e) {}

  try {
    const dl = JSON.parse(localStorage.getItem(DELETED_KEY));
    if (Array.isArray(dl)) deletedIds = dl.map(String);
  } catch (e) {}

  try {
    const sm = JSON.parse(localStorage.getItem(SYNC_META_KEY));
    if (sm && typeof sm === 'object') {
      sessionsUpdatedAt = Number(sm.sessionsUpdatedAt) || 0;
      clearTs = Number(sm.clearTs) || 0;
    }
  } catch (e) {}

  try {
    const sPref = localStorage.getItem(SOUND_KEY);
    if (sPref === '0') autoSound = false;
  } catch (e) {}

  try {
    const vPref = localStorage.getItem(VOICE_KEY);
    if (vPref === '0') voiceEnabled = false;
  } catch (e) {}

  try {
    if (location.hash && location.hash.startsWith('#d=')) {
      const parsed = JSON.parse(fromBase64(location.hash.slice(3)));
      if (!hasLocalBoard) {
        if (isValidSessionsPayload(parsed)) {
          applySessionsPayload(parsed);
          hasLocalBoard = true;
        } else if (isValidState(parsed?.state)) {
          sessions[0].state = parsed.state;
          state = parsed.state;
          hasLocalBoard = true;
        }
      }
      if (!hasLocalHistory && Array.isArray(parsed?.localHistory)) {
        localHistory = sanitizeMatches(parsed.localHistory);
        hasLocalHistory = true;
      }
      if (Array.isArray(parsed?.playerRoster)) {
        const rr = sanitizeRoster(parsed.playerRoster);
        if (rr.length) playerRoster = rr;
      }
      if (!hasLocalAliases && parsed?.nameAliases && typeof parsed.nameAliases === 'object') {
        nameAliases = sanitizeAliases(parsed.nameAliases);
        hasLocalAliases = true;
      }
    }
  } catch (e) {}

  ensureRosterCoversBoard();

  function saveSyncMeta() {
    const meta = { sessionsUpdatedAt, clearTs };
    try { localStorage.setItem(SYNC_META_KEY, JSON.stringify(meta)); } catch (e) {}
    idbSet(SYNC_META_KEY, meta);
  }

  function saveDeletedIds() {
    deletedIds = deletedIds.slice(-500);
    try { localStorage.setItem(DELETED_KEY, JSON.stringify(deletedIds)); } catch (e) {}
    idbSet(DELETED_KEY, deletedIds);
  }

  function serializeSessionsWithMeta() {
    return sessions.map((s, idx) =>
      idx === 0
        ? { ...s, roster: playerRoster, aliases: nameAliases, clearTs }
        : { id: s.id, title: s.title, updatedAt: s.updatedAt, state: s.state }
    );
  }

  function saveState(skipCloud) {
    if (!isApplyingRemote) {
      userEditedState = true;
      lastLocalEditAt = Date.now();
      sessionsUpdatedAt = lastLocalEditAt;
      saveSyncMeta();
    }
    ensureRosterCoversBoard();
    const activeSess = getActiveSession();
    activeSess.updatedAt = new Date().toISOString();
    const sessionsWithRoster = serializeSessionsWithMeta();
    const sessionsPayload = { activeSessionId, sessions: sessionsWithRoster };
    try {
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessionsPayload));
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
      localStorage.setItem(ROSTER_KEY, JSON.stringify(playerRoster));
      localStorage.setItem(ALIASES_KEY, JSON.stringify(nameAliases));
    } catch (e) {}
    idbSet(SESSIONS_KEY, sessionsPayload);
    idbSet(STATE_KEY, state);
    idbSet(ROSTER_KEY, playerRoster);
    idbSet(ALIASES_KEY, nameAliases);
    syncHashFallback();
    if (!skipCloud && !isApplyingRemote) scheduleCloudPush();
  }

  function saveHistory(skipCloud) {
    if (!isApplyingRemote) {
      userEditedHistory = true;
      lastLocalEditAt = Date.now();
    }
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(localHistory)); } catch (e) {}
    idbSet(HISTORY_KEY, localHistory);
    syncHashFallback();
    if (!skipCloud && !isApplyingRemote) scheduleCloudPush();
  }

  function updateCloudMenuLabel() {}

  function pushRoomNow() {
    if (supabaseTableMissing || !SB) return Promise.resolve(false);
    getActiveSession();
    if (!sessionsUpdatedAt) {
      sessionsUpdatedAt = Date.now();
      saveSyncMeta();
    }
    return SB.pushRoom(activeSessionId, serializeSessionsWithMeta(), sessionsUpdatedAt);
  }

  function applySupabaseRoom(row) {
    if (!row || typeof row !== 'object') return false;
    const remoteTs = Number(row.sessions_updated_at) || 0;
    const recentlyEdited = Date.now() - lastLocalEditAt < 1800;
    if (
      recentlyEdited ||
      remoteTs <= sessionsUpdatedAt ||
      !isValidSessionsPayload({ sessions: row.sessions, activeSessionId: row.active_session_id })
    ) {
      return false;
    }
    isApplyingRemote = true;
    try {
      applySessionsPayload({ sessions: row.sessions, activeSessionId: row.active_session_id });
      sessionsUpdatedAt = remoteTs;
      hasLocalBoard = true;
      saveSyncMeta();
      saveState(true);
      r = Math.min(r, state.rounds.length - 1);
      c = Math.min(c, state.names.length - 1);
    } finally {
      isApplyingRemote = false;
    }
    render();
    if (!$('historyModal').hidden) renderHistoryModal();
    if (!$('rosterModal').hidden) renderRosterModal();
    if (!$('sessionsModal').hidden) renderSessionsModal();
    return true;
  }

  function pullSupabaseSync(isInitial) {
    if (!SB) return Promise.resolve(false);
    return SB.fetchAll().then(res => {
      if (!res.ok) {
        if (res.missingTable) {
          supabaseTableMissing = true;
          cloudMode = 'local';
          updateCloudMenuLabel();
        }
        return false;
      }

      supabaseTableMissing = false;
      if (cloudMode !== 'supabase') {
        cloudMode = 'supabase';
        updateCloudMenuLabel();
      }

      if (res.room) {
        const roomSessions = Array.isArray(res.room.sessions) ? res.room.sessions : [];
        const clearHolder = roomSessions.find(item => Number(item?.clearTs) > 0);
        if (clearHolder) applyRemoteClearTs(clearHolder.clearTs);
        const applied = applySupabaseRoom(res.room);
        if (!applied && isInitial && (Number(res.room.sessions_updated_at) || 0) < sessionsUpdatedAt) {
          pushRoomNow();
        }
      } else if (isInitial && (hasAnyScore() || sessions.length > 1 || sessionsUpdatedAt > 0)) {
        pushRoomNow();
      }

      const deletedSet = new Set(deletedIds);
      const isVisibleMatch = m => !deletedSet.has(m.id) && new Date(m.date).getTime() > clearTs;
      const remoteMatches = sanitizeMatches(res.matches).filter(isVisibleMatch);
      const remoteIds = new Set(remoteMatches.map(m => m.id));

      const localMap = new Map(localHistory.filter(isVisibleMatch).map(m => [m.id, m]));
      const missingInRemote = [];
      for (const [id, lm] of localMap.entries()) {
        if (!remoteIds.has(id)) missingInRemote.push(lm);
      }
      let changed = false;
      for (const rm of remoteMatches) {
        if (!localMap.has(rm.id)) {
          localMap.set(rm.id, rm);
          changed = true;
        }
      }
      const nextHistory = Array.from(localMap.values()).sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
      );
      if (changed || nextHistory.length !== localHistory.length) {
        localHistory = nextHistory;
        hasLocalHistory = true;
        saveHistory(true);
        if (!$('historyModal').hidden) renderHistoryModal();
      }
      if (isInitial && missingInRemote.length > 0) {
        SB.upsertMatches(missingInRemote);
      }
      return true;
    });
  }

  function startSupabaseRealtime() {
    if (!SB) return;
    SB.subscribeRealtime({
      onRoom: row => applySupabaseRoom(row),
      onMatchDelete: delId => {
        localHistory = localHistory.filter(m => m.id !== delId);
        saveHistory(true);
        if (!$('historyModal').hidden) renderHistoryModal();
      },
      onMatchUpsert: mapped => {
        if (deletedIds.includes(mapped.id)) return;
        const idx = localHistory.findIndex(m => m.id === mapped.id);
        if (idx === -1) localHistory.unshift(mapped);
        else localHistory[idx] = mapped;
        localHistory.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        saveHistory(true);
        if (!$('historyModal').hidden) renderHistoryModal();
      }
    });
  }

  function scheduleCloudPush() {
    if (cloudMode !== 'supabase') return;
    clearTimeout(cloudPushTimer);
    cloudPushTimer = setTimeout(() => {
      pushRoomNow();
    }, 300);
  }

  function initCloudSync() {
    pullSupabaseSync(true).then(sbOk => {
      if (!sbOk) return;
      startSupabaseRealtime();
      clearInterval(cloudPollTimer);
      cloudPollTimer = setInterval(() => {
        if (document.visibilityState === 'visible') pullSupabaseSync(false);
      }, 5000);
    });
  }

  function getAllMatches() {
    return [...localHistory].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }

  function initStorageAndSync() {
    Promise.all([
      idbGet(ROSTER_KEY),
      idbGet(ALIASES_KEY),
      idbGet(SESSIONS_KEY),
      idbGet(STATE_KEY),
      idbGet(HISTORY_KEY),
      idbGet(DELETED_KEY),
      idbGet(SYNC_META_KEY)
    ]).then(([idbRoster, idbAliases, idbSessions, idbState, idbHistory, idbDeleted, idbMeta]) => {
      let changed = false;
      if (!hasLocalAliases && !userEditedState && idbAliases && typeof idbAliases === 'object') {
        nameAliases = sanitizeAliases(idbAliases);
        hasLocalAliases = true;
        changed = true;
      }
      if (!hasLocalRoster && !userEditedState && Array.isArray(idbRoster)) {
        const rr = sanitizeRoster(idbRoster);
        if (rr.length) {
          playerRoster = rr;
          hasLocalRoster = true;
          changed = true;
        }
      }
      if (idbMeta && !sessionsUpdatedAt) {
        sessionsUpdatedAt = Number(idbMeta.sessionsUpdatedAt) || 0;
        clearTs = Math.max(clearTs, Number(idbMeta.clearTs) || 0);
      }
      if (!deletedIds.length && Array.isArray(idbDeleted)) {
        deletedIds = idbDeleted.map(String);
      }
      if (!hasLocalBoard && !userEditedState) {
        if (isValidSessionsPayload(idbSessions)) {
          applySessionsPayload(idbSessions);
          hasLocalBoard = true;
          changed = true;
        } else if (isValidState(idbState)) {
          sessions[0].state = idbState;
          state = idbState;
          hasLocalBoard = true;
          changed = true;
        }
      }
      if (!hasLocalHistory && !userEditedHistory && Array.isArray(idbHistory)) {
        localHistory = sanitizeMatches(idbHistory);
        hasLocalHistory = true;
        changed = true;
      }
      if (changed) {
        render();
        if (!$('historyModal').hidden) renderHistoryModal();
        if (!$('sessionsModal').hidden) renderSessionsModal();
      }
      initCloudSync();
    });
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }

  function updateAutoSoundLabel() {
    $('autoSoundMenu').innerHTML = autoSound
      ? '<i class="fa-solid fa-volume-high"></i> Auto Sound: ON'
      : '<i class="fa-solid fa-volume-xmark"></i> Auto Sound: OFF';
  }

  function setMicListening(stateInfo) {
    const btn = $('micButton');
    if (!btn) return;
    const isBool = typeof stateInfo === 'boolean';
    const isArmed = isBool ? stateInfo : Boolean(stateInfo && stateInfo.armed);
    const isStandby = isBool ? false : Boolean(stateInfo && stateInfo.standby && stateInfo.listening && !stateInfo.armed);
    btn.classList.toggle('listening', isArmed);
    btn.classList.toggle('standby', isStandby);
    btn.innerHTML = isArmed
      ? '<i class="fa-solid fa-microphone"></i><span>Aktif...</span>'
      : '<i class="fa-solid fa-microphone"></i><span>Oke Min</span>';
  }

  function getVoiceConfig() {
    return {
      isActiveCell: () => active,
      getActiveColName: () => state.names[c] || '',
      onResult: applyVoiceResult,
      onToast: showToast,
      onStateChange: setMicListening
    };
  }

  function startVoiceStandby(silent) {
    if (!voiceEnabled || !Voice || !Voice.startStandby) return false;
    return Voice.startStandby(getVoiceConfig(), { silent: Boolean(silent) });
  }

  function updateVoiceUi() {
    $('voiceMenu').innerHTML = voiceEnabled
      ? '<i class="fa-solid fa-microphone"></i> Input Suara: ON'
      : '<i class="fa-solid fa-microphone-slash"></i> Input Suara: OFF';
    $('micButton').hidden = !voiceEnabled;
    if (!voiceEnabled && Voice) {
      Voice.stopListening(setMicListening);
    } else if (voiceEnabled && Voice) {
      startVoiceStandby(true);
    }
  }

  function applyVoiceResult(transcriptList) {
    if (!Voice) return;
    let bestParsed = null;
    let bestTranscript = transcriptList[0] || '';

    for (const text of transcriptList) {
      const parsed = Voice.parseVoiceScoreCommand(text, state.names);
      if (parsed.pairs.length > 0) {
        if (!bestParsed || parsed.pairs.length > bestParsed.pairs.length) {
          bestParsed = parsed;
          bestTranscript = text;
        }
      } else if (!bestParsed && parsed.singleNumber !== null) {
        bestParsed = parsed;
        bestTranscript = text;
      }
    }

    if (bestParsed && bestParsed.pairs.length > 0) {
      let targetRow = 0;
      if (active) {
        targetRow = r;
      } else {
        let lastStarted = -1;
        for (let idx = state.rounds.length - 1; idx >= 0; idx--) {
          if (state.rounds[idx].some(v => v !== 0)) {
            lastStarted = idx;
            break;
          }
        }
        if (lastStarted === -1) {
          targetRow = 0;
        } else {
          const alreadyFilled = bestParsed.pairs.some(p => state.rounds[lastStarted][p.col] !== 0);
          targetRow = alreadyFilled ? lastStarted + 1 : lastStarted;
        }
      }

      remember();
      while (targetRow >= state.rounds.length) {
        state.rounds.push(state.names.map(() => 0));
      }
      bestParsed.pairs.forEach(p => {
        state.rounds[targetRow][p.col] = p.val;
      });
      r = targetRow;
      c = bestParsed.pairs[bestParsed.pairs.length - 1].col;
      active = true;
      fresh = true;
      saveState();
      render();
      highlight();

      const summary = bestParsed.pairs
        .map(p => `${state.names[p.col]}: ${p.val}`)
        .join(', ');
      showToast(`${summary} (Ronde ${targetRow + 1})`);
      return true;
    }

    if (bestParsed && bestParsed.singleNumber !== null && active) {
      const v = bestParsed.singleNumber;
      if (Number.isSafeInteger(v) && Math.abs(v) <= 999999999) {
        set(v);
        fresh = true;
        highlight();
        showToast(`${state.names[c]}: ${v} (Ronde ${r + 1})`);
        return true;
      }
    }

    showToast(`Tidak terbaca: "${bestTranscript}" (contoh: "lorens 23")`);
    return false;
  }

  function remember() {
    undoStack.push({ state: JSON.stringify(state), r, c });
    if (undoStack.length > 100) undoStack.shift();
  }

  function getTotals() {
    return state.names.map((_, j) => state.rounds.reduce((a, row) => a + row[j], 0));
  }

  function hasAnyScore() {
    return state.rounds.some(row => row.some(v => v !== 0));
  }

  function recordCurrentGame() {
    if (!hasAnyScore()) return false;
    const totals = getTotals();
    const hi = Math.max(...totals);
    const lo = Math.min(...totals);
    const players = state.names.map((name, j) => ({
      name: name.trim() || ('Player ' + (j + 1)),
      total: totals[j],
      lost: hi !== lo && totals[j] === hi,
      won: hi !== lo && totals[j] === lo
    }));
    const newMatch = {
      id: 'm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      date: new Date().toISOString(),
      roundsCount: state.rounds.length,
      players
    };
    localHistory.unshift(newMatch);
    saveHistory(cloudMode === 'supabase');
    if (cloudMode === 'supabase' && SB) SB.upsertMatches([newMatch]);
    return true;
  }

  function formatDate(iso) {
    try {
      return new Intl.DateTimeFormat('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }).format(new Date(iso));
    } catch (e) {
      return iso;
    }
  }

  function computeLeaderboard(matches) {
    const map = new Map();
    for (const match of matches) {
      for (const p of match.players) {
        const cleanName = resolveCanonicalName(p.name);
        const key = cleanName.toLowerCase();
        if (!map.has(key)) {
          map.set(key, { name: cleanName, losses: 0, games: 0, totalScore: 0 });
        }
        const entry = map.get(key);
        entry.name = cleanName;
        entry.games += 1;
        entry.totalScore += Number(p.total) || 0;
        if (p.lost) entry.losses += 1;
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      b.losses - a.losses ||
      b.totalScore - a.totalScore ||
      b.games - a.games ||
      a.name.localeCompare(b.name, 'id')
    );
  }

  function renderSessionsModal() {
    const body = $('sessionsBody');
    if (!body) return;
    body.replaceChildren();

    const liveCard = document.createElement('div');
    liveCard.className = 'live-card';

    const liveHead = document.createElement('div');
    liveHead.className = 'live-head';

    const liveTitle = document.createElement('div');
    liveTitle.className = 'live-title';
    liveTitle.innerHTML = `<i class="fa-solid fa-gamepad"></i> Permainan Berjalan (${sessions.length})`;

    const liveBtns = document.createElement('div');
    liveBtns.className = 'session-actions';

    const addSlotBtn = document.createElement('button');
    addSlotBtn.className = 'session-btn on';
    addSlotBtn.innerHTML = '<i class="fa-solid fa-plus"></i> Game Baru';
    addSlotBtn.onclick = () => {
      const created = createNewSession();
      closeSessionsModal();
      showToast(`${created.title} dibuka (game sebelumnya tetap aman)`);
    };

    liveBtns.append(addSlotBtn);
    liveHead.append(liveTitle, liveBtns);

    const sessionList = document.createElement('div');
    sessionList.className = 'session-list';
    sessions.forEach(sess => {
      const isCurrent = sess.id === activeSessionId;
      const itemEl = document.createElement('div');
      itemEl.className = 'session-item' + (isCurrent ? ' active' : '');

      const sTop = document.createElement('div');
      sTop.className = 'session-top';

      const sLabel = document.createElement('span');
      sLabel.textContent = `${sess.title} • ${sess.state.names.length} pemain • ${sess.state.rounds.length} ronde`;

      const sActs = document.createElement('div');
      sActs.className = 'session-actions';

      if (isCurrent) {
        const curBadge = document.createElement('span');
        curBadge.className = 'session-btn on';
        curBadge.textContent = 'Aktif';
        sActs.append(curBadge);
      } else {
        const openBtn = document.createElement('button');
        openBtn.className = 'session-btn';
        openBtn.textContent = 'Buka';
        openBtn.onclick = () => {
          switchSession(sess.id);
          closeSessionsModal();
          showToast(`Beralih ke ${sess.title}`);
        };
        sActs.append(openBtn);
      }

      if (sessions.length > 1) {
        const delSessBtn = document.createElement('button');
        delSessBtn.className = 'session-btn del';
        delSessBtn.innerHTML = '<i class="fa-solid fa-xmark"></i>';
        delSessBtn.setAttribute('aria-label', 'Hapus ' + sess.title);
        delSessBtn.onclick = () => {
          sessions = sessions.filter(s => s.id !== sess.id);
          if (activeSessionId === sess.id) {
            activeSessionId = sessions[0].id;
            state = sessions[0].state;
            undoStack = [];
            r = 0; c = 0; active = false; fresh = true;
          }
          saveState();
          render();
          renderSessionsModal();
          showToast(`${sess.title} dihapus`);
        };
        sActs.append(delSessBtn);
      }

      sTop.append(sLabel, sActs);

      const sTotals = sess.state.names.map((_, j) => sess.state.rounds.reduce((a, row) => a + row[j], 0));
      const sHi = Math.max(...sTotals);
      const sLo = Math.min(...sTotals);
      const sScores = document.createElement('div');
      sScores.className = 'match-scores';
      sess.state.names
        .map((n, j) => ({ name: n.trim() || ('Player ' + (j + 1)), total: sTotals[j] }))
        .sort((a, b) => b.total - a.total)
        .forEach(p => {
          const chip = document.createElement('span');
          const isLost = sHi !== sLo && p.total === sHi;
          const isWon = sHi !== sLo && p.total === sLo;
          chip.className = 'score-chip' + (isLost ? ' lost' : isWon ? ' won' : '');
          chip.textContent = `${p.name}: ${p.total}`;
          sScores.append(chip);
        });

      itemEl.append(sTop, sScores);
      sessionList.append(itemEl);
    });

    liveCard.append(liveHead, sessionList);
    body.append(liveCard);
  }

  function openSessionsModal() {
    renderSessionsModal();
    $('sessionsModal').hidden = false;
  }

  function closeSessionsModal() {
    $('sessionsModal').hidden = true;
  }

  function filterMatchesByPeriod(matches, period) {
    if (period === 'all') return matches;
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let startDate = startOfToday;
    if (period === 'week') {
      const dayFromMonday = (now.getDay() + 6) % 7;
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayFromMonday);
    } else if (period === 'month') {
      startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    }
    const minMs = startDate.getTime();
    return matches.filter(m => new Date(m.date).getTime() >= minMs);
  }

  function renderHistoryModal() {
    const body = $('modalBody');
    body.replaceChildren();
    confirmClear = false;
    const matches = getAllMatches();
    $('clearHistoryBtn').textContent = 'Hapus Riwayat';
    $('clearHistoryBtn').disabled = matches.length === 0;
    $('saveCurrentBtn').disabled = !hasAnyScore();

    const rankTitle = document.createElement('h3');
    rankTitle.className = 'section-title';
    rankTitle.textContent = 'Riwayat Kalah Terbanyak sampai Terdikit';
    body.append(rankTitle);

    const periodDefs = [
      { id: 'all', label: 'Semua' },
      { id: 'today', label: 'Hari Ini' },
      { id: 'week', label: 'Minggu Ini' },
      { id: 'month', label: 'Bulan Ini' }
    ];
    const filterTabs = document.createElement('div');
    filterTabs.className = 'filter-tabs';
    periodDefs.forEach(f => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter-tab' + (historyPeriod === f.id ? ' active' : '');
      btn.textContent = f.label;
      btn.onclick = () => {
        if (historyPeriod === f.id) return;
        historyPeriod = f.id;
        renderHistoryModal();
      };
      filterTabs.append(btn);
    });
    body.append(filterTabs);

    const filteredMatches = filterMatchesByPeriod(matches, historyPeriod);
    const leaderboard = computeLeaderboard(filteredMatches);
    if (!leaderboard.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      if (!matches.length) {
        empty.textContent = 'Belum ada riwayat tersimpan. Klik "Simpan Game Saat Ini" atau "Save & Reset Game Ini" setelah bermain.';
      } else {
        const activeLabel = (periodDefs.find(f => f.id === historyPeriod) || {}).label || '';
        empty.textContent = `Belum ada riwayat kalah untuk periode "${activeLabel}".`;
      }
      body.append(empty);
      return;
    }

    const rankList = document.createElement('div');
    rankList.className = 'rank-list';
    const topLosses = Math.max(...leaderboard.map(x => x.losses));
    const minLosses = Math.min(...leaderboard.map(x => x.losses));

    leaderboard.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'rank-item';

      const left = document.createElement('div');
      left.className = 'rank-left';

      const pos = document.createElement('div');
      pos.className = 'rank-pos' + (item.losses > 0 && item.losses === topLosses ? ' top' : '');
      pos.textContent = '#' + (idx + 1);

      const info = document.createElement('div');
      info.style.minWidth = '0';

      const nameEl = document.createElement('div');
      nameEl.className = 'rank-name';
      nameEl.textContent = item.name;

      const avg = item.games ? Math.round((item.totalScore / item.games) * 10) / 10 : 0;
      const meta = document.createElement('div');
      meta.className = 'rank-meta';
      meta.textContent = `${item.games} game • Rata-rata ${avg} poin`;

      info.append(nameEl, meta);
      left.append(pos, info);

      const badges = document.createElement('div');
      badges.className = 'rank-badges';

      const lossBadge = document.createElement('div');
      const lossClass = item.losses === 0
        ? 'zero'
        : item.losses === topLosses
          ? 'top'
          : (leaderboard.length > 1 && item.losses === minLosses && minLosses < topLosses ? 'low' : '');
      lossBadge.className = 'loss-badge' + (lossClass ? ' ' + lossClass : '');
      lossBadge.textContent = `${item.losses}x Kalah`;

      badges.append(lossBadge);
      row.append(left, badges);
      rankList.append(row);
    });
    body.append(rankList);
  }

  function openHistoryModal() {
    renderHistoryModal();
    $('historyModal').hidden = false;
  }

  function closeHistoryModal() {
    $('historyModal').hidden = true;
    confirmClear = false;
  }

  function isPlayerUsedInAnySession(name) {
    const target = name.toLowerCase();
    return sessions.some(s => s.state.names.some(n => n.trim().toLowerCase() === target));
  }

  function renamePlayer(oldName, newNameRaw) {
    const oldClean = String(oldName || '').trim();
    const newClean = String(newNameRaw || '').trim().slice(0, 30);
    if (!newClean) {
      showToast('Nama pemain tidak boleh kosong');
      return false;
    }
    const oldLower = oldClean.toLowerCase();
    const newLower = newClean.toLowerCase();
    if (oldClean === newClean) {
      editingRosterKey = null;
      renderRosterModal();
      return true;
    }

    const conflict = playerRoster.some(p => p.toLowerCase() === newLower && p.toLowerCase() !== oldLower);
    if (conflict) {
      showToast(`Nama "${newClean}" sudah ada di daftar!`);
      return false;
    }

    playerRoster = playerRoster.map(p => (p.toLowerCase() === oldLower ? newClean : p));
    sessions.forEach(s => {
      s.state.names = s.state.names.map(n => (n.trim().toLowerCase() === oldLower ? newClean : n));
    });

    for (const k of Object.keys(nameAliases)) {
      if (String(nameAliases[k]).toLowerCase() === oldLower) {
        if (k === newLower) delete nameAliases[k];
        else nameAliases[k] = newClean;
      }
    }
    if (oldLower !== newLower) {
      nameAliases[oldLower] = newClean;
    }
    delete nameAliases[newLower];

    editingRosterKey = null;
    saveState();
    render();
    renderRosterModal();
    if (!$('historyModal').hidden) renderHistoryModal();
    showToast(`Nama "${oldClean}" diubah jadi "${newClean}"`);
    return true;
  }

  function renderRosterModal() {
    const list = $('rosterList');
    list.replaceChildren();
    playerRoster.forEach(name => {
      const lower = name.toLowerCase();
      const item = document.createElement('div');
      item.className = 'roster-item';

      if (editingRosterKey === lower) {
        const editInput = document.createElement('input');
        editInput.className = 'roster-edit-input';
        editInput.type = 'text';
        editInput.maxLength = 30;
        editInput.value = name;
        editInput.setAttribute('aria-label', 'Edit nama ' + name);

        const acts = document.createElement('div');
        acts.className = 'roster-actions';

        const saveBtn = document.createElement('button');
        saveBtn.className = 'session-btn on';
        saveBtn.textContent = 'Simpan';
        saveBtn.onclick = () => renamePlayer(name, editInput.value);

        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'match-del';
        cancelBtn.textContent = 'Batal';
        cancelBtn.onclick = () => {
          editingRosterKey = null;
          renderRosterModal();
        };

        editInput.addEventListener('keydown', e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            renamePlayer(name, editInput.value);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            editingRosterKey = null;
            renderRosterModal();
          }
        });

        acts.append(saveBtn, cancelBtn);
        item.append(editInput, acts);
        list.append(item);
        setTimeout(() => editInput.focus(), 0);
        return;
      }

      const left = document.createElement('div');
      left.className = 'roster-left';

      const nameEl = document.createElement('span');
      nameEl.className = 'roster-name';
      nameEl.textContent = name;
      left.append(nameEl);

      if (isPlayerUsedInAnySession(name)) {
        const tag = document.createElement('span');
        tag.className = 'roster-tag';
        tag.textContent = 'Dipakai';
        left.append(tag);
      }

      const acts = document.createElement('div');
      acts.className = 'roster-actions';

      const editBtn = document.createElement('button');
      editBtn.className = 'session-btn';
      editBtn.textContent = 'Edit';
      editBtn.onclick = () => {
        editingRosterKey = lower;
        renderRosterModal();
      };
      acts.append(editBtn);

      if (!isPlayerUsedInAnySession(name) && playerRoster.length > 1) {
        const delBtn = document.createElement('button');
        delBtn.className = 'match-del';
        delBtn.textContent = 'Hapus';
        delBtn.onclick = () => {
          playerRoster = playerRoster.filter(p => p.toLowerCase() !== lower);
          saveState();
          render();
          renderRosterModal();
          showToast(`"${name}" dihapus dari daftar`);
        };
        acts.append(delBtn);
      }

      item.append(left, acts);
      list.append(item);
    });
  }

  function openRosterModal() {
    editingRosterKey = null;
    renderRosterModal();
    $('rosterModal').hidden = false;
  }

  function closeRosterModal() {
    editingRosterKey = null;
    $('rosterModal').hidden = true;
  }

  function addNextRosterPlayer() {
    const used = new Set(state.names.map(n => n.trim().toLowerCase()));
    const nextName = playerRoster.find(n => !used.has(n.toLowerCase()));
    if (!nextName) {
      showToast('Semua pemain di daftar sudah masuk — tambah dulu di Daftar Pemain');
      openRosterModal();
      return false;
    }
    remember();
    state.names.push(nextName);
    state.rounds.forEach(row => row.push(0));
    c = state.names.length - 1;
    fresh = true;
    saveState();
    render();
    highlight();
    return true;
  }

  function closePlayerPicker() {
    openPickerCol = null;
    const picker = $('playerPicker');
    if (picker) picker.hidden = true;
    document.querySelectorAll('.name').forEach(btn => {
      btn.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    });
  }

  function openPlayerPicker(colIdx, triggerEl) {
    const picker = $('playerPicker');
    if (!picker || !triggerEl) return;

    toggleMenu(false);
    openPickerCol = colIdx;
    picker.replaceChildren();

    const head = document.createElement('div');
    head.className = 'player-picker-head';
    head.textContent = 'Pilih Pemain';
    picker.append(head);

    const usedByOthers = new Set(
      state.names
        .filter((_, idx) => idx !== colIdx)
        .map(nm => nm.trim().toLowerCase())
    );
    const currentName = (state.names[colIdx] || '').trim().toLowerCase();

    playerRoster.forEach(rName => {
      const lower = rName.toLowerCase();
      const isCurrent = lower === currentName;
      const isTaken = !isCurrent && usedByOthers.has(lower);

      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'player-pick-opt' + (isCurrent ? ' current' : '');
      opt.setAttribute('role', 'option');
      opt.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
      opt.disabled = isTaken;

      const label = document.createElement('span');
      label.className = 'pick-name';
      label.textContent = rName;
      opt.append(label);

      if (isCurrent) {
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-check';
        opt.append(icon);
      } else if (isTaken) {
        const tag = document.createElement('span');
        tag.className = 'pick-tag';
        tag.textContent = 'Dipakai';
        opt.append(tag);
      }

      opt.onclick = () => {
        if (isTaken) return;
        if (!isCurrent) {
          remember();
          state.names[colIdx] = rName;
          saveState();
        }
        closePlayerPicker();
        render();
      };
      picker.append(opt);
    });

    const rect = triggerEl.getBoundingClientRect
      ? triggerEl.getBoundingClientRect()
      : { left: 16, right: 160, bottom: 100, width: 140 };
    const vw = window.innerWidth || 380;
    const vh = window.innerHeight || 700;
    const width = Math.min(vw - 16, Math.max(165, Math.min(220, (rect.width || 120) + 48)));
    const left = Math.max(8, Math.min(vw - width - 8, rect.left + (rect.width - width) / 2));
    const top = Math.min(vh - 160, Math.max(8, (rect.bottom || 90) + 6));
    const maxH = Math.max(140, Math.min(320, vh - top - 16));

    picker.style.width = width + 'px';
    picker.style.left = left + 'px';
    picker.style.top = top + 'px';
    picker.style.maxHeight = maxH + 'px';
    picker.hidden = false;

    document.querySelectorAll('.name').forEach((btn, idx) => {
      const isOpen = idx === colIdx;
      btn.classList.toggle('open', isOpen);
      btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
  }

  function render() {
    closePlayerPicker();
    const b = $('board');
    b.replaceChildren();
    b.style.gridTemplateColumns = state.names.length <= 5
      ? `repeat(${state.names.length},minmax(0,1fr))`
      : `repeat(${state.names.length},minmax(58px,1fr))`;

    ensureRosterCoversBoard();

    state.names.forEach((n, i) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'name';
      el.setAttribute('aria-label', 'Pilih pemain kolom ' + (i + 1) + ': ' + n);
      el.setAttribute('aria-haspopup', 'listbox');
      el.setAttribute('aria-expanded', 'false');

      const txt = document.createElement('span');
      txt.className = 'name-text';
      txt.textContent = n;

      const caret = document.createElement('i');
      caret.className = 'fa-solid fa-chevron-down name-caret';

      el.append(txt, caret);
      el.addEventListener('click', e => {
        e.stopPropagation();
        const picker = $('playerPicker');
        if (openPickerCol === i && picker && !picker.hidden) {
          closePlayerPicker();
        } else {
          openPlayerPicker(i, el);
        }
      });
      b.append(el);
    });

    state.rounds.forEach((row, i) => row.forEach((v, j) => {
      const el = document.createElement('button');
      el.className = 'cell' + (active && r === i && c === j ? ' selected' : '');
      el.textContent = v;
      el.dataset.row = i;
      el.dataset.col = j;
      el.setAttribute('aria-label', `${state.names[j]}, ronde ${i + 1}, skor ${v}`);
      el.addEventListener('click', () => {
        r = i; c = j; active = true; fresh = true;
        highlight();
      });
      b.append(el);
    }));

    state.names.forEach((n, j) => {
      const el = document.createElement('div');
      el.className = 'total';
      el.dataset.total = j;
      el.textContent = state.rounds.reduce((a, row) => a + row[j], 0);
      el.setAttribute('aria-label', 'Total ' + n);
      b.append(el);
    });

    updateTotals();
    $('playerCount').textContent = state.names.length + ' Players';
    $('minusPlayer').disabled = state.names.length <= 1;
    $('roundCount').textContent = state.rounds.length + ' Rounds';
    $('minusRound').disabled = state.rounds.length <= 1;
  }

  function updateTotals() {
    const totals = getTotals();
    const hi = Math.max(...totals), lo = Math.min(...totals);
    document.querySelectorAll('.total').forEach((el, j) => {
      el.textContent = totals[j];
      el.classList.toggle('high', hi !== lo && totals[j] === hi);
      el.classList.toggle('low', hi !== lo && totals[j] === lo);
    });
  }

  function highlight() {
    document.querySelectorAll('.cell').forEach(el =>
      el.classList.toggle('selected', active && +el.dataset.row === r && +el.dataset.col === c)
    );
    document.querySelector('.cell.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    $('status').textContent = `${state.names[c]}, ronde ${r + 1}`;
  }

  function set(v) {
    if (!Number.isSafeInteger(v) || Math.abs(v) > 999999999) return;
    remember();
    state.rounds[r][c] = v;
    const el = document.querySelector('.cell.selected');
    el.textContent = v;
    el.setAttribute('aria-label', `${state.names[c]}, ronde ${r + 1}, skor ${v}`);
    updateTotals();
    saveState();
  }

  function move(dir) {
    if (dir === 'right') {
      c++;
      if (c >= state.names.length) { c = 0; r++; }
    } else if (dir === 'down') {
      r++;
    } else if (dir === 'left') {
      c--;
      if (c < 0) { c = state.names.length - 1; r = Math.max(0, r - 1); }
    } else if (dir === 'up') {
      r = Math.max(0, r - 1);
    }
    if (r >= state.rounds.length) {
      remember();
      state.rounds.push(state.names.map(() => 0));
      saveState();
      render();
    }
    fresh = true;
    highlight();
  }

  function act(k) {
    if (!active && k !== 'undo') return;
    const v = state.rounds[r][c];
    if (/^-?\d+$/.test(k) && k.length > 1) {
      set(Number(k));
      fresh = true;
    } else if (/^\d$/.test(k)) {
      set(fresh ? Number(k) : Number(String(v) + k));
      fresh = false;
    } else if (k === 'back') {
      set(Math.trunc(v / 10));
      fresh = false;
    } else if (k === 'sign') {
      set(-v);
      fresh = false;
    } else if (k === 'clear') {
      set(0);
      fresh = true;
    } else if (k === 'undo') {
      const h = undoStack.pop();
      if (h) {
        state = JSON.parse(h.state);
        getActiveSession().state = state;
        r = Math.min(h.r, state.rounds.length - 1);
        c = Math.min(h.c, state.names.length - 1);
        fresh = true;
        saveState();
        render();
      }
    } else {
      move(k);
    }
  }

  const buttons = [
    ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5'],
    ['⌫', 'back', 'Delete digit'], ['↶', 'undo', 'Undo'], ['→', 'right', 'Next player'],
    ['6', '6'], ['7', '7'], ['8', '8'], ['9', '9'], ['0', '0'],
    ['±', 'sign', 'Toggle positive/negative'], ['−', 'clear', 'Clear score'], ['↓', 'down', 'Next round'],
    ['-5', '-5', 'Set score -5', 'quick'],
    ['-10', '-10', 'Set score -10', 'quick'],
    ['-35', '-35', 'Set score -35', 'quick'],
    ['35', '35', 'Set score 35', 'quick']
  ];
  buttons.forEach(([label, k, a, cls]) => {
    const el = document.createElement('button');
    el.textContent = label;
    if (cls) el.className = cls;
    el.setAttribute('aria-label', a || label);
    el.onclick = () => act(k);
    $('keys').append(el);
  });

  $('plusPlayer').onclick = () => {
    addNextRosterPlayer();
  };

  $('minusPlayer').onclick = () => {
    if (state.names.length <= 1) return;
    remember();
    state.names.pop();
    state.rounds.forEach(row => row.pop());
    c = Math.min(c, state.names.length - 1);
    fresh = true;
    saveState();
    render();
    highlight();
  };

  $('plusRound').onclick = () => {
    remember();
    state.rounds.push(state.names.map(() => 0));
    r = state.rounds.length - 1;
    fresh = true;
    saveState();
    render();
    highlight();
  };

  $('minusRound').onclick = () => {
    if (state.rounds.length <= 1) return;
    remember();
    state.rounds.pop();
    r = Math.min(r, state.rounds.length - 1);
    fresh = true;
    saveState();
    render();
    highlight();
  };

  function toggleMenu(open) {
    if (open) closePlayerPicker();
    $('menu').hidden = !open;
    $('menuButton').setAttribute('aria-expanded', open);
  }

  function triggerSound(manual) {
    if (!Voice) return;
    Voice.announceHighestScorer({
      names: state.names,
      totals: getTotals(),
      hasAnyScore: hasAnyScore(),
      manualTrigger: manual,
      onToast: showToast
    });
  }

  $('menuButton').onclick = () => toggleMenu($('menu').hidden);
  $('soundButton').onclick = () => {
    toggleMenu(false);
    triggerSound(true);
  };
  $('micButton').onclick = () => {
    toggleMenu(false);
    if (!voiceEnabled || !Voice) return;
    Voice.toggleListening(getVoiceConfig());
  };

  $('menu').onclick = e => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const a = btn.dataset.action;
    toggleMenu(false);

    if (a === 'roster') {
      openRosterModal();
    } else if (a === 'player') {
      addNextRosterPlayer();
    } else if (a === 'leaderboard') {
      openHistoryModal();
    } else if (a === 'newslot') {
      openSessionsModal();
    } else if (a === 'voice') {
      voiceEnabled = !voiceEnabled;
      try { localStorage.setItem(VOICE_KEY, voiceEnabled ? '1' : '0'); } catch (e) {}
      idbSet(VOICE_KEY, voiceEnabled ? '1' : '0');
      updateVoiceUi();
      showToast(voiceEnabled ? 'Input suara aktif (bilang "Oke Min")' : 'Input suara dimatikan');
    } else if (a === 'sound') {
      autoSound = !autoSound;
      try { localStorage.setItem(SOUND_KEY, autoSound ? '1' : '0'); } catch (e) {}
      updateAutoSoundLabel();
      showToast(autoSound ? 'Auto Sound diaktifkan' : 'Auto Sound dimatikan');
    } else if (a === 'new') {
      if (autoSound) triggerSound(false);
      const saved = recordCurrentGame();
      remember();
      state.rounds = state.rounds.map(row => row.map(() => 0));
      r = 0; c = 0;
      fresh = true;
      saveState();
      render();
      highlight();
      if (!autoSound || !saved) {
        showToast(saved ? 'Hasil game disimpan ke Supabase & papan direset' : 'Papan game baru siap');
      }
    }
  };

  $('closeModal').onclick = closeHistoryModal;
  $('historyModal').onclick = e => {
    if (e.target === $('historyModal')) closeHistoryModal();
  };

  $('closeRosterModal').onclick = closeRosterModal;
  $('rosterModal').onclick = e => {
    if (e.target === $('rosterModal')) closeRosterModal();
  };

  $('closeSessionsModal').onclick = closeSessionsModal;
  $('sessionsModal').onclick = e => {
    if (e.target === $('sessionsModal')) closeSessionsModal();
  };

  $('rosterForm').onsubmit = e => {
    e.preventDefault();
    const input = $('newRosterName');
    const clean = input.value.trim();
    if (!clean) {
      showToast('Ketik nama pemain dulu');
      return;
    }
    if (playerRoster.some(p => p.toLowerCase() === clean.toLowerCase())) {
      showToast(`Nama "${clean}" sudah ada di daftar!`);
      return;
    }
    playerRoster.push(clean);
    input.value = '';
    saveState();
    render();
    renderRosterModal();
    showToast(`Pemain "${clean}" ditambahkan`);
  };

  $('saveCurrentBtn').onclick = () => {
    if (autoSound) triggerSound(false);
    if (recordCurrentGame()) {
      renderHistoryModal();
      showToast('Skor game saat ini disimpan ke Supabase');
    }
  };

  $('clearHistoryBtn').onclick = () => {
    const all = getAllMatches();
    if (!all.length) return;
    if (!confirmClear) {
      confirmClear = true;
      $('clearHistoryBtn').textContent = 'Klik lagi untuk konfirmasi';
      return;
    }
    localHistory = [];
    clearTs = Date.now();
    sessionsUpdatedAt = Math.max(sessionsUpdatedAt + 1, clearTs);
    saveSyncMeta();
    saveHistory(true);
    if (cloudMode === 'supabase' && SB) {
      SB.clearAllMatches();
      pushRoomNow();
    }
    renderHistoryModal();
    showToast('Semua riwayat berhasil dihapus');
  };

  $('scroll').addEventListener('scroll', closePlayerPicker, { passive: true });
  window.addEventListener('resize', closePlayerPicker);

  document.addEventListener('click', e => {
    if (!e.target.closest('header')) toggleMenu(false);
    if (!e.target.closest('#playerPicker,.name')) closePlayerPicker();
    if (!e.target.closest('.cell,#keys,#micButton') && $('historyModal').hidden && $('rosterModal').hidden && $('sessionsModal').hidden && $('playerPicker').hidden) {
      active = false;
      fresh = true;
      highlight();
      if (document.activeElement?.classList.contains('cell')) document.activeElement.blur();
    }
  });

  document.addEventListener('keydown', e => {
    if (!$('playerPicker').hidden) {
      if (e.key === 'Escape') closePlayerPicker();
      return;
    }
    if (!$('rosterModal').hidden) {
      if (e.key === 'Escape') closeRosterModal();
      return;
    }
    if (!$('sessionsModal').hidden) {
      if (e.key === 'Escape') closeSessionsModal();
      return;
    }
    if (!$('historyModal').hidden) {
      if (e.key === 'Escape') closeHistoryModal();
      return;
    }
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey) return;
    const map = {
      Backspace: 'back',
      Delete: 'clear',
      '-': 'sign',
      ArrowRight: 'right',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowUp: 'up',
      Enter: 'right'
    };
    if (/^\d$/.test(e.key) || map[e.key]) {
      e.preventDefault();
      act(map[e.key] || e.key);
    } else if (e.key === 'Escape') {
      toggleMenu(false);
      active = false;
      fresh = true;
      highlight();
    }
  });

  function unlockVoiceOnFirstInteraction(e) {
    if (!voiceEnabled || !Voice || Voice.isListening()) return;
    if (e && e.target && e.target.closest && e.target.closest('#micButton')) return;
    startVoiceStandby(true);
  }
  document.addEventListener('pointerdown', unlockVoiceOnFirstInteraction, { passive: true });
  document.addEventListener('keydown', unlockVoiceOnFirstInteraction, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      pullSupabaseSync(false);
      if (voiceEnabled && Voice && !Voice.isListening()) startVoiceStandby(true);
    }
  });
  window.addEventListener('focus', () => {
    pullSupabaseSync(false);
  });

  updateAutoSoundLabel();
  updateVoiceUi();
  updateCloudMenuLabel();
  render();
  initStorageAndSync();
})();

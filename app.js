(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const SB = window.SKSupabase;
  const Voice = window.SKVoice;

  const STATE_KEY = 'offline-scorekeeper-v1';
  const SESSIONS_KEY = 'c211-scorekeeper-sessions-v1';
  const ACTIVE_SESSION_KEY = 'c211-scorekeeper-active-session-v1';
  const ROSTER_KEY = 'c211-scorekeeper-roster-v1';
  const ALIASES_KEY = 'c211-scorekeeper-aliases-v1';
  const HISTORY_KEY = 'c211-scorekeeper-history-v1';
  const DELETED_KEY = 'c211-scorekeeper-deleted-v1';
  const DELETED_PLAYERS_KEY = 'c211-scorekeeper-deleted-players-v1';
  const DELETED_SESSIONS_KEY = 'c211-scorekeeper-deleted-sessions-v1';
  const SYNC_META_KEY = 'c211-scorekeeper-syncmeta-v1';
  const SOUND_KEY = 'c211-scorekeeper-sound-v1';
  const VOICE_KEY = 'c211-scorekeeper-voice-v1';
  const TABLE_PREFS_KEY = 'c211-scorekeeper-table-prefs-v1';
  const SEASON_BACKUPS_KEY = 'c211-scorekeeper-season-backups-v1';
  const SEASON_ID = 'q4-2026';
  const SEASON_LABEL = 'Q4 2026';
  const SEASON_END_ISO = '2026-12-31T23:59:00+07:00';
  const SEASON_END_MS = Date.parse(SEASON_END_ISO);
  const IDB_NAME = 'c211-scorekeeper-db';
  const IDB_STORE = 'kv';

  const THEMES = [
    { id: 'default', name: 'Default', sub: 'Hitam klasik', swatch: '#1a1a1a', meta: '#000000' },
    { id: 'casino', name: 'Kasino', sub: 'Meja hijau & emas', swatch: '#17402a', meta: '#07170e' },
    { id: 'cyber', name: 'Neon Cyber', sub: 'Cyan tajam futuristik', swatch: '#00c8f0', meta: '#070917' },
    { id: 'paper', name: 'Kertas Terang', sub: 'Mode terang taktil', swatch: '#f4f0e8', meta: '#fbf9f4' },
    { id: 'sunset', name: 'Retro Arcade', sub: 'Oranye & tombol 3D', swatch: '#ff6b35', meta: '#1a0a1d' }
  ];

  const LAYOUTS = [
    { id: 'default', name: 'Default', sub: 'Kontrol di atas papan' },
    { id: 'bottom', name: 'Bawah Angka', sub: 'Kontrol di bawah kotak angka' }
  ];

  function hashString36(str) {
    let h1 = 2166136261;
    let h2 = 5381;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 16777619);
      h2 = (Math.imul(h2, 33) ^ ch) >>> 0;
    }
    const part1 = (h1 >>> 0).toString(36).toUpperCase().padStart(3, '0').slice(-3);
    const part2 = (h2 >>> 0).toString(36).toUpperCase().padStart(3, '0').slice(-3);
    return part1 + part2;
  }

  function makeLegacyPlayerId(name) {
    const clean = String(name || '').trim().toLowerCase() || 'player';
    return 'P-' + hashString36(clean);
  }

  const DEFAULT_ROSTER = ['ali', 'rafi', 'loren', 'suns'].map(name => ({
    id: makeLegacyPlayerId(name),
    name
  }));

  function makeEmptyState(names, playerIds) {
    const basePlayers = Array.isArray(names) && names.length
      ? names.map((n, idx) => {
          const clean = String(n || '').trim() || ('Player ' + (idx + 1));
          const explicitId = Array.isArray(playerIds) && playerIds[idx] ? String(playerIds[idx]).trim() : '';
          return { id: explicitId || makeLegacyPlayerId(clean), name: clean };
        })
      : DEFAULT_ROSTER;
    return {
      names: basePlayers.map(p => p.name),
      playerIds: basePlayers.map(p => p.id),
      rounds: Array.from({ length: 7 }, () => basePlayers.map(() => 0))
    };
  }

  let playerRoster = DEFAULT_ROSTER.map(p => ({ ...p }));
  let nameAliases = {};
  let deletedPlayers = [];
  let deletedSessionIds = [];
  let editingRosterKey = null;
  let confirmDeleteRosterId = null;
  let confirmDeleteTimer = null;
  let sessions = [{
    id: 'game-1',
    title: 'Meja 1',
    updatedAt: new Date().toISOString(),
    state: makeEmptyState()
  }];
  let activeSessionId = 'game-1';
  let hasLocalActiveSession = false;
  let state = sessions[0].state;
  let localHistory = [];
  let deletedIds = [];
  let seasonBackups = {};
  let seasonArchives = {};
  let seasonTimer = null;
  let lastSeasonEndedState = null;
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
  let tablePrefs = {};
  let currentTheme = 'default';
  let currentLayout = 'default';
  let emojiEnabled = true;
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

  function sanitizeDeletedPlayers(arr) {
    if (!Array.isArray(arr)) return [];
    const map = new Map();
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') continue;
      const id = String(raw.id || '').trim();
      const nameLower = String(raw.nameLower || raw.name || '').trim().toLowerCase();
      const deletedAt = Number(raw.deletedAt) || 0;
      if (!id) continue;
      const prev = map.get(id);
      if (!prev || deletedAt > prev.deletedAt) {
        map.set(id, { id, nameLower, deletedAt });
      }
    }
    return Array.from(map.values()).slice(-500);
  }

  function mergeDeletedPlayers(remoteArr) {
    const incoming = sanitizeDeletedPlayers(remoteArr);
    if (!incoming.length) return false;
    const prevLen = deletedPlayers.length;
    const map = new Map(deletedPlayers.map(d => [d.id, d]));
    let changed = false;
    for (const item of incoming) {
      const cur = map.get(item.id);
      if (!cur || item.deletedAt > cur.deletedAt) {
        map.set(item.id, item);
        changed = true;
      }
    }
    if (changed) {
      deletedPlayers = Array.from(map.values()).slice(-500);
      saveDeletedPlayers();
    }
    return changed || deletedPlayers.length !== prevLen;
  }

  function makeNewPlayerId() {
    const used = new Set([
      ...playerRoster.map(p => p.id),
      ...deletedPlayers.map(d => d.id)
    ]);
    let id = '';
    do {
      const t = Date.now().toString(36).toUpperCase().slice(-3);
      const rPart = Math.random().toString(36).toUpperCase().slice(2, 5).padEnd(3, '0');
      id = 'P-' + t + rPart;
    } while (used.has(id));
    return id;
  }

  function isInvalidRosterName(name) {
    const clean = String(name || '').trim();
    return !clean || /^\[object\s/i.test(clean);
  }

  function sanitizeRoster(arr) {
    if (!Array.isArray(arr)) return [];
    const seenNames = new Set();
    const seenIds = new Set();
    const deletedIdSet = new Set(deletedPlayers.map(d => d.id));
    const out = [];
    for (const raw of arr) {
      const isObj = Boolean(raw && typeof raw === 'object');
      const rawName = isObj ? (typeof raw.name === 'string' ? raw.name : '') : (typeof raw === 'string' ? raw : '');
      const cleanName = rawName.trim().slice(0, 30);
      if (isInvalidRosterName(cleanName)) continue;
      const nameKey = cleanName.toLowerCase();
      if (seenNames.has(nameKey)) continue;

      const existing = typeof getRosterByName === 'function' ? getRosterByName(cleanName) : null;
      let id = isObj && typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim()
        : (existing ? existing.id : makeLegacyPlayerId(cleanName));
      if (!id) id = makeLegacyPlayerId(cleanName);
      if (deletedIdSet.has(id)) continue;
      if (seenIds.has(id)) {
        let suffix = 1;
        while (seenIds.has(id + '-' + suffix) || deletedIdSet.has(id + '-' + suffix)) suffix++;
        id = id + '-' + suffix;
      }

      seenNames.add(nameKey);
      seenIds.add(id);
      out.push({ id, name: cleanName });
    }
    return out;
  }

  function getRosterById(id) {
    if (!id) return null;
    return playerRoster.find(p => p.id === id) || null;
  }

  function getRosterByName(name) {
    const lower = String(name || '').trim().toLowerCase();
    if (!lower) return null;
    return playerRoster.find(p => p.name.toLowerCase() === lower) || null;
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

  function ensureStatePlayerIds(s) {
    if (!s || !Array.isArray(s.names)) return false;
    let changed = false;
    if (!Array.isArray(s.playerIds) || s.playerIds.length !== s.names.length) {
      s.playerIds = s.names.map((_, j) => (Array.isArray(s.playerIds) && s.playerIds[j]) ? String(s.playerIds[j]) : '');
      changed = true;
    }
    const deletedIdSet = new Set(deletedPlayers.map(d => d.id));
    for (let j = 0; j < s.names.length; j++) {
      const rawName = String(s.names[j] || '').trim() || ('Player ' + (j + 1));
      const rawId = String(s.playerIds[j] || '').trim();
      let rp = rawId ? getRosterById(rawId) : null;

      if (rp) {
        if (s.names[j] !== rp.name) {
          s.names[j] = rp.name;
          changed = true;
        }
        continue;
      }

      const canon = resolveCanonicalName(rawName);
      rp = getRosterByName(rawName) || getRosterByName(canon);
      if (rp) {
        s.playerIds[j] = rp.id;
        s.names[j] = rp.name;
        changed = true;
        continue;
      }

      let newId = rawId && !deletedIdSet.has(rawId) ? rawId : makeLegacyPlayerId(rawName);
      if (deletedIdSet.has(newId) || getRosterById(newId)) {
        newId = makeNewPlayerId();
      }
      const created = { id: newId, name: rawName.slice(0, 30) };
      playerRoster.push(created);
      s.playerIds[j] = created.id;
      s.names[j] = created.name;
      changed = true;
    }
    return changed;
  }

  function ensureRosterCoversBoard() {
    let changed = false;
    for (const sess of sessions) {
      if (ensureStatePlayerIds(sess.state)) changed = true;
    }
    if (changed) saveRosterOnly();
    return changed;
  }

  function saveRosterOnly() {
    try {
      localStorage.setItem(ROSTER_KEY, JSON.stringify(playerRoster));
      localStorage.setItem(ALIASES_KEY, JSON.stringify(nameAliases));
    } catch (e) {}
    idbSet(ROSTER_KEY, playerRoster);
    idbSet(ALIASES_KEY, nameAliases);
  }

  function saveDeletedPlayers() {
    deletedPlayers = deletedPlayers.slice(-500);
    try { localStorage.setItem(DELETED_PLAYERS_KEY, JSON.stringify(deletedPlayers)); } catch (e) {}
    idbSet(DELETED_PLAYERS_KEY, deletedPlayers);
  }

  function mergeDeletedSessionIds(remoteArr) {
    if (!Array.isArray(remoteArr) || !remoteArr.length) return false;
    const set = new Set(deletedSessionIds);
    let changed = false;
    for (const raw of remoteArr) {
      const id = String(raw || '').trim();
      if (id && !set.has(id)) {
        set.add(id);
        changed = true;
      }
    }
    if (changed) {
      deletedSessionIds = Array.from(set).slice(-300);
      saveDeletedSessionIds();
    }
    return changed;
  }

  function saveDeletedSessionIds() {
    deletedSessionIds = deletedSessionIds.slice(-300);
    try { localStorage.setItem(DELETED_SESSIONS_KEY, JSON.stringify(deletedSessionIds)); } catch (e) {}
    idbSet(DELETED_SESSIONS_KEY, deletedSessionIds);
  }

  function mergeDeletedMatchIds(remoteArr) {
    if (!Array.isArray(remoteArr) || !remoteArr.length) return false;
    const set = new Set(deletedIds);
    let changed = false;
    for (const raw of remoteArr) {
      const id = String(raw || '').trim();
      if (id && !set.has(id)) {
        set.add(id);
        changed = true;
      }
    }
    if (changed) {
      deletedIds = Array.from(set).slice(-500);
      saveDeletedIds();
      const before = localHistory.length;
      localHistory = localHistory.filter(m => !set.has(m.id));
      if (localHistory.length !== before) saveHistory(true);
    }
    return changed;
  }

  function saveActiveSessionLocal() {
    hasLocalActiveSession = true;
    const activeSess = getActiveSession();
    const sessionsPayload = { activeSessionId, sessions: serializeSessionsWithMeta() };
    try {
      localStorage.setItem(ACTIVE_SESSION_KEY, activeSessionId);
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessionsPayload));
      localStorage.setItem(STATE_KEY, JSON.stringify(activeSess.state));
    } catch (e) {}
    idbSet(ACTIVE_SESSION_KEY, activeSessionId);
    idbSet(SESSIONS_KEY, sessionsPayload);
    idbSet(STATE_KEY, activeSess.state);
    syncHashFallback();
  }

  function stripDeletedPlayersFromMatch(match) {
    if (!match || !Array.isArray(match.players)) return { match, removed: false, empty: true };
    if (!deletedPlayers.length) return { match, removed: false, empty: match.players.length === 0 };
    const deletedById = new Map(deletedPlayers.map(d => [d.id, d]));
    const matchMs = new Date(match.date).getTime() || 0;
    let removed = false;
    const nextPlayers = match.players.filter(p => {
      if (p.playerId && deletedById.has(p.playerId)) {
        removed = true;
        return false;
      }
      if (!p.playerId) {
        const rawLower = String(p.name || '').trim().toLowerCase();
        const canonLower = resolveCanonicalName(p.name).toLowerCase();
        const isDelLegacy = deletedPlayers.some(
          d => (d.nameLower === rawLower || d.nameLower === canonLower) && (!d.deletedAt || matchMs <= d.deletedAt)
        );
        if (isDelLegacy && !getRosterByName(p.name) && !getRosterByName(canonLower)) {
          removed = true;
          return false;
        }
      }
      return true;
    });
    if (!removed) return { match, removed: false, empty: nextPlayers.length === 0 };
    return {
      match: { ...match, players: nextPlayers },
      removed: true,
      empty: nextPlayers.length === 0
    };
  }

  function purgeDeletedPlayersFromHistory() {
    if (!deletedPlayers.length || !localHistory.length) {
      return { changed: false, updatedMatches: [], deletedMatchIds: [] };
    }
    const nextHistory = [];
    const updatedMatches = [];
    const deletedMatchIds = [];
    let changed = false;
    for (const m of localHistory) {
      const res = stripDeletedPlayersFromMatch(m);
      if (res.removed) changed = true;
      if (res.empty) {
        deletedMatchIds.push(m.id);
        if (!deletedIds.includes(m.id)) deletedIds.push(m.id);
      } else {
        nextHistory.push(res.match);
        if (res.removed) updatedMatches.push(res.match);
      }
    }
    if (changed) {
      localHistory = nextHistory;
      if (deletedMatchIds.length) saveDeletedIds();
      saveHistory(true);
    }
    return { changed, updatedMatches, deletedMatchIds };
  }

  function backfillMatchPlayerIds() {
    if (!localHistory.length || !playerRoster.length) {
      return { changed: false, modifiedMatches: [] };
    }
    const modifiedMatches = [];
    let changed = false;
    localHistory = localHistory.map(match => {
      let matchChanged = false;
      const nextPlayers = match.players.map(p => {
        if (p.playerId) return p;
        const canon = resolveCanonicalName(p.name);
        const rp = getRosterByName(p.name) || getRosterByName(canon);
        if (!rp) return p;
        matchChanged = true;
        return { ...p, playerId: rp.id, name: rp.name };
      });
      if (matchChanged) {
        changed = true;
        const updated = { ...match, players: nextPlayers };
        modifiedMatches.push(updated);
        return updated;
      }
      return match;
    });
    if (changed) {
      saveHistory(true);
    }
    return { changed, modifiedMatches };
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

  function isSeasonEnded(nowMs) {
    return (typeof nowMs === 'number' ? nowMs : Date.now()) >= SEASON_END_MS;
  }

  function sanitizeSeasonTopList(arr) {
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(item => item && typeof item === 'object' && typeof item.name === 'string' && item.name.trim())
      .slice(0, 3)
      .map(item => ({
        name: String(item.name).trim().slice(0, 30),
        wins: Math.max(0, Number(item.wins) || 0),
        losses: Math.max(0, Number(item.losses) || 0),
        games: Math.max(0, Number(item.games) || 0),
        totalScore: Number(item.totalScore) || 0
      }));
  }

  function sanitizeSeasonArchiveEntry(raw, fallbackId) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || fallbackId || '').trim();
    if (!id) return null;
    return {
      id,
      label: String(raw.label || (id === SEASON_ID ? SEASON_LABEL : id)).trim(),
      cutoffIso: String(raw.cutoffIso || SEASON_END_ISO),
      cutoffMs: Number(raw.cutoffMs) || SEASON_END_MS,
      archivedAt: String(raw.archivedAt || new Date().toISOString()),
      totalMatches: Math.max(0, Number(raw.totalMatches) || 0),
      topWinners: sanitizeSeasonTopList(raw.topWinners),
      topLosers: sanitizeSeasonTopList(raw.topLosers)
    };
  }

  function sanitizeSeasonArchives(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out = {};
    for (const [key, val] of Object.entries(obj)) {
      const clean = sanitizeSeasonArchiveEntry(val, key);
      if (clean) out[clean.id] = clean;
    }
    return out;
  }

  function sanitizeSeasonBackups(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out = {};
    for (const [key, val] of Object.entries(obj)) {
      if (!val || typeof val !== 'object') continue;
      const id = String(val.id || key || '').trim();
      if (!id) continue;
      const matches = sanitizeMatches(val.matches);
      const summary = sanitizeSeasonArchiveEntry(val.summary, id);
      out[id] = {
        id,
        label: String(val.label || (id === SEASON_ID ? SEASON_LABEL : id)).trim(),
        cutoffIso: String(val.cutoffIso || SEASON_END_ISO),
        cutoffMs: Number(val.cutoffMs) || SEASON_END_MS,
        archivedAt: String(val.archivedAt || new Date().toISOString()),
        matches,
        summary
      };
    }
    return out;
  }

  function saveSeasonBackups() {
    try { localStorage.setItem(SEASON_BACKUPS_KEY, JSON.stringify(seasonBackups)); } catch (e) {}
    idbSet(SEASON_BACKUPS_KEY, seasonBackups);
  }

  function buildSeasonSummary(matches, seasonId) {
    const id = seasonId || SEASON_ID;
    const cleanMatches = sanitizeMatches(matches);
    const lossLeaderboard = computeLeaderboard(cleanMatches);
    const winLeaderboard = [...lossLeaderboard].sort((a, b) =>
      b.wins - a.wins ||
      a.totalScore - b.totalScore ||
      b.games - a.games ||
      a.name.localeCompare(b.name, 'id')
    );
    const mapTop = item => ({
      name: item.name,
      wins: item.wins,
      losses: item.losses,
      games: item.games,
      totalScore: item.totalScore
    });
    return {
      id,
      label: id === SEASON_ID ? SEASON_LABEL : id,
      cutoffIso: SEASON_END_ISO,
      cutoffMs: SEASON_END_MS,
      archivedAt: new Date().toISOString(),
      totalMatches: cleanMatches.length,
      topWinners: winLeaderboard.slice(0, 3).map(mapTop),
      topLosers: lossLeaderboard.slice(0, 3).map(mapTop)
    };
  }

  function mergeSeasonArchives(remoteObj) {
    const incoming = sanitizeSeasonArchives(remoteObj);
    let changed = false;
    for (const [id, entry] of Object.entries(incoming)) {
      const cur = seasonArchives[id];
      const localBackupCount = Array.isArray(seasonBackups[id]?.matches) ? seasonBackups[id].matches.length : 0;
      if (localBackupCount > entry.totalMatches && cur && cur.totalMatches >= localBackupCount) {
        continue;
      }
      if (
        !cur ||
        entry.totalMatches > cur.totalMatches ||
        (entry.totalMatches === cur.totalMatches && JSON.stringify(entry.topWinners) !== JSON.stringify(cur.topWinners)) ||
        (entry.totalMatches === cur.totalMatches && JSON.stringify(entry.topLosers) !== JSON.stringify(cur.topLosers))
      ) {
        seasonArchives[id] = entry;
        changed = true;
      }
    }
    if (changed) saveSyncMeta();
    return changed;
  }

  function mergeSeasonBackupMatches(seasonId, incomingMatches) {
    const id = seasonId || SEASON_ID;
    const deletedSet = new Set(deletedIds);
    const existingEntry = seasonBackups[id];
    const existingMatches = Array.isArray(existingEntry?.matches) ? existingEntry.matches : [];
    const map = new Map();

    for (const m of existingMatches) {
      if (deletedSet.has(m.id)) continue;
      if (new Date(m.date).getTime() <= SEASON_END_MS) {
        map.set(m.id, m);
      }
    }

    let changed = false;
    for (const raw of sanitizeMatches(incomingMatches)) {
      if (deletedSet.has(raw.id)) continue;
      const ms = new Date(raw.date).getTime();
      if (ms > SEASON_END_MS || ms <= clearTs) continue;
      const stripped = stripDeletedPlayersFromMatch(raw);
      if (stripped.empty) continue;
      const prev = map.get(stripped.match.id);
      if (!prev || JSON.stringify(prev.players) !== JSON.stringify(stripped.match.players)) {
        map.set(stripped.match.id, stripped.match);
        changed = true;
      }
    }

    const mergedMatches = Array.from(map.values()).sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
    );
    if (!existingEntry || changed || mergedMatches.length !== existingMatches.length) {
      const summary = buildSeasonSummary(mergedMatches, id);
      seasonBackups[id] = {
        id,
        label: id === SEASON_ID ? SEASON_LABEL : id,
        cutoffIso: SEASON_END_ISO,
        cutoffMs: SEASON_END_MS,
        archivedAt: existingEntry?.archivedAt || new Date().toISOString(),
        matches: mergedMatches,
        summary
      };
      const curArch = seasonArchives[id];
      if (mergedMatches.length > 0 || !curArch) {
        seasonArchives[id] = summary;
      }
      saveSeasonBackups();
      saveSyncMeta();
      return true;
    }
    return false;
  }

  function getSeasonSummary(seasonId) {
    const id = seasonId || SEASON_ID;
    const backup = seasonBackups[id];
    if (backup && Array.isArray(backup.matches) && backup.matches.length > 0) {
      return buildSeasonSummary(backup.matches, id);
    }
    if (seasonArchives[id]) {
      return seasonArchives[id];
    }
    return {
      id,
      label: id === SEASON_ID ? SEASON_LABEL : id,
      cutoffIso: SEASON_END_ISO,
      cutoffMs: SEASON_END_MS,
      archivedAt: '',
      totalMatches: 0,
      topWinners: [],
      topLosers: []
    };
  }

  function downloadSeasonBackup(seasonId) {
    const id = seasonId || SEASON_ID;
    const backup = seasonBackups[id];
    const summary = getSeasonSummary(id);
    const payload = {
      season: summary.label,
      cutoffWIB: '31 Desember 2026 23:59 WIB',
      cutoffIso: SEASON_END_ISO,
      exportedAt: new Date().toISOString(),
      summary,
      matches: Array.isArray(backup?.matches) ? backup.matches : []
    };
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `backup-leaderboard-${id}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Backup ${summary.label} diunduh (${payload.matches.length} game)`);
    } catch (e) {
      showToast('Gagal mengunduh file backup');
    }
  }

  function checkSeasonRollover(opts) {
    if (!isSeasonEnded()) return false;
    const q4Matches = localHistory.filter(m => new Date(m.date).getTime() <= SEASON_END_MS);
    let changed = false;

    if (q4Matches.length > 0) {
      if (mergeSeasonBackupMatches(SEASON_ID, q4Matches)) changed = true;
      localHistory = localHistory.filter(m => new Date(m.date).getTime() > SEASON_END_MS);
      saveHistory(true);
      changed = true;
    } else if (!seasonBackups[SEASON_ID] || !seasonArchives[SEASON_ID]) {
      const summary = getSeasonSummary(SEASON_ID);
      if (!seasonBackups[SEASON_ID]) {
        seasonBackups[SEASON_ID] = {
          id: SEASON_ID,
          label: SEASON_LABEL,
          cutoffIso: SEASON_END_ISO,
          cutoffMs: SEASON_END_MS,
          archivedAt: new Date().toISOString(),
          matches: [],
          summary
        };
        saveSeasonBackups();
      }
      if (!seasonArchives[SEASON_ID]) {
        seasonArchives[SEASON_ID] = summary;
        saveSyncMeta();
      }
      changed = true;
    }

    if (changed) {
      if (cloudMode === 'supabase' && !isApplyingRemote) {
        scheduleCloudPush();
      }
      if (!$('historyModal').hidden) renderHistoryModal();
    }
    if (opts && opts.fromLiveTick) {
      showToast(`Season ${SEASON_LABEL} selesai! Leaderboard History direset (backup aman).`);
    }
    return changed;
  }

  function applySessionsPayload(p, opts) {
    const isRemote = Boolean(opts && opts.isRemote);
    const isRemoteNewer = Boolean(opts && opts.isRemoteNewer);
    const metaHolder = p.sessions.find(item =>
      Array.isArray(item?.rosterPlayers) ||
      Array.isArray(item?.roster) ||
      (item?.aliases && typeof item.aliases === 'object') ||
      Array.isArray(item?.deletedPlayers) ||
      Array.isArray(item?.deletedSessionIds) ||
      Array.isArray(item?.deletedMatchIds) ||
      (item?.seasonArchives && typeof item.seasonArchives === 'object') ||
      Number(item?.clearTs) > 0
    );
    let changed = false;
    let needsPushBack = false;

    if (metaHolder?.clearTs) applyRemoteClearTs(metaHolder.clearTs);
    if (metaHolder?.seasonArchives && mergeSeasonArchives(metaHolder.seasonArchives)) {
      changed = true;
    }
    if (Array.isArray(metaHolder?.deletedMatchIds) && mergeDeletedMatchIds(metaHolder.deletedMatchIds)) {
      changed = true;
    }
    if (Array.isArray(metaHolder?.deletedPlayers) && mergeDeletedPlayers(metaHolder.deletedPlayers)) {
      changed = true;
    }
    if (Array.isArray(metaHolder?.deletedSessionIds) && mergeDeletedSessionIds(metaHolder.deletedSessionIds)) {
      changed = true;
    }

    if (!isRemote || isRemoteNewer) {
      if (metaHolder?.aliases && typeof metaHolder.aliases === 'object') {
        nameAliases = sanitizeAliases(metaHolder.aliases);
      }
      const rawRoster = (Array.isArray(metaHolder?.rosterPlayers) && metaHolder.rosterPlayers.length)
        ? metaHolder.rosterPlayers
        : metaHolder?.roster;
      if (Array.isArray(rawRoster) && rawRoster.length) {
        const cleaned = sanitizeRoster(rawRoster);
        if (cleaned.length) {
          if (JSON.stringify(cleaned) !== JSON.stringify(playerRoster)) changed = true;
          playerRoster = cleaned;
          saveRosterOnly();
        }
      }
    }

    const normalizeSessionTitle = (rawTitle, idx) => {
      const clean = String(rawTitle || '').trim();
      if (!clean) return 'Meja ' + (idx + 1);
      return /^Game\s+(\d+)$/i.test(clean) ? clean.replace(/^Game\s+/i, 'Meja ') : clean;
    };

    const incomingSessions = p.sessions.map((item, idx) => ({
      id: String(item.id),
      title: normalizeSessionTitle(item.title, idx),
      updatedAt: item.updatedAt || new Date().toISOString(),
      state: item.state
    }));

    if (isRemote) {
      const delSessSet = new Set(deletedSessionIds);
      const localMap = new Map(sessions.filter(s => !delSessSet.has(s.id)).map(s => [s.id, s]));
      const remoteIds = new Set();

      for (const rs of incomingSessions) {
        if (delSessSet.has(rs.id)) {
          needsPushBack = true;
          continue;
        }
        remoteIds.add(rs.id);
        const ls = localMap.get(rs.id);
        if (!ls) {
          localMap.set(rs.id, rs);
          changed = true;
        } else {
          const rMs = Date.parse(rs.updatedAt) || 0;
          const lMs = Date.parse(ls.updatedAt) || 0;
          if (rMs > lMs) {
            localMap.set(rs.id, rs);
            changed = true;
          } else if (lMs > rMs) {
            needsPushBack = true;
          }
        }
      }

      for (const ls of localMap.values()) {
        if (!remoteIds.has(ls.id)) {
          needsPushBack = true;
        }
      }

      const mergedList = Array.from(localMap.values());
      if (mergedList.length > 0) {
        if (sessions.length !== mergedList.length) changed = true;
        sessions = mergedList;
      } else if (incomingSessions.length > 0) {
        sessions = [incomingSessions[0]];
        changed = true;
      }
    } else {
      const delSessSet = new Set(deletedSessionIds);
      const filtered = incomingSessions.filter(s => !delSessSet.has(s.id));
      sessions = filtered.length ? filtered : incomingSessions;
      changed = true;
    }

    const preferredId = isRemote || hasLocalActiveSession ? activeSessionId : (p.activeSessionId || activeSessionId);
    const found = sessions.find(s => s.id === preferredId) || sessions.find(s => s.id === p.activeSessionId) || sessions[0];
    if (activeSessionId !== found.id) changed = true;
    activeSessionId = found.id;
    state = found.state;
    if (ensureRosterCoversBoard()) changed = true;
    purgeDeletedPlayersFromHistory();
    backfillMatchPlayerIds();
    return { changed, needsPushBack };
  }

  function sanitizeTablePrefs(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out = {};
    for (const [sid, raw] of Object.entries(obj)) {
      if (!sid || !raw || typeof raw !== 'object') continue;
      const theme = THEMES.some(t => t.id === raw.theme) ? raw.theme : 'default';
      const layout = LAYOUTS.some(l => l.id === raw.layout) ? raw.layout : 'default';
      const emoji = raw.emoji !== false;
      out[String(sid)] = { theme, layout, emoji };
    }
    return out;
  }

  function getTablePrefs(sessionId) {
    const p = tablePrefs[sessionId];
    return p ? { ...p } : { theme: 'default', layout: 'default', emoji: true };
  }

  function saveTablePrefs() {
    try { localStorage.setItem(TABLE_PREFS_KEY, JSON.stringify(tablePrefs)); } catch (e) {}
    idbSet(TABLE_PREFS_KEY, tablePrefs);
  }

  function setActiveTablePref(patch) {
    const cur = getTablePrefs(activeSessionId);
    tablePrefs[activeSessionId] = { ...cur, ...patch };
    saveTablePrefs();
  }

  function applyActiveTablePrefs() {
    if (typeof applyTheme !== 'function') return;
    const prefs = getTablePrefs(activeSessionId);
    applyTheme(prefs.theme, false);
    applyLayout(prefs.layout, false);
    emojiEnabled = prefs.emoji !== false;
    applyEmojiUi(false);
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
    saveActiveSessionLocal();
    applyActiveTablePrefs();
    render();
  }

  function getUsedPlayerIdsInAllSessions() {
    const used = new Set();
    sessions.forEach(s => {
      ensureStatePlayerIds(s.state);
      (s.state.playerIds || []).forEach(pid => {
        if (pid) used.add(pid);
      });
    });
    return used;
  }

  function createNewSession(customTitle, customNames, customPlayerIds) {
    getActiveSession();
    let initNames = customNames;
    let initIds = customPlayerIds;
    if (!Array.isArray(initNames) || !initNames.length) {
      const usedIds = getUsedPlayerIdsInAllSessions();
      const freePlayers = playerRoster.filter(p => !usedIds.has(p.id));
      if (!freePlayers.length) {
        closeNewTableModal();
        closeSessionsModal();
        showToast('Semua pemain sudah dipakai di meja lain — tambah dulu di Daftar Pemain');
        openRosterModal();
        return null;
      }
      const picked = freePlayers.slice(0, 4);
      initNames = picked.map(p => p.name);
      initIds = picked.map(p => p.id);
    }
    const nextNum = sessions.length + 1;
    const cleanTitle = String(customTitle || '').trim().slice(0, 30) || ('Meja ' + nextNum);
    const newId = 'game-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5);
    const newSess = {
      id: newId,
      title: cleanTitle,
      updatedAt: new Date().toISOString(),
      state: makeEmptyState(initNames, initIds)
    };
    sessions.push(newSess);
    activeSessionId = newSess.id;
    hasLocalActiveSession = true;
    state = newSess.state;
    undoStack = [];
    r = 0; c = 0; active = false; fresh = true;
    saveState();
    applyActiveTablePrefs();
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
        deletedPlayers,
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
    const ds = JSON.parse(localStorage.getItem(DELETED_SESSIONS_KEY));
    if (Array.isArray(ds)) deletedSessionIds = ds.map(String);
  } catch (e) {}

  try {
    const savedActiveId = localStorage.getItem(ACTIVE_SESSION_KEY);
    if (savedActiveId) {
      activeSessionId = savedActiveId;
      hasLocalActiveSession = true;
    }
  } catch (e) {}

  try {
    const dp = sanitizeDeletedPlayers(JSON.parse(localStorage.getItem(DELETED_PLAYERS_KEY)));
    if (dp.length) deletedPlayers = dp;
  } catch (e) {}

  try {
    const sm = JSON.parse(localStorage.getItem(SYNC_META_KEY));
    if (sm && typeof sm === 'object') {
      sessionsUpdatedAt = Number(sm.sessionsUpdatedAt) || 0;
      clearTs = Math.max(clearTs, Number(sm.clearTs) || 0);
      if (Array.isArray(sm.deletedPlayers)) mergeDeletedPlayers(sm.deletedPlayers);
      if (Array.isArray(sm.deletedSessionIds)) mergeDeletedSessionIds(sm.deletedSessionIds);
      if (Array.isArray(sm.deletedMatchIds)) mergeDeletedMatchIds(sm.deletedMatchIds);
      if (sm.seasonArchives && typeof sm.seasonArchives === 'object') {
        seasonArchives = sanitizeSeasonArchives(sm.seasonArchives);
      }
    }
  } catch (e) {}

  try {
    const sbk = sanitizeSeasonBackups(JSON.parse(localStorage.getItem(SEASON_BACKUPS_KEY)));
    if (Object.keys(sbk).length) seasonBackups = sbk;
  } catch (e) {}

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
    const sPref = localStorage.getItem(SOUND_KEY);
    if (sPref === '0') autoSound = false;
  } catch (e) {}

  try {
    const vPref = localStorage.getItem(VOICE_KEY);
    if (vPref === '0') voiceEnabled = false;
  } catch (e) {}

  try {
    const tp = JSON.parse(localStorage.getItem(TABLE_PREFS_KEY));
    if (tp && typeof tp === 'object') tablePrefs = sanitizeTablePrefs(tp);
  } catch (e) {}

  try {
    if (location.hash && location.hash.startsWith('#d=')) {
      const parsed = JSON.parse(fromBase64(location.hash.slice(3)));
      if (Array.isArray(parsed?.deletedPlayers)) {
        mergeDeletedPlayers(parsed.deletedPlayers);
      }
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
  purgeDeletedPlayersFromHistory();
  backfillMatchPlayerIds();

  function saveSyncMeta() {
    const meta = {
      sessionsUpdatedAt,
      clearTs,
      deletedPlayers,
      deletedSessionIds,
      deletedMatchIds: deletedIds,
      seasonArchives
    };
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
        ? {
            ...s,
            roster: playerRoster.map(p => p.name),
            rosterPlayers: playerRoster,
            aliases: nameAliases,
            clearTs,
            deletedPlayers,
            deletedSessionIds,
            deletedMatchIds: deletedIds,
            seasonArchives
          }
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
    if (!isApplyingRemote) {
      activeSess.updatedAt = new Date().toISOString();
    }
    const sessionsWithRoster = serializeSessionsWithMeta();
    const sessionsPayload = { activeSessionId, sessions: sessionsWithRoster };
    try {
      localStorage.setItem(ACTIVE_SESSION_KEY, activeSessionId);
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessionsPayload));
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
      localStorage.setItem(ROSTER_KEY, JSON.stringify(playerRoster));
      localStorage.setItem(ALIASES_KEY, JSON.stringify(nameAliases));
    } catch (e) {}
    idbSet(ACTIVE_SESSION_KEY, activeSessionId);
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
      !isValidSessionsPayload({ sessions: row.sessions, activeSessionId: row.active_session_id })
    ) {
      return false;
    }
    const isRemoteNewer = remoteTs > sessionsUpdatedAt;
    let mergeRes = { changed: false, needsPushBack: false };
    isApplyingRemote = true;
    try {
      mergeRes = applySessionsPayload(
        { sessions: row.sessions, activeSessionId: row.active_session_id },
        { isRemote: true, isRemoteNewer }
      );
      if (!mergeRes.changed && !isRemoteNewer) {
        return false;
      }
      if (isRemoteNewer) sessionsUpdatedAt = remoteTs;
      hasLocalBoard = true;
      saveSyncMeta();
      saveState(true);
      r = Math.min(r, state.rounds.length - 1);
      c = Math.min(c, state.names.length - 1);
    } finally {
      isApplyingRemote = false;
    }
    if (mergeRes.needsPushBack) {
      sessionsUpdatedAt = Math.max(Date.now(), sessionsUpdatedAt + 1);
      saveSyncMeta();
      scheduleCloudPush();
    }
    render();
    applyActiveTablePrefs();
    renderSeasonWidget();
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

      let remoteRoomUpgraded = false;
      if (res.room) {
        const roomSessions = Array.isArray(res.room.sessions) ? res.room.sessions : [];
        const clearHolder = roomSessions.find(item => Number(item?.clearTs) > 0);
        if (clearHolder) applyRemoteClearTs(clearHolder.clearTs);
        const delMatchHolder = roomSessions.find(item => Array.isArray(item?.deletedMatchIds));
        if (delMatchHolder) mergeDeletedMatchIds(delMatchHolder.deletedMatchIds);
        const delHolder = roomSessions.find(item => Array.isArray(item?.deletedPlayers));
        if (delHolder && mergeDeletedPlayers(delHolder.deletedPlayers)) {
          purgeDeletedPlayersFromHistory();
        }
        const archiveHolder = roomSessions.find(item => item?.seasonArchives && typeof item.seasonArchives === 'object');
        if (archiveHolder) {
          mergeSeasonArchives(archiveHolder.seasonArchives);
        }
        const rosterHolder = roomSessions.find(item => Array.isArray(item?.roster) || Array.isArray(item?.rosterPlayers));
        const hasLegacyOrCorruptRoster = Boolean(
          rosterHolder && (
            !Array.isArray(rosterHolder.rosterPlayers) ||
            (Array.isArray(rosterHolder.roster) && rosterHolder.roster.some(x => typeof x !== 'string' || isInvalidRosterName(x))) ||
            (Array.isArray(rosterHolder.rosterPlayers) && rosterHolder.rosterPlayers.some(x => isInvalidRosterName(x?.name)))
          )
        );
        const hasMissingStateIds = roomSessions.some(item => !Array.isArray(item?.state?.playerIds));
        const applied = applySupabaseRoom(res.room);
        const remoteTs = Number(res.room.sessions_updated_at) || 0;
        if (isInitial && (hasLegacyOrCorruptRoster || hasMissingStateIds) && (applied || remoteTs <= sessionsUpdatedAt)) {
          remoteRoomUpgraded = true;
        }
        if (!applied && isInitial && remoteTs < sessionsUpdatedAt) {
          pushRoomNow();
        } else if (remoteRoomUpgraded && isInitial) {
          sessionsUpdatedAt = Math.max(Date.now(), sessionsUpdatedAt + 1);
          saveSyncMeta();
          pushRoomNow();
        }
      } else if (isInitial && (hasAnyScore() || sessions.length > 1 || sessionsUpdatedAt > 0)) {
        pushRoomNow();
      }

      const deletedSet = new Set(deletedIds);
      const seasonEnded = isSeasonEnded();
      const isVisibleMatch = m => !deletedSet.has(m.id) && new Date(m.date).getTime() > clearTs;
      const allValidRemote = sanitizeMatches(res.matches).filter(isVisibleMatch);
      const remoteIds = new Set(allValidRemote.map(m => m.id));

      let seasonBackupChanged = false;
      if (seasonEnded) {
        if (checkSeasonRollover()) seasonBackupChanged = true;
        const archivedRemote = allValidRemote.filter(m => new Date(m.date).getTime() <= SEASON_END_MS);
        if (archivedRemote.length && mergeSeasonBackupMatches(SEASON_ID, archivedRemote)) {
          seasonBackupChanged = true;
        }
      }

      const isActiveMatch = m => isVisibleMatch(m) && (!seasonEnded || new Date(m.date).getTime() > SEASON_END_MS);
      const remoteMatches = allValidRemote.filter(isActiveMatch);

      const localMap = new Map(localHistory.filter(isActiveMatch).map(m => [m.id, m]));
      const missingInRemote = [];
      for (const [id, lm] of localMap.entries()) {
        if (!remoteIds.has(id)) missingInRemote.push(lm);
      }
      if (seasonEnded && Array.isArray(seasonBackups[SEASON_ID]?.matches)) {
        for (const bm of seasonBackups[SEASON_ID].matches) {
          if (!deletedSet.has(bm.id) && !remoteIds.has(bm.id)) {
            missingInRemote.push(bm);
          }
        }
      }
      let changed = false;
      const canOverwriteSameId = Date.now() - lastLocalEditAt >= 2000;
      for (const rm of remoteMatches) {
        const cleanedRemote = stripDeletedPlayersFromMatch(rm);
        if (cleanedRemote.empty) continue;
        const existing = localMap.get(rm.id);
        if (!existing) {
          localMap.set(rm.id, cleanedRemote.match);
          changed = true;
        } else if (canOverwriteSameId && JSON.stringify(existing.players) !== JSON.stringify(cleanedRemote.match.players)) {
          const remoteHasIds = cleanedRemote.match.players.some(p => Boolean(p.playerId));
          const localHasIds = existing.players.some(p => Boolean(p.playerId));
          if (remoteHasIds || !localHasIds || cleanedRemote.match.players.length < existing.players.length) {
            localMap.set(rm.id, cleanedRemote.match);
            changed = true;
          }
        }
      }
      const nextHistory = Array.from(localMap.values()).sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
      );
      if (changed || nextHistory.length !== localHistory.length) {
        localHistory = nextHistory;
        hasLocalHistory = true;
        saveHistory(true);
      }
      const purgeRes = purgeDeletedPlayersFromHistory();
      const backfillRes = backfillMatchPlayerIds();
      if (seasonBackupChanged) {
        renderSeasonWidget();
      }
      if (changed || purgeRes.changed || backfillRes.changed || seasonBackupChanged) {
        if (!$('historyModal').hidden) renderHistoryModal();
      }
      if (isInitial) {
        const toUpsertMap = new Map();
        missingInRemote.forEach(m => toUpsertMap.set(m.id, m));
        purgeRes.updatedMatches.forEach(m => toUpsertMap.set(m.id, m));
        backfillRes.modifiedMatches.forEach(m => toUpsertMap.set(m.id, m));
        const toUpsert = Array.from(toUpsertMap.values());
        if (toUpsert.length > 0) SB.upsertMatches(toUpsert);
        if (purgeRes.deletedMatchIds.length > 0) {
          purgeRes.deletedMatchIds.forEach(id => SB.deleteMatch(id));
        }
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
        const stripped = stripDeletedPlayersFromMatch(mapped);
        if (stripped.empty) {
          localHistory = localHistory.filter(m => m.id !== mapped.id);
          saveHistory(true);
          if (!$('historyModal').hidden) renderHistoryModal();
          return;
        }
        if (isSeasonEnded() && new Date(stripped.match.date).getTime() <= SEASON_END_MS) {
          if (mergeSeasonBackupMatches(SEASON_ID, [stripped.match])) {
            renderSeasonWidget();
            if (!$('historyModal').hidden) renderHistoryModal();
          }
          return;
        }
        const idx = localHistory.findIndex(m => m.id === mapped.id);
        if (idx === -1) localHistory.unshift(stripped.match);
        else localHistory[idx] = stripped.match;
        backfillMatchPlayerIds();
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
    return pullSupabaseSync(true).then(sbOk => {
      if (!sbOk) return;
      startSupabaseRealtime();
      clearInterval(cloudPollTimer);
      cloudPollTimer = setInterval(() => {
        if (document.visibilityState === 'visible') pullSupabaseSync(false);
      }, 5000);
    });
  }

  function getAllMatches() {
    const ended = isSeasonEnded();
    return localHistory
      .filter(m => !ended || new Date(m.date).getTime() > SEASON_END_MS)
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }

  function initStorageAndSync() {
    Promise.all([
      idbGet(ROSTER_KEY),
      idbGet(ALIASES_KEY),
      idbGet(SESSIONS_KEY),
      idbGet(ACTIVE_SESSION_KEY),
      idbGet(STATE_KEY),
      idbGet(HISTORY_KEY),
      idbGet(DELETED_KEY),
      idbGet(DELETED_PLAYERS_KEY),
      idbGet(DELETED_SESSIONS_KEY),
      idbGet(SYNC_META_KEY),
      idbGet(TABLE_PREFS_KEY),
      idbGet(SEASON_BACKUPS_KEY)
    ]).then(([idbRoster, idbAliases, idbSessions, idbActiveSession, idbState, idbHistory, idbDeleted, idbDeletedPlayers, idbDeletedSessions, idbMeta, idbTablePrefs, idbSeasonBackups]) => {
      let changed = false;
      if (idbSeasonBackups && typeof idbSeasonBackups === 'object') {
        const cleanBackups = sanitizeSeasonBackups(idbSeasonBackups);
        for (const [sid, entry] of Object.entries(cleanBackups)) {
          if (Array.isArray(entry.matches) && entry.matches.length) {
            if (mergeSeasonBackupMatches(sid, entry.matches)) changed = true;
          } else if (!seasonBackups[sid]) {
            seasonBackups[sid] = entry;
            changed = true;
          }
        }
      }
      if (idbMeta && idbMeta.seasonArchives && mergeSeasonArchives(idbMeta.seasonArchives)) {
        changed = true;
      }
      if (idbTablePrefs && typeof idbTablePrefs === 'object' && Object.keys(tablePrefs).length === 0) {
        tablePrefs = sanitizeTablePrefs(idbTablePrefs);
        changed = true;
      }
      if (!hasLocalActiveSession && typeof idbActiveSession === 'string' && idbActiveSession) {
        activeSessionId = idbActiveSession;
        hasLocalActiveSession = true;
      }
      if (Array.isArray(idbDeletedSessions) && mergeDeletedSessionIds(idbDeletedSessions)) {
        changed = true;
      }
      if (idbMeta && Array.isArray(idbMeta.deletedSessionIds) && mergeDeletedSessionIds(idbMeta.deletedSessionIds)) {
        changed = true;
      }
      if (Array.isArray(idbDeleted) && mergeDeletedMatchIds(idbDeleted)) {
        changed = true;
      }
      if (idbMeta && Array.isArray(idbMeta.deletedMatchIds) && mergeDeletedMatchIds(idbMeta.deletedMatchIds)) {
        changed = true;
      }
      if (Array.isArray(idbDeletedPlayers) && mergeDeletedPlayers(idbDeletedPlayers)) {
        changed = true;
      }
      if (idbMeta && Array.isArray(idbMeta.deletedPlayers) && mergeDeletedPlayers(idbMeta.deletedPlayers)) {
        changed = true;
      }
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
      if (checkSeasonRollover()) {
        changed = true;
      }
      if (changed) {
        ensureRosterCoversBoard();
        purgeDeletedPlayersFromHistory();
        backfillMatchPlayerIds();
        applyActiveTablePrefs();
        render();
        renderSeasonWidget();
        if (!$('historyModal').hidden) renderHistoryModal();
        if (!$('rosterModal').hidden) renderRosterModal();
        if (!$('sessionsModal').hidden) renderSessionsModal();
      }
      initCloudSync().finally(hideAppLoader);
    }).catch(hideAppLoader);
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
    ensureRosterCoversBoard();
    const totals = getTotals();
    const hi = Math.max(...totals);
    const lo = Math.min(...totals);
    const players = state.names.map((name, j) => {
      const pid = Array.isArray(state.playerIds) && state.playerIds[j] ? state.playerIds[j] : '';
      const rp = (pid && getRosterById(pid)) || getRosterByName(name);
      return {
        playerId: rp ? rp.id : (pid || undefined),
        name: (rp ? rp.name : name.trim()) || ('Player ' + (j + 1)),
        total: totals[j],
        lost: hi !== lo && totals[j] === hi,
        won: hi !== lo && totals[j] === lo
      };
    });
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
    const rosterById = new Map(playerRoster.map(p => [p.id, p]));
    const rosterByName = new Map(playerRoster.map(p => [p.name.toLowerCase(), p]));
    const deletedById = new Set(deletedPlayers.map(d => d.id));
    const map = new Map();

    for (const match of matches) {
      const matchMs = new Date(match.date).getTime() || 0;
      for (const p of match.players) {
        let key = '';
        let displayName = '';

        if (p.playerId) {
          if (deletedById.has(p.playerId)) continue;
          const rp = rosterById.get(p.playerId);
          if (rp) {
            key = 'id:' + rp.id;
            displayName = rp.name;
          } else {
            key = 'id:' + p.playerId;
            displayName = String(p.name || 'Player').trim() || 'Player';
          }
        } else {
          const canon = resolveCanonicalName(p.name);
          const rawLower = String(p.name || '').trim().toLowerCase();
          const canonLower = canon.toLowerCase();
          const rp = rosterByName.get(rawLower) || rosterByName.get(canonLower);
          if (rp) {
            key = 'id:' + rp.id;
            displayName = rp.name;
          } else {
            const isDeletedLegacy = deletedPlayers.some(
              d => (d.nameLower === rawLower || d.nameLower === canonLower) && (!d.deletedAt || matchMs <= d.deletedAt)
            );
            if (isDeletedLegacy) continue;
            key = 'legacy:' + canonLower;
            displayName = canon;
          }
        }

        if (!map.has(key)) {
          map.set(key, { name: displayName, losses: 0, wins: 0, games: 0, totalScore: 0 });
        }
        const entry = map.get(key);
        entry.name = displayName;
        entry.games += 1;
        entry.totalScore += Number(p.total) || 0;
        if (p.lost) entry.losses += 1;
        if (p.won) entry.wins += 1;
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
    liveTitle.innerHTML = `<i class="fa-solid fa-table-columns"></i> Meja Berjalan (${sessions.length})`;

    const liveBtns = document.createElement('div');
    liveBtns.className = 'session-actions';

    const addSlotBtn = document.createElement('button');
    addSlotBtn.className = 'session-btn on';
    addSlotBtn.innerHTML = '<i class="fa-solid fa-plus"></i> Meja Baru';
    addSlotBtn.onclick = () => {
      openNewTableModal();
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
          if (!deletedSessionIds.includes(sess.id)) {
            deletedSessionIds.push(sess.id);
            saveDeletedSessionIds();
          }
          sessions = sessions.filter(s => s.id !== sess.id);
          if (tablePrefs[sess.id]) {
            delete tablePrefs[sess.id];
            saveTablePrefs();
          }
          if (activeSessionId === sess.id) {
            activeSessionId = sessions[0].id;
            state = sessions[0].state;
            undoStack = [];
            r = 0; c = 0; active = false; fresh = true;
          }
          saveState();
          applyActiveTablePrefs();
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

  function openNewTableModal() {
    const usedIds = getUsedPlayerIdsInAllSessions();
    const hasFreePlayer = playerRoster.some(p => !usedIds.has(p.id));
    if (!hasFreePlayer) {
      closeSessionsModal();
      showToast('Semua pemain sudah dipakai di meja lain — tambah dulu di Daftar Pemain');
      openRosterModal();
      return;
    }
    const modal = $('newTableModal');
    const input = $('newTableName');
    if (!modal || !input) return;
    input.value = 'Meja ' + (sessions.length + 1);
    modal.hidden = false;
    setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  }

  function closeNewTableModal() {
    const modal = $('newTableModal');
    if (modal) modal.hidden = true;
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

  function buildLeaderboardSection(titleText, items, mode) {
    const col = document.createElement('div');
    col.className = 'leaderboard-col';
    const title = document.createElement('h3');
    title.className = 'section-title';
    title.textContent = titleText;
    col.append(title);

    const rankList = document.createElement('div');
    rankList.className = 'rank-list';
    const isWins = mode === 'wins';
    const values = items.map(x => (isWins ? x.wins : x.losses));
    const topVal = Math.max(...values);
    const minVal = Math.min(...values);

    items.forEach((item, idx) => {
      const val = isWins ? item.wins : item.losses;
      const row = document.createElement('div');
      row.className = 'rank-item';

      const left = document.createElement('div');
      left.className = 'rank-left';

      const pos = document.createElement('div');
      const posMod = val > 0 && val === topVal ? (isWins ? ' win' : ' top') : '';
      pos.className = 'rank-pos' + posMod;
      pos.textContent = String(idx + 1);

      const info = document.createElement('div');
      info.style.minWidth = '0';

      const nameEl = document.createElement('div');
      nameEl.className = 'rank-name';
      nameEl.textContent = item.name;

      const meta = document.createElement('div');
      meta.className = 'rank-meta';
      meta.textContent = `${item.games} game • ${item.totalScore} poin`;

      info.append(nameEl, meta);
      left.append(pos, info);

      const badges = document.createElement('div');
      badges.className = 'rank-badges';

      const badge = document.createElement('div');
      if (isWins) {
        const winClass = val === 0 ? 'zero' : (val === topVal ? 'top' : '');
        badge.className = 'win-badge' + (winClass ? ' ' + winClass : '');
        badge.textContent = `${val}x Menang`;
      } else {
        const lossClass = val === 0
          ? 'zero'
          : val === topVal
            ? 'top'
            : (items.length > 1 && val === minVal && minVal < topVal ? 'low' : '');
        badge.className = 'loss-badge' + (lossClass ? ' ' + lossClass : '');
        badge.textContent = `${val}x Kalah`;
      }

      badges.append(badge);
      row.append(left, badges);
      rankList.append(row);
    });
    col.append(rankList);
    return col;
  }

  let confirmDeleteMatchId = null;

  function deleteSingleMatch(matchId) {
    if (!matchId) return false;
    if (!deletedIds.includes(matchId)) {
      deletedIds.push(matchId);
      saveDeletedIds();
    }
    localHistory = localHistory.filter(m => m.id !== matchId);
    confirmDeleteMatchId = null;
    saveHistory(true);
    saveState();
    if (cloudMode === 'supabase' && SB) {
      SB.deleteMatch(matchId);
      pushRoomNow();
    }
    renderHistoryModal();
    showToast('1 riwayat pertandingan dihapus');
    return true;
  }

  function buildSeasonTopColumn(titleHtml, items, mode) {
    const col = document.createElement('div');
    col.className = 'season-col';

    const title = document.createElement('h4');
    title.className = 'season-col-title ' + (mode === 'wins' ? 'win' : 'loss');
    title.innerHTML = titleHtml;
    col.append(title);

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'season-empty';
      empty.textContent = 'Belum ada data';
      col.append(empty);
      return col;
    }

    const list = document.createElement('div');
    list.className = 'season-top-list';
    const isWins = mode === 'wins';
    items.slice(0, 3).forEach((item, idx) => {
      const val = isWins ? item.wins : item.losses;
      const row = document.createElement('div');
      row.className = 'season-top-item';

      const left = document.createElement('div');
      left.className = 'season-top-left';

      const num = document.createElement('span');
      num.className = 'season-rank-num' + (idx === 0 && val > 0 ? (isWins ? ' win' : ' loss') : '');
      num.textContent = String(idx + 1);

      const nameEl = document.createElement('span');
      nameEl.className = 'season-top-name';
      nameEl.textContent = item.name;
      nameEl.title = `${item.name} (${item.games} game • ${item.totalScore} poin)`;

      left.append(num, nameEl);

      const stat = document.createElement('span');
      stat.className = 'season-top-stat' + (val > 0 ? (isWins ? ' win' : ' loss') : '');
      stat.textContent = isWins ? `${val}x Menang` : `${val}x Kalah`;

      row.append(left, stat);
      list.append(row);
    });
    col.append(list);
    return col;
  }

  function buildSeasonSummaryGrid(summary) {
    const grid = document.createElement('div');
    grid.className = 'season-summary-grid';
    grid.append(
      buildSeasonTopColumn('<i class="fa-solid fa-crown"></i> 3 Pemenang Terbanyak', summary.topWinners || [], 'wins'),
      buildSeasonTopColumn('<i class="fa-solid fa-face-dizzy"></i> 3 Kalah Terbanyak', summary.topLosers || [], 'losses')
    );
    return grid;
  }

  function buildSeasonArchiveModalSection() {
    const summary = getSeasonSummary(SEASON_ID);
    const card = document.createElement('div');
    card.className = 'season-archive-card';

    const head = document.createElement('div');
    head.className = 'season-archive-head';

    const title = document.createElement('div');
    title.className = 'season-title';
    title.innerHTML = `<i class="fa-solid fa-trophy"></i> ${SEASON_LABEL}`;

    const actions = document.createElement('div');
    actions.className = 'season-archive-actions';

    const countBadge = document.createElement('span');
    countBadge.className = 'season-target';
    countBadge.textContent = `${summary.totalMatches} game terarsip`;

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'session-btn on';
    dlBtn.innerHTML = '<i class="fa-solid fa-download"></i> Backup JSON';
    dlBtn.onclick = () => downloadSeasonBackup(SEASON_ID);

    actions.append(countBadge, dlBtn);
    head.append(title, actions);
    card.append(head);

    if (summary.totalMatches > 0 && ((summary.topWinners && summary.topWinners.length) || (summary.topLosers && summary.topLosers.length))) {
      card.append(buildSeasonSummaryGrid(summary));
    } else {
      const empty = document.createElement('div');
      empty.className = 'season-empty';
      empty.textContent = `Belum ada data pertandingan pada periode ${SEASON_LABEL}.`;
      card.append(empty);
    }

    const note = document.createElement('p');
    note.className = 'season-backup-note';
    note.textContent = 'Riwayat lama telah dihapus dari UI aktif per 31 Des 2026 23:59 WIB, namun seluruh data tetap tersimpan sebagai backup.';
    card.append(note);

    return card;
  }

  function formatCountdownParts(diffMs) {
    const totalSec = Math.max(0, Math.ceil(diffMs / 1000));
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    const pad2 = n => String(n).padStart(2, '0');
    return {
      days: String(days),
      hours: pad2(hours),
      minutes: pad2(minutes),
      seconds: pad2(seconds)
    };
  }

  function renderSeasonWidget() {
    const el = $('seasonWidget');
    if (!el) return;
    const nowMs = Date.now();
    const ended = isSeasonEnded(nowMs);

    if (ended) {
      const wasRunning = lastSeasonEndedState === false;
      lastSeasonEndedState = true;
      checkSeasonRollover({ fromLiveTick: wasRunning });
      if (seasonTimer) {
        clearInterval(seasonTimer);
        seasonTimer = null;
      }

      const summary = getSeasonSummary(SEASON_ID);
      el.classList.add('ended');
      el.replaceChildren();

      const head = document.createElement('div');
      head.className = 'season-head';

      const title = document.createElement('div');
      title.className = 'season-title';
      title.innerHTML = `<i class="fa-solid fa-trophy"></i> ${SEASON_LABEL}`;

      const badge = document.createElement('span');
      badge.className = 'season-target';
      badge.textContent = summary.totalMatches > 0 ? `${summary.totalMatches} Game • Backup Aman` : 'Season Selesai';

      head.append(title, badge);
      el.append(head);

      if ((summary.topWinners && summary.topWinners.length) || (summary.topLosers && summary.topLosers.length)) {
        el.append(buildSeasonSummaryGrid(summary));
      } else {
        const empty = document.createElement('div');
        empty.className = 'season-empty';
        empty.textContent = `Belum ada data pertandingan ${SEASON_LABEL}.`;
        el.append(empty);
      }
      return;
    }

    lastSeasonEndedState = false;
    el.classList.remove('ended');
    const parts = formatCountdownParts(SEASON_END_MS - nowMs);
    const existingDays = $('cdDays');

    if (existingDays) {
      existingDays.textContent = parts.days;
      $('cdHours').textContent = parts.hours;
      $('cdMins').textContent = parts.minutes;
      $('cdSecs').textContent = parts.seconds;
      return;
    }

    el.replaceChildren();
    const head = document.createElement('div');
    head.className = 'season-head';

    const title = document.createElement('div');
    title.className = 'season-title';
    title.innerHTML = `<i class="fa-regular fa-clock"></i> Menuju Reset ${SEASON_LABEL}`;

    const target = document.createElement('span');
    target.className = 'season-target';
    target.textContent = '31 Des 2026 • 23:59 WIB';

    head.append(title, target);

    const grid = document.createElement('div');
    grid.className = 'countdown-grid';
    const units = [
      ['cdDays', parts.days, 'Hari'],
      ['cdHours', parts.hours, 'Jam'],
      ['cdMins', parts.minutes, 'Menit'],
      ['cdSecs', parts.seconds, 'Detik']
    ];
    units.forEach(([id, val, label]) => {
      const box = document.createElement('div');
      box.className = 'countdown-box';

      const valEl = document.createElement('div');
      valEl.className = 'countdown-val';
      valEl.id = id;
      valEl.textContent = val;

      const unitEl = document.createElement('div');
      unitEl.className = 'countdown-unit';
      unitEl.textContent = label;

      box.append(valEl, unitEl);
      grid.append(box);
    });

    el.append(head, grid);
  }

  function startSeasonCountdown() {
    renderSeasonWidget();
    if (seasonTimer) clearInterval(seasonTimer);
    if (!isSeasonEnded()) {
      seasonTimer = setInterval(renderSeasonWidget, 1000);
    }
  }

  function renderHistoryModal() {
    const body = $('modalBody');
    body.replaceChildren();
    confirmClear = false;
    confirmDeleteMatchId = null;
    if (isSeasonEnded()) checkSeasonRollover();
    const matches = getAllMatches();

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
        empty.textContent = isSeasonEnded()
          ? `Leaderboard History aktif sudah direset per 31 Des 2026 23:59 WIB. Data ${SEASON_LABEL} tetap tersimpan aman di backup.`
          : 'Belum ada riwayat tersimpan. Klik "Simpan Game Saat Ini" atau "Save & Reset Game Ini" setelah bermain.';
      } else {
        const activeLabel = (periodDefs.find(f => f.id === historyPeriod) || {}).label || '';
        empty.textContent = `Belum ada riwayat untuk periode "${activeLabel}".`;
      }
      body.append(empty);
      if (isSeasonEnded()) {
        body.append(buildSeasonArchiveModalSection());
      }
      return;
    }

    const winLeaderboard = [...leaderboard].sort((a, b) =>
      b.wins - a.wins ||
      a.totalScore - b.totalScore ||
      b.games - a.games ||
      a.name.localeCompare(b.name, 'id')
    );

    const grid = document.createElement('div');
    grid.className = 'leaderboard-grid';
    grid.append(
      buildLeaderboardSection('Kalah Terbanyak', leaderboard, 'losses'),
      buildLeaderboardSection('Menang Terbanyak', winLeaderboard, 'wins')
    );
    body.append(grid);

    const matchTitle = document.createElement('h3');
    matchTitle.className = 'section-title';
    matchTitle.textContent = `Riwayat Pertandingan (${filteredMatches.length})`;
    body.append(matchTitle);

    const matchList = document.createElement('div');
    matchList.className = 'match-list';
    filteredMatches.slice(0, 30).forEach(match => {
      const mEl = document.createElement('div');
      mEl.className = 'match-item';

      const mTop = document.createElement('div');
      mTop.className = 'match-top';

      const dateSpan = document.createElement('span');
      dateSpan.textContent = `${formatDate(match.date)} • ${match.roundsCount || 7} ronde`;

      mTop.append(dateSpan);

      const mScores = document.createElement('div');
      mScores.className = 'match-scores';
      const sortedPlayers = [...(match.players || [])].sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0));
      sortedPlayers.forEach(p => {
        const rp = p.playerId ? getRosterById(p.playerId) : null;
        const pName = rp ? rp.name : resolveCanonicalName(p.name);
        const chip = document.createElement('span');
        chip.className = 'score-chip' + (p.lost ? ' lost' : p.won ? ' won' : '');
        chip.textContent = `${pName}: ${p.total}`;
        mScores.append(chip);
      });

      mEl.append(mTop, mScores);
      matchList.append(mEl);
    });
    body.append(matchList);
    if (isSeasonEnded()) {
      body.append(buildSeasonArchiveModalSection());
    }
  }

  function openHistoryModal() {
    renderHistoryModal();
    $('historyModal').hidden = false;
  }

  function closeHistoryModal() {
    $('historyModal').hidden = true;
    confirmClear = false;
  }

  function isPlayerUsedInAnySession(player) {
    const targetId = typeof player === 'object' ? player.id : '';
    const targetName = (typeof player === 'object' ? player.name : String(player || '')).trim().toLowerCase();
    return sessions.some(s => {
      if (targetId && Array.isArray(s.state.playerIds) && s.state.playerIds.includes(targetId)) {
        return true;
      }
      return s.state.names.some(n => n.trim().toLowerCase() === targetName);
    });
  }

  function renamePlayer(playerId, newNameRaw) {
    const target = getRosterById(playerId);
    if (!target) return false;
    const oldClean = target.name;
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

    const conflict = playerRoster.some(p => p.id !== playerId && p.name.toLowerCase() === newLower);
    if (conflict) {
      showToast(`Nama "${newClean}" sudah ada di daftar!`);
      return false;
    }

    backfillMatchPlayerIds();

    target.name = newClean;
    const nowIso = new Date().toISOString();
    sessions.forEach(s => {
      ensureStatePlayerIds(s.state);
      let sessTouched = false;
      s.state.names = s.state.names.map((n, idx) => {
        if (s.state.playerIds[idx] === playerId && n !== newClean) {
          sessTouched = true;
          return newClean;
        }
        return n;
      });
      if (sessTouched) s.updatedAt = nowIso;
    });

    for (const k of Object.keys(nameAliases)) {
      if (k === oldLower || k === newLower || String(nameAliases[k]).toLowerCase() === oldLower) {
        delete nameAliases[k];
      }
    }

    const updatedMatches = [];
    localHistory = localHistory.map(match => {
      let touched = false;
      const nextPlayers = match.players.map(p => {
        if (p.playerId === playerId && p.name !== newClean) {
          touched = true;
          return { ...p, name: newClean };
        }
        return p;
      });
      if (touched) {
        const updated = { ...match, players: nextPlayers };
        updatedMatches.push(updated);
        return updated;
      }
      return match;
    });

    editingRosterKey = null;
    confirmDeleteRosterId = null;
    if (updatedMatches.length) {
      saveHistory(true);
      if (cloudMode === 'supabase' && SB) SB.upsertMatches(updatedMatches);
    }
    saveState();
    render();
    renderRosterModal();
    if (!$('historyModal').hidden) renderHistoryModal();
    if (!$('sessionsModal').hidden) renderSessionsModal();
    showToast(`Nama "${oldClean}" diubah jadi "${newClean}"`);
    return true;
  }

  function deletePlayer(playerId) {
    const target = getRosterById(playerId);
    if (!target || playerRoster.length <= 1 || isPlayerUsedInAnySession(target)) return false;

    backfillMatchPlayerIds();

    const targetLower = target.name.toLowerCase();
    playerRoster = playerRoster.filter(p => p.id !== target.id);
    deletedPlayers.push({
      id: target.id,
      nameLower: targetLower,
      deletedAt: Date.now()
    });
    deletedPlayers = deletedPlayers.slice(-500);
    saveDeletedPlayers();

    for (const k of Object.keys(nameAliases)) {
      if (k === targetLower || String(nameAliases[k]).toLowerCase() === targetLower) {
        delete nameAliases[k];
      }
    }

    const updatedMatches = [];
    const deletedMatchIds = [];
    const nextHistory = [];
    for (const match of localHistory) {
      let touched = false;
      const remainingPlayers = match.players.filter(p => {
        const matchById = p.playerId && p.playerId === target.id;
        const matchLegacy = !p.playerId && resolveCanonicalName(p.name).toLowerCase() === targetLower;
        if (matchById || matchLegacy) {
          touched = true;
          return false;
        }
        return true;
      });
      if (!touched) {
        nextHistory.push(match);
      } else if (remainingPlayers.length > 0) {
        const updatedMatch = { ...match, players: remainingPlayers };
        nextHistory.push(updatedMatch);
        updatedMatches.push(updatedMatch);
      } else {
        deletedMatchIds.push(match.id);
        if (!deletedIds.includes(match.id)) deletedIds.push(match.id);
      }
    }

    localHistory = nextHistory;
    if (deletedMatchIds.length) saveDeletedIds();
    saveHistory(true);
    if (cloudMode === 'supabase' && SB) {
      if (updatedMatches.length) SB.upsertMatches(updatedMatches);
      deletedMatchIds.forEach(id => SB.deleteMatch(id));
    }

    clearTimeout(confirmDeleteTimer);
    confirmDeleteRosterId = null;
    editingRosterKey = null;
    saveState();
    render();
    renderRosterModal();
    if (!$('historyModal').hidden) renderHistoryModal();
    showToast(`"${target.name}" & riwayat kalahnya dihapus`);
    return true;
  }

  function renderRosterModal() {
    const list = $('rosterList');
    list.replaceChildren();
    ensureStatePlayerIds(state);
    const activeBoardIds = new Set(state.playerIds || []);
    const getRosterRank = p => {
      if (activeBoardIds.has(p.id)) return 2;
      if (isPlayerUsedInAnySession(p)) return 1;
      return 0;
    };
    const sortedRoster = [...playerRoster].sort((a, b) => getRosterRank(b) - getRosterRank(a));
    sortedRoster.forEach(player => {
      const item = document.createElement('div');
      item.className = 'roster-item';

      if (editingRosterKey === player.id) {
        const editInput = document.createElement('input');
        editInput.className = 'roster-edit-input';
        editInput.type = 'text';
        editInput.maxLength = 30;
        editInput.value = player.name;
        editInput.setAttribute('aria-label', 'Edit nama ' + player.name);

        const acts = document.createElement('div');
        acts.className = 'roster-actions';

        const saveBtn = document.createElement('button');
        saveBtn.className = 'session-btn on';
        saveBtn.textContent = 'Simpan';
        saveBtn.onclick = () => renamePlayer(player.id, editInput.value);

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
            renamePlayer(player.id, editInput.value);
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
      nameEl.textContent = player.name;
      left.append(nameEl);

      if (isPlayerUsedInAnySession(player)) {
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
        confirmDeleteRosterId = null;
        clearTimeout(confirmDeleteTimer);
        editingRosterKey = player.id;
        renderRosterModal();
      };
      acts.append(editBtn);

      if (!isPlayerUsedInAnySession(player) && playerRoster.length > 1) {
        const isConfirming = confirmDeleteRosterId === player.id;
        const delBtn = document.createElement('button');
        delBtn.className = 'match-del' + (isConfirming ? ' confirm' : '');
        delBtn.textContent = isConfirming ? 'Yakin Hapus?' : 'Hapus';
        delBtn.title = 'Hapus pemain beserta seluruh riwayat kalahnya';
        delBtn.onclick = () => {
          if (confirmDeleteRosterId !== player.id) {
            confirmDeleteRosterId = player.id;
            clearTimeout(confirmDeleteTimer);
            confirmDeleteTimer = setTimeout(() => {
              if (confirmDeleteRosterId === player.id) {
                confirmDeleteRosterId = null;
                if (!$('rosterModal').hidden) renderRosterModal();
              }
            }, 3500);
            renderRosterModal();
            return;
          }
          deletePlayer(player.id);
        };
        acts.append(delBtn);
      }

      item.append(left, acts);
      list.append(item);
    });
  }

  function openRosterModal() {
    editingRosterKey = null;
    confirmDeleteRosterId = null;
    clearTimeout(confirmDeleteTimer);
    renderRosterModal();
    $('rosterModal').hidden = false;
  }

  function closeRosterModal() {
    editingRosterKey = null;
    confirmDeleteRosterId = null;
    clearTimeout(confirmDeleteTimer);
    $('rosterModal').hidden = true;
  }

  function addNextRosterPlayer() {
    ensureStatePlayerIds(state);
    const usedIds = getUsedPlayerIdsInAllSessions();
    const nextPlayer = playerRoster.find(p => !usedIds.has(p.id));
    if (!nextPlayer) {
      showToast('Semua pemain sudah dipakai — tambah dulu di Daftar Pemain');
      openRosterModal();
      return false;
    }
    remember();
    state.names.push(nextPlayer.name);
    state.playerIds.push(nextPlayer.id);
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
    closeDockMenus();
    openPickerCol = colIdx;
    picker.replaceChildren();

    const head = document.createElement('div');
    head.className = 'player-picker-head';
    head.textContent = 'Pilih Pemain';
    picker.append(head);

    ensureStatePlayerIds(state);
    const usedByOthers = new Set();
    const takenInOtherTable = new Map();
    sessions.forEach(sess => {
      ensureStatePlayerIds(sess.state);
      (sess.state.playerIds || []).forEach((pid, idx) => {
        if (sess.id === activeSessionId && idx === colIdx) return;
        if (pid) {
          usedByOthers.add(pid);
          if (sess.id !== activeSessionId && !takenInOtherTable.has(pid)) {
            takenInOtherTable.set(pid, sess.title);
          }
        }
      });
    });
    const currentId = (state.playerIds && state.playerIds[colIdx]) || '';

    const getPickerRank = p => {
      if (p.id === currentId) return 2;
      if (usedByOthers.has(p.id)) return 1;
      return 0;
    };
    const sortedPickerRoster = [...playerRoster].sort((a, b) => getPickerRank(b) - getPickerRank(a));

    sortedPickerRoster.forEach(rPlayer => {
      const isCurrent = rPlayer.id === currentId;
      const isTaken = !isCurrent && usedByOthers.has(rPlayer.id);

      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'player-pick-opt' + (isCurrent ? ' current' : '');
      opt.setAttribute('role', 'option');
      opt.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
      opt.disabled = isTaken;

      const label = document.createElement('span');
      label.className = 'pick-name';
      label.textContent = rPlayer.name;
      opt.append(label);

      if (isCurrent) {
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-check';
        opt.append(icon);
      } else if (isTaken) {
        const tag = document.createElement('span');
        tag.className = 'pick-tag';
        tag.textContent = 'Dipakai';
        if (takenInOtherTable.has(rPlayer.id)) {
          opt.title = 'Sudah dipakai di ' + takenInOtherTable.get(rPlayer.id);
        }
        opt.append(tag);
      }

      opt.onclick = () => {
        if (isTaken) return;
        if (!isCurrent) {
          remember();
          state.names[colIdx] = rPlayer.name;
          state.playerIds[colIdx] = rPlayer.id;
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
    const activeSess = getActiveSession();
    const tableLabel = $('activeTableName');
    if (tableLabel) tableLabel.textContent = activeSess.title;
    const b = $('board');
    b.replaceChildren();
    b.classList.toggle('many', state.names.length > 5);
    b.style.setProperty('--cols', String(state.names.length));
    b.style.gridTemplateColumns = state.names.length <= 5
      ? `repeat(${state.names.length},minmax(0,1fr))`
      : `repeat(${state.names.length},minmax(88px,1fr))`;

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

  const CRY_EMOJI_SVG = '<svg class="total-svg total-cry-svg" viewBox="0 0 36 36" aria-hidden="true">' +
    '<circle cx="18" cy="18" r="16" fill="#ffd43b" stroke="#f08c00" stroke-width="1.5"/>' +
    '<path d="M9.5 11.5c1.8-.9 3.6-.8 5 .2M26.5 11.5c-1.8-.9-3.6-.8-5 .2" stroke="#5c3400" stroke-width="1.8" stroke-linecap="round" fill="none"/>' +
    '<path d="M9.5 15.5c1.6-1.5 3.6-1.5 5 0M21.5 15.5c1.6-1.5 3.6-1.5 5 0" stroke="#4a2800" stroke-width="2" stroke-linecap="round" fill="none"/>' +
    '<path class="total-cry-tear-l" d="M10.3 17.2h3.6v9.2c0 1-.8 1.8-1.8 1.8s-1.8-.8-1.8-1.8z" fill="#38bdf8"/>' +
    '<path class="total-cry-tear-r" d="M22.1 17.2h3.6v9.2c0 1-.8 1.8-1.8 1.8s-1.8-.8-1.8-1.8z" fill="#38bdf8"/>' +
    '<ellipse cx="18" cy="24.8" rx="4.2" ry="4.8" fill="#5c2608"/>' +
    '<ellipse cx="18" cy="27.2" rx="2.6" ry="1.8" fill="#fb7185"/>' +
    '</svg>';

  const ZANY_EMOJI_SVG = '<svg class="total-svg total-zany-svg" viewBox="0 0 36 36" aria-hidden="true">' +
    '<circle cx="18" cy="18" r="16" fill="#ffd43b" stroke="#f08c00" stroke-width="1.5"/>' +
    '<circle cx="12.5" cy="13.5" r="4.6" fill="#ffffff" stroke="#d97706" stroke-width=".9"/>' +
    '<circle cx="24" cy="14.5" r="3.4" fill="#ffffff" stroke="#d97706" stroke-width=".9"/>' +
    '<circle cx="13.8" cy="12.6" r="1.8" fill="#3b2308"/>' +
    '<circle cx="22.8" cy="15.2" r="1.5" fill="#3b2308"/>' +
    '<path d="M9.5 20.5c5.5 1.8 11.5 1.8 17 0 0 5.8-3.8 9.8-8.5 9.8s-8.5-4-8.5-9.8z" fill="#5c2608"/>' +
    '<path d="M10.8 21c4.8 1.2 9.6 1.2 14.4 0-.7 1.4-2.2 2-7.2 2s-6.5-.6-7.2-2z" fill="#ffffff"/>' +
    '<path d="M14.2 25.5c2.2 1 5.4 1 7.6 0l.4 5.2c.1 2.2-1.7 3.8-4.2 3.8s-4.3-1.6-4.2-3.8z" fill="#fb7185" stroke="#e11d48" stroke-width="1"/>' +
    '<path d="M18 26.2v6" stroke="#e11d48" stroke-width="1.1" stroke-linecap="round"/>' +
    '</svg>';

  function updateTotals() {
    const totals = getTotals();
    const hi = Math.max(...totals), lo = Math.min(...totals);
    document.querySelectorAll('.total').forEach((el, j) => {
      const isHigh = hi !== lo && totals[j] === hi;
      const isLow = hi !== lo && totals[j] === lo;
      el.classList.toggle('high', isHigh);
      el.classList.toggle('low', isLow);

      const numSpan = document.createElement('span');
      numSpan.className = 'total-num';
      numSpan.textContent = String(totals[j]);

      if (emojiEnabled && (isHigh || isLow)) {
        const fx = document.createElement('span');
        fx.className = 'total-fx';
        fx.innerHTML = isHigh ? CRY_EMOJI_SVG : ZANY_EMOJI_SVG;
        el.replaceChildren(numSpan, fx);
      } else {
        el.replaceChildren(numSpan);
      }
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
        ensureStatePlayerIds(state);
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
    if (Array.isArray(state.playerIds) && state.playerIds.length > state.names.length) {
      state.playerIds.pop();
    }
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
    if (open) {
      closePlayerPicker();
      closeDockMenus();
    }
    $('menu').hidden = !open;
    $('menuButton').setAttribute('aria-expanded', open);
  }

  function applyTheme(themeId, persist) {
    const found = THEMES.find(t => t.id === themeId) || THEMES[0];
    currentTheme = found.id;
    if (document.documentElement) {
      if (currentTheme === 'default') document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme', currentTheme);
    }
    const metaTheme = document.querySelector && document.querySelector('meta[name="theme-color"]');
    if (metaTheme && metaTheme.setAttribute) metaTheme.setAttribute('content', found.meta);
    const lbl = $('themeBtnLabel');
    if (lbl) lbl.textContent = found.id === 'default' ? 'Tema' : found.name;
    if (persist) {
      setActiveTablePref({ theme: currentTheme });
    }
  }

  function applyLayout(layoutId, persist) {
    const found = LAYOUTS.find(l => l.id === layoutId) || LAYOUTS[0];
    currentLayout = found.id;
    if (document.body) {
      if (currentLayout === 'default') document.body.removeAttribute('data-layout');
      else document.body.setAttribute('data-layout', currentLayout);
    }
    const lbl = $('layoutBtnLabel');
    if (lbl) lbl.textContent = found.id === 'default' ? 'Layout' : 'Bawah';
    if (persist) {
      setActiveTablePref({ layout: currentLayout });
    }
  }

  function closeDockMenus() {
    const lm = $('layoutMenu');
    const tm = $('themeMenu');
    const lb = $('layoutBtn');
    const tb = $('themeBtn');
    if (lm) lm.hidden = true;
    if (tm) tm.hidden = true;
    if (lb) lb.setAttribute('aria-expanded', 'false');
    if (tb) tb.setAttribute('aria-expanded', 'false');
  }

  function renderDockMenu(menuEl, btnEl, headText, items, activeId, onPick, isTheme) {
    if (!menuEl || !btnEl) return;
    const willOpen = menuEl.hidden;
    closeDockMenus();
    closePlayerPicker();
    toggleMenu(false);
    if (!willOpen) return;

    menuEl.replaceChildren();
    const head = document.createElement('div');
    head.className = 'dock-menu-head';
    head.textContent = headText;
    menuEl.append(head);

    items.forEach(item => {
      const isActive = item.id === activeId;
      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'dock-opt' + (isActive ? ' active' : '');
      opt.setAttribute('role', 'menuitemradio');
      opt.setAttribute('aria-checked', isActive ? 'true' : 'false');

      const main = document.createElement('span');
      main.className = 'dock-opt-main';

      if (isTheme && item.swatch) {
        const dot = document.createElement('span');
        dot.className = 'theme-swatch';
        dot.style.background = item.swatch;
        main.append(dot);
      }

      const txt = document.createElement('span');
      txt.className = 'dock-opt-text';
      const title = document.createElement('span');
      title.textContent = item.name;
      const sub = document.createElement('span');
      sub.className = 'dock-opt-sub';
      sub.textContent = item.sub;
      txt.append(title, sub);
      main.append(txt);

      opt.append(main);
      if (isActive) {
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-check';
        opt.append(icon);
      }
      opt.onclick = () => {
        onPick(item);
        closeDockMenus();
      };
      menuEl.append(opt);
    });

    menuEl.hidden = false;
    btnEl.setAttribute('aria-expanded', 'true');
  }

  function applyEmojiUi(persist) {
    const btn = $('emojiBtn');
    const lbl = $('emojiBtnLabel');
    if (btn) {
      btn.classList.toggle('on', emojiEnabled);
      btn.setAttribute('aria-pressed', emojiEnabled ? 'true' : 'false');
    }
    if (lbl) lbl.textContent = emojiEnabled ? 'Emoji: ON' : 'Emoji: OFF';
    if (persist) {
      setActiveTablePref({ emoji: emojiEnabled });
    }
    updateTotals();
  }

  if ($('emojiBtn')) {
    $('emojiBtn').onclick = e => {
      e.stopPropagation();
      closeDockMenus();
      emojiEnabled = !emojiEnabled;
      applyEmojiUi(true);
      showToast(emojiEnabled ? 'Emoji skor diaktifkan' : 'Emoji skor dimatikan');
    };
  }

  if ($('themeBtn')) {
    $('themeBtn').onclick = e => {
      e.stopPropagation();
      renderDockMenu(
        $('themeMenu'),
        $('themeBtn'),
        'Pilih Tema (5)',
        THEMES,
        currentTheme,
        item => {
          applyTheme(item.id, true);
          showToast(`Tema: ${item.name}`);
        },
        true
      );
    };
  }

  if ($('layoutBtn')) {
    $('layoutBtn').onclick = e => {
      e.stopPropagation();
      renderDockMenu(
        $('layoutMenu'),
        $('layoutBtn'),
        'Posisi Kontrol',
        LAYOUTS,
        currentLayout,
        item => {
          applyLayout(item.id, true);
          showToast(`Layout: ${item.name}`);
        },
        false
      );
    };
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
      openSaveResetModal();
    }
  };

  function openSaveResetModal() {
    const modal = $('saveResetModal');
    if (!modal) return;
    const sess = getActiveSession();
    const desc = $('saveResetDesc');
    if (desc) {
      desc.textContent = `${sess.title}: pilih Save untuk menyimpan skor ke Leaderboard History, atau Reset untuk mengembalikan semua angka skor di meja ini ke 0 (meja dan pemain tetap ada).`;
    }
    const emptyScore = !hasAnyScore();
    if ($('confirmSaveOnlyBtn')) $('confirmSaveOnlyBtn').disabled = emptyScore;
    if ($('confirmSaveResetBtn')) $('confirmSaveResetBtn').disabled = emptyScore;
    modal.hidden = false;
  }

  function closeSaveResetModal() {
    const modal = $('saveResetModal');
    if (modal) modal.hidden = true;
  }

  function resetCurrentBoardScores() {
    remember();
    state.rounds = state.rounds.map(row => row.map(() => 0));
    r = 0; c = 0;
    fresh = true;
    saveState();
    render();
    highlight();
  }

  if ($('closeSaveResetModal')) $('closeSaveResetModal').onclick = closeSaveResetModal;
  if ($('cancelSaveResetBtn')) $('cancelSaveResetBtn').onclick = closeSaveResetModal;
  if ($('saveResetModal')) {
    $('saveResetModal').onclick = e => {
      if (e.target === $('saveResetModal')) closeSaveResetModal();
    };
  }
  if ($('confirmSaveOnlyBtn')) {
    $('confirmSaveOnlyBtn').onclick = () => {
      if (autoSound) triggerSound(false);
      const saved = recordCurrentGame();
      closeSaveResetModal();
      if (saved && !autoSound) {
        showToast('Skor game saat ini disimpan ke Leaderboard History');
      }
    };
  }
  if ($('confirmResetOnlyBtn')) {
    $('confirmResetOnlyBtn').onclick = () => {
      resetCurrentBoardScores();
      closeSaveResetModal();
      showToast('Semua angka skor di meja ini direset ke 0');
    };
  }
  if ($('confirmSaveResetBtn')) {
    $('confirmSaveResetBtn').onclick = () => {
      if (autoSound) triggerSound(false);
      const saved = recordCurrentGame();
      resetCurrentBoardScores();
      closeSaveResetModal();
      if (!autoSound || !saved) {
        showToast(saved ? 'Skor disimpan ke Leaderboard History & angka direset ke 0' : 'Semua angka skor di meja ini direset ke 0');
      }
    };
  }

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

  if ($('activeTableBtn')) {
    $('activeTableBtn').onclick = () => {
      toggleMenu(false);
      openSessionsModal();
    };
  }
  if ($('closeNewTableModal')) $('closeNewTableModal').onclick = closeNewTableModal;
  if ($('cancelNewTableBtn')) $('cancelNewTableBtn').onclick = closeNewTableModal;
  if ($('newTableModal')) {
    $('newTableModal').onclick = e => {
      if (e.target === $('newTableModal')) closeNewTableModal();
    };
  }
  if ($('newTableForm')) {
    $('newTableForm').onsubmit = e => {
      e.preventDefault();
      const input = $('newTableName');
      const title = String(input ? input.value : '').trim().slice(0, 30);
      if (!title) {
        showToast('Ketik judul meja dulu');
        if (input) input.focus();
        return;
      }
      const created = createNewSession(title);
      if (!created) return;
      closeNewTableModal();
      closeSessionsModal();
      showToast(`${created.title} dibuka (meja sebelumnya tetap aman)`);
    };
  }

  $('rosterForm').onsubmit = e => {
    e.preventDefault();
    const input = $('newRosterName');
    const clean = input.value.trim().slice(0, 30);
    if (!clean) {
      showToast('Ketik nama pemain dulu');
      return;
    }
    const cleanLower = clean.toLowerCase();
    if (playerRoster.some(p => p.name.toLowerCase() === cleanLower)) {
      showToast(`Nama "${clean}" sudah ada di daftar!`);
      return;
    }
    delete nameAliases[cleanLower];
    const newId = makeNewPlayerId();
    playerRoster.push({ id: newId, name: clean });
    input.value = '';
    saveState();
    render();
    renderRosterModal();
    showToast(`Pemain "${clean}" ditambahkan`);
  };

  $('scroll').addEventListener('scroll', closePlayerPicker, { passive: true });
  window.addEventListener('resize', closePlayerPicker);

  document.addEventListener('click', e => {
    if (!e.target.closest('header')) toggleMenu(false);
    if (!e.target.closest('#playerPicker,.name')) closePlayerPicker();
    if (!e.target.closest('#bottomDock')) closeDockMenus();
    if (!e.target.closest('.cell,#keys,#micButton,#bottomDock') && $('historyModal').hidden && $('rosterModal').hidden && $('sessionsModal').hidden && (!$('newTableModal') || $('newTableModal').hidden) && (!$('saveResetModal') || $('saveResetModal').hidden) && $('playerPicker').hidden) {
      active = false;
      fresh = true;
      highlight();
      if (document.activeElement?.classList.contains('cell')) document.activeElement.blur();
    }
  });

  document.addEventListener('keydown', e => {
    if ((($('themeMenu') && !$('themeMenu').hidden) || ($('layoutMenu') && !$('layoutMenu').hidden)) && e.key === 'Escape') {
      closeDockMenus();
      return;
    }
    if (!$('playerPicker').hidden) {
      if (e.key === 'Escape') closePlayerPicker();
      return;
    }
    if ($('saveResetModal') && !$('saveResetModal').hidden) {
      if (e.key === 'Escape') closeSaveResetModal();
      return;
    }
    if ($('newTableModal') && !$('newTableModal').hidden) {
      if (e.key === 'Escape') closeNewTableModal();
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
      renderSeasonWidget();
      pullSupabaseSync(false);
      if (voiceEnabled && Voice && !Voice.isListening()) startVoiceStandby(true);
    }
  });
  window.addEventListener('focus', () => {
    renderSeasonWidget();
    pullSupabaseSync(false);
  });

  const appBootAt = Date.now();
  let appLoaderDone = false;

  function hideAppLoader() {
    if (appLoaderDone) return;
    appLoaderDone = true;
    const loader = $('appLoader');
    if (!loader) return;
    const elapsed = Date.now() - appBootAt;
    const waitMs = Math.max(0, 2200 - elapsed);
    setTimeout(() => {
      loader.classList.add('hide');
      setTimeout(() => {
        loader.hidden = true;
      }, 340);
    }, waitMs);
  }

  setTimeout(hideAppLoader, 3500);

  applyActiveTablePrefs();
  updateAutoSoundLabel();
  updateVoiceUi();
  updateCloudMenuLabel();
  render();
  startSeasonCountdown();
  initStorageAndSync();
})();

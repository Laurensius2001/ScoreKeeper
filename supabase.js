(() => {
  'use strict';

  const SUPABASE_URL = 'https://ukhctdamrvdmmjmlvqvn.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_G_OzQKmSk88X3eYgu0jlpQ_3w8y2C4u';
  const ROOM_ID = 'c211';

  let sbClient = null;
  let sbChannel = null;

  function headers(extra) {
    return Object.assign({
      apikey: SUPABASE_KEY,
      'Content-Type': 'application/json'
    }, extra || {});
  }

  function mapMatchRow(row) {
    if (!row || row.id == null) return null;
    return {
      id: String(row.id),
      date: String(row.played_at || row.created_at || new Date().toISOString()),
      roundsCount: Number(row.rounds_count) || 7,
      players: Array.isArray(row.players) ? row.players : []
    };
  }

  async function fetchAll() {
    if (typeof fetch !== 'function') return { ok: false, missingTable: false };
    try {
      const [rRes, mRes] = await Promise.all([
        fetch(`${SUPABASE_URL}/rest/v1/scorekeeper_rooms?room=eq.${ROOM_ID}&select=*&limit=1`, {
          headers: headers(),
          cache: 'no-store'
        }),
        fetch(`${SUPABASE_URL}/rest/v1/scorekeeper_matches?room=eq.${ROOM_ID}&select=*&order=played_at.desc`, {
          headers: headers(),
          cache: 'no-store'
        })
      ]);
      if (rRes.status === 404 || mRes.status === 404) {
        return { ok: false, missingTable: true };
      }
      if (!rRes.ok || !mRes.ok) {
        return { ok: false, missingTable: false };
      }
      const roomRows = await rRes.json();
      const matchRows = await mRes.json();
      return {
        ok: true,
        missingTable: false,
        room: Array.isArray(roomRows) && roomRows[0] ? roomRows[0] : null,
        matches: (Array.isArray(matchRows) ? matchRows : []).map(mapMatchRow).filter(Boolean)
      };
    } catch (e) {
      return { ok: false, missingTable: false };
    }
  }

  function pushRoom(activeSessionId, sessions, sessionsUpdatedAt) {
    if (typeof fetch !== 'function') return Promise.resolve(false);
    const payload = {
      room: ROOM_ID,
      active_session_id: activeSessionId,
      sessions,
      sessions_updated_at: sessionsUpdatedAt,
      updated_at: new Date().toISOString()
    };
    return fetch(`${SUPABASE_URL}/rest/v1/scorekeeper_rooms?on_conflict=room`, {
      method: 'POST',
      headers: headers({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(payload)
    })
      .then(res => res.ok)
      .catch(() => false);
  }

  function upsertMatches(matches) {
    if (typeof fetch !== 'function' || !Array.isArray(matches) || !matches.length) {
      return Promise.resolve(true);
    }
    const rows = matches.map(m => ({
      id: String(m.id),
      room: ROOM_ID,
      played_at: m.date,
      rounds_count: Number(m.roundsCount) || 7,
      players: Array.isArray(m.players) ? m.players : []
    }));
    return fetch(`${SUPABASE_URL}/rest/v1/scorekeeper_matches?on_conflict=id`, {
      method: 'POST',
      headers: headers({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(rows)
    })
      .then(res => res.ok)
      .catch(() => false);
  }

  function deleteMatch(id) {
    if (typeof fetch !== 'function') return Promise.resolve(false);
    return fetch(`${SUPABASE_URL}/rest/v1/scorekeeper_matches?id=eq.${encodeURIComponent(id)}&room=eq.${ROOM_ID}`, {
      method: 'DELETE',
      headers: headers()
    })
      .then(res => res.ok)
      .catch(() => false);
  }

  function clearAllMatches() {
    if (typeof fetch !== 'function') return Promise.resolve(false);
    return fetch(`${SUPABASE_URL}/rest/v1/scorekeeper_matches?room=eq.${ROOM_ID}`, {
      method: 'DELETE',
      headers: headers()
    })
      .then(res => res.ok)
      .catch(() => false);
  }

  function subscribeRealtime(handlers) {
    if (sbChannel || !window.supabase || typeof window.supabase.createClient !== 'function') return;
    try {
      sbClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
      sbChannel = sbClient
        .channel('c211-realtime')
        .on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'scorekeeper_rooms',
          filter: `room=eq.${ROOM_ID}`
        }, payload => {
          if (payload?.new && handlers?.onRoom) handlers.onRoom(payload.new);
        })
        .on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'scorekeeper_matches',
          filter: `room=eq.${ROOM_ID}`
        }, payload => {
          if (payload.eventType === 'DELETE' && payload.old?.id) {
            if (handlers?.onMatchDelete) handlers.onMatchDelete(String(payload.old.id));
            return;
          }
          const mapped = mapMatchRow(payload?.new);
          if (mapped && handlers?.onMatchUpsert) handlers.onMatchUpsert(mapped);
        })
        .subscribe();
    } catch (e) {}
  }

  window.SKSupabase = {
    fetchAll,
    pushRoom,
    upsertMatches,
    deleteMatch,
    clearAllMatches,
    subscribeRealtime
  };
})();

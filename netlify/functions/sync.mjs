import { getStore } from '@netlify/blobs';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function mergeHistory(existing = [], incoming = [], deletedIds = []) {
  const deleted = new Set((deletedIds || []).map(String));
  const map = new Map();
  for (const item of existing) {
    if (item && item.id != null && !deleted.has(String(item.id))) {
      map.set(String(item.id), item);
    }
  }
  for (const item of incoming) {
    if (item && item.id != null && !deleted.has(String(item.id))) {
      map.set(String(item.id), item);
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );
}

export default async (req) => {
  const url = new URL(req.url);
  const rawRoom = url.searchParams.get('room') || 'c211';
  const room = rawRoom.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32) || 'c211';
  const store = getStore('c211-scorekeeper');

  try {
    if (req.method === 'GET') {
      const data = await store.get(room, { type: 'json', consistency: 'strong' });
      return json({ ok: true, data: data || null });
    }

    if (req.method === 'POST' || req.method === 'PUT') {
      const incoming = await req.json();
      if (!incoming || typeof incoming !== 'object') {
        return json({ ok: false, error: 'Invalid JSON body' }, 400);
      }

      const existing = (await store.get(room, { type: 'json', consistency: 'strong' })) || null;

      if (incoming.replaceAll === true) {
        const clean = {
          updatedAt: Number(incoming.updatedAt) || Date.now(),
          sessionsUpdatedAt: Number(incoming.sessionsUpdatedAt) || Date.now(),
          activeSessionId: incoming.activeSessionId || null,
          sessions: Array.isArray(incoming.sessions) ? incoming.sessions : [],
          localHistory: Array.isArray(incoming.localHistory) ? incoming.localHistory : [],
          deletedIds: Array.isArray(incoming.deletedIds) ? incoming.deletedIds : [],
          hiddenDefaultIds: Array.isArray(incoming.hiddenDefaultIds) ? incoming.hiddenDefaultIds : []
        };
        await store.setJSON(room, clean);
        return json({ ok: true, data: clean });
      }

      const deletedSet = new Set([
        ...(existing?.deletedIds || []),
        ...(incoming.deletedIds || [])
      ].map(String));

      const hiddenSet = new Set([
        ...(existing?.hiddenDefaultIds || []),
        ...(incoming.hiddenDefaultIds || [])
      ].map(String));

      const incomingSessTs = Number(incoming.sessionsUpdatedAt) || 0;
      const existingSessTs = Number(existing?.sessionsUpdatedAt) || 0;
      const useIncomingSessions =
        !existing ||
        !Array.isArray(existing.sessions) ||
        !existing.sessions.length ||
        incomingSessTs >= existingSessTs;

      const merged = {
        updatedAt: Math.max(Number(incoming.updatedAt) || 0, Number(existing?.updatedAt) || 0, Date.now()),
        sessionsUpdatedAt: useIncomingSessions ? (incomingSessTs || Date.now()) : existingSessTs,
        activeSessionId: useIncomingSessions ? incoming.activeSessionId : existing.activeSessionId,
        sessions: useIncomingSessions
          ? (Array.isArray(incoming.sessions) ? incoming.sessions : existing?.sessions || [])
          : existing.sessions,
        localHistory: mergeHistory(existing?.localHistory, incoming.localHistory, Array.from(deletedSet)),
        deletedIds: Array.from(deletedSet).slice(-500),
        hiddenDefaultIds: Array.from(hiddenSet).slice(-500)
      };

      await store.setJSON(room, merged);
      return json({ ok: true, data: merged });
    }

    return json({ ok: false, error: 'Method not allowed' }, 405);
  } catch (err) {
    return json({ ok: false, error: err?.message || 'Sync error' }, 500);
  }
};

import crypto from 'node:crypto';
import {
  appendCapped,
  createConfessionStore,
  normalizeConfessionTag,
  sanitizeText,
} from './lib/matchmaker.js';
import {
  createModerationStore,
  normalizeBanClientId,
  normalizeReportReason,
} from './lib/moderation.js';

const VALID_NOTICE_TYPES = new Set(['info', 'warning', 'urgent']);
const VALID_DISPLAY_MODES = new Set(['banner', 'popup']);
const MAX_NOTICES = 50;

function normalizeNoticeType(value) {
  return typeof value === 'string' && VALID_NOTICE_TYPES.has(value) ? value : 'info';
}

function normalizeDisplayMode(value) {
  return typeof value === 'string' && VALID_DISPLAY_MODES.has(value) ? value : 'banner';
}

function computeNoticeStatus(notice, now = Date.now()) {
  if (!notice.isActive) return 'ended';
  if (notice.expiresAtMs && notice.expiresAtMs <= now) return 'expired';
  return 'live';
}

function mapNoticeRecord(raw, now = Date.now()) {
  const createdAtMs = raw.created_at
    ? new Date(raw.created_at).getTime()
    : typeof raw.createdAt === 'number'
      ? raw.createdAt
      : now;
  const expiresAtMs = raw.expires_at
    ? new Date(raw.expires_at).getTime()
    : typeof raw.expiresAt === 'number'
      ? raw.expiresAt
      : raw.expiresAt
        ? new Date(raw.expiresAt).getTime()
        : null;
  const validExpires = expiresAtMs && Number.isFinite(expiresAtMs) ? expiresAtMs : null;
  const isActive = raw.is_active !== undefined ? Boolean(raw.is_active) : Boolean(raw.isActive);
  const title = raw.title ? sanitizeText(String(raw.title), 60) : null;
  const safeCreatedAt = Number.isFinite(createdAtMs) ? createdAtMs : now;
  const mode = normalizeDisplayMode(raw.display_mode || raw.displayMode);

  const record = {
    id: String(raw.id),
    title: title || null,
    message: sanitizeText(String(raw.message || ''), 280),
    type: normalizeNoticeType(raw.type),
    displayMode: mode,
    display_mode: mode,
    isActive,
    is_active: isActive,
    expiresAt: validExpires ? new Date(validExpires).toISOString() : null,
    expiresAtMs: validExpires,
    createdAt: safeCreatedAt,
    created_at: new Date(safeCreatedAt).toISOString(),
  };
  record.status = computeNoticeStatus(record, now);
  return record;
}

/**
 * Clean In-Memory (RAM-only) Storage Adapter for JGCIAN Strangers (v1).
 *
 * All async method signatures are kept stable so an external database
 * (such as Supabase PostgreSQL or MongoDB) can be plugged in for v2
 * without rewriting server.js routes or Socket.io handlers.
 *
 * Note: Data stored in RAM resets whenever the server restarts.
 */
export function createStorage({
  seedConfessions = [],
  logger = console,
} = {}) {
  const mode = 'memory';

  // In-memory stores
  const memoryConfessions = createConfessionStore({
    maxPosts: 100,
    seed: seedConfessions,
  });
  const memoryModeration = createModerationStore({
    maxReports: 200,
    reportWindowMs: 60 * 60 * 1000,
    reportThreshold: 3,
    muteDurationMs: 30 * 60 * 1000,
  });
  const recentReportBuffer = [];
  const memoryNotices = [];

  // -------------------------------------------------------------------------
  // Confessions
  // v2 database hook: swap these methods to query/insert/delete from
  // Supabase (`confessions` & `confession_reactions`) or MongoDB collections.
  // -------------------------------------------------------------------------
  async function listConfessions(limit = 100, { category = 'All', viewerClientId = null } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 100)));
    return memoryConfessions.list({ category, viewerClientId }).slice(0, safeLimit);
  }

  async function createConfession(entry = {}) {
    const id = entry.id || crypto.randomUUID();
    const category = normalizeConfessionTag(entry.tag || entry.category);
    const text = sanitizeText(entry.text, 280);
    const ts = typeof entry.ts === 'number' ? entry.ts : Date.now();
    return memoryConfessions.create({ id, tag: category, text, ts });
  }

  async function deleteConfession(id) {
    if (typeof id !== 'string' || !id.trim()) return false;
    return memoryConfessions.remove(id.trim());
  }

  async function toggleReaction(postId, clientId) {
    if (typeof postId !== 'string' || !postId || typeof clientId !== 'string' || !clientId) {
      return null;
    }
    return memoryConfessions.toggleReaction(postId, clientId);
  }

  // -------------------------------------------------------------------------
  // Reports
  // v2 database hook: persist open/resolved moderation reports in your DB.
  // -------------------------------------------------------------------------
  async function listReports(limit = 200) {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 200)));
    return memoryModeration.listReports().slice(0, safeLimit);
  }

  async function createReport(entry = {}) {
    const id = entry.id || crypto.randomUUID();
    const ts = typeof entry.ts === 'number' ? entry.ts : Date.now();
    const reason = normalizeReportReason(entry.reason);
    const reportedClientId = String(entry.reportedClientId || entry.reported_client_id || '');
    const reporterClientId = String(entry.reporterClientId || entry.reporter_client_id || '');
    const messages = Array.isArray(entry.messages) ? entry.messages.slice(-20) : [];

    appendCapped(
      recentReportBuffer,
      { id, ts, reason, reportedClientId, reporterClientId },
      500
    );

    return memoryModeration.addReport({
      id,
      reason,
      reporterClientId,
      reportedClientId,
      roomId: entry.roomId || null,
      messages,
      now: ts,
    });
  }

  async function resolveReport(id) {
    if (typeof id !== 'string' || !id.trim()) return false;
    return memoryModeration.resolveReport(id.trim());
  }

  async function countRecentReportsForUser(clientId, withinMs = 60 * 60 * 1000, now = Date.now()) {
    if (typeof clientId !== 'string' || !clientId.trim()) return 0;
    const cleanId = clientId.trim();
    const list = memoryModeration.listReports();
    const distinct = new Set(
      list
        .filter((r) => r.reportedClientId === cleanId && now - r.ts <= withinMs)
        .map((r) => r.reporterClientId)
    );
    return distinct.size;
  }

  // -------------------------------------------------------------------------
  // Bans (temporary + permanent)
  // v2 database hook: persist active bans/mutes keyed by clientId in your DB.
  // -------------------------------------------------------------------------
  async function listActiveBans(now = Date.now()) {
    return memoryModeration.listActiveBans(now);
  }

  async function getBan(clientId, now = Date.now()) {
    const cleanId = normalizeBanClientId(clientId);
    if (!cleanId) return null;
    const status = memoryModeration.isBanned(cleanId, now);
    if (!status.banned) return null;
    return {
      clientId: cleanId,
      reason: status.reason,
      type: status.type,
      permanent: status.permanent,
      until: status.until,
      expiresAt: status.until ? new Date(status.until).toISOString() : null,
      remainingMin: status.remainingMin,
    };
  }

  async function setBan(entry = {}) {
    const now = typeof entry.now === 'number' ? entry.now : Date.now();
    return memoryModeration.setBan({
      clientId: entry.clientId,
      durationMinutes: entry.durationMinutes,
      reason: entry.reason,
      type: entry.type,
      now,
    });
  }

  async function removeBan(clientId) {
    if (typeof clientId !== 'string' || !clientId.trim()) return false;
    return memoryModeration.removeBan(clientId.trim());
  }

  // -------------------------------------------------------------------------
  // Admin Notices / Global Broadcasts
  // v2 database hook: store/query active notices in a `notices` table/collection.
  // -------------------------------------------------------------------------
  async function listNotices(limit = 30, now = Date.now()) {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 30)));
    return memoryNotices
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, safeLimit)
      .map((n) => mapNoticeRecord(n, now));
  }

  async function getActiveNotice(now = Date.now()) {
    const active = memoryNotices
      .filter((n) => n.isActive && (!n.expiresAtMs || n.expiresAtMs > now))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    return active ? mapNoticeRecord(active, now) : null;
  }

  async function deactivateAllActiveNotices() {
    for (const n of memoryNotices) {
      n.isActive = false;
      n.is_active = false;
    }
    return true;
  }

  async function createNotice(entry = {}) {
    const now = typeof entry.now === 'number' ? entry.now : Date.now();
    const id = entry.id || crypto.randomUUID();
    const titleRaw = entry.title ? sanitizeText(String(entry.title), 60) : '';
    const title = titleRaw || null;
    const message = sanitizeText(String(entry.message || ''), 280);
    const type = normalizeNoticeType(entry.type);
    const displayMode = normalizeDisplayMode(entry.displayMode || entry.display_mode);
    const expiresAtMs =
      typeof entry.expiresAtMs === 'number' && Number.isFinite(entry.expiresAtMs)
        ? entry.expiresAtMs
        : entry.expiresAt
          ? new Date(entry.expiresAt).getTime()
          : null;
    const validExpires = expiresAtMs && Number.isFinite(expiresAtMs) ? expiresAtMs : null;

    const record = {
      id,
      title,
      message,
      type,
      displayMode,
      display_mode: displayMode,
      isActive: true,
      is_active: true,
      expiresAt: validExpires ? new Date(validExpires).toISOString() : null,
      expiresAtMs: validExpires,
      createdAt: now,
      created_at: new Date(now).toISOString(),
    };

    memoryNotices.unshift(record);
    if (memoryNotices.length > MAX_NOTICES) {
      memoryNotices.splice(MAX_NOTICES);
    }

    return mapNoticeRecord(record, now);
  }

  async function deactivateNotice(id) {
    if (typeof id !== 'string' || !id.trim()) return false;
    const cleanId = id.trim();
    let found = false;
    for (const n of memoryNotices) {
      if (n.id === cleanId) {
        n.isActive = false;
        n.is_active = false;
        found = true;
      }
    }
    return found;
  }

  async function deleteNotice(id) {
    if (typeof id !== 'string' || !id.trim()) return false;
    const cleanId = id.trim();
    const idx = memoryNotices.findIndex((n) => n.id === cleanId);
    if (idx === -1) return false;
    memoryNotices.splice(idx, 1);
    return true;
  }

  logger.log('Storage mode: memory (v1)');

  return {
    mode,
    // Confessions
    listConfessions,
    createConfession,
    deleteConfession,
    toggleReaction,
    // Reports
    listReports,
    createReport,
    resolveReport,
    countRecentReportsForUser,
    // Bans
    listActiveBans,
    getBan,
    setBan,
    removeBan,
    // Notices
    listNotices,
    getActiveNotice,
    createNotice,
    deactivateNotice,
    deleteNotice,
    deactivateAllActiveNotices,
  };
}

import compression from 'compression';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { Server as SocketIOServer } from 'socket.io';
import { fileURLToPath } from 'node:url';
import {
  appendCapped,
  createCooldownLimiter,
  createDetailedCooldown,
  createRateLimiter,
  extractClientIp,
  findNextRandomMatchIndex,
  generateCampusAlias,
  getMissedMessages,
  isDhakaPeakHour,
  normalizeClientId,
  normalizeConfessionTag,
  sanitizeText,
} from './lib/matchmaker.js';
import {
  checkMessageSafety,
  hashInviteCode,
  isAllowedDiscordWebhook,
  normalizeReportReason,
  safeEqualSecret,
  verifyAdminAuthHeader,
} from './lib/moderation.js';
import { createStorage } from './storage.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;

// CGNAT-safe mobile-data limits
const MAX_SOCKETS_PER_CLIENT = 2; // duplicate-tab cap per anonymous clientId
const MAX_CONNECTIONS_PER_IP = 200; // generous safety ceiling for shared mobile carrier IPs
const MESSAGE_COOLDOWN_MS = 400;
const CONFESSION_COOLDOWN_MS = 60_000; // 1 post per clientId every 60 seconds
const MAX_CHAT_MESSAGE_LENGTH = 500;
const MAX_LOBBY_MESSAGE_LENGTH = 320;
const MAX_CONFESSION_LENGTH = 280;
const MAX_ROOM_BUFFER = 30;
const RECONNECT_GRACE_MS = 15_000; // 15-second signal-drop grace period
const REPORT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const AUTO_MUTE_THRESHOLD = 3; // 3 distinct reporters
const AUTO_MUTE_MINUTES = 30; // 30 minutes temp-mute

const ADMIN_KEY = (process.env.ADMIN_KEY || '').trim();
const INVITE_CODE = (process.env.INVITE_CODE || '').trim();
const INVITE_HASH = INVITE_CODE ? hashInviteCode(INVITE_CODE) : '';
const DISCORD_WEBHOOK_URL = (process.env.DISCORD_WEBHOOK_URL || '').trim();

// Clean in-memory (RAM-only) storage adapter for v1 launch
const storage = createStorage({
  seedConfessions: [
    {
      id: 'seed-confess-1',
      tag: 'Campus',
      text: 'Whoever left an extra umbrella outside the Science building stairs during last week’s downpour literally saved my exam admit card.',
      ts: Date.now() - 1000 * 60 * 95,
      baseLikes: 14,
    },
    {
      id: 'seed-confess-2',
      tag: 'Funny',
      text: 'Walked into the wrong lecture hall with total confidence, nodded at the professor for 15 minutes, and now I guess I study Economics too.',
      ts: Date.now() - 1000 * 60 * 44,
      baseLikes: 23,
    },
    {
      id: 'seed-confess-3',
      tag: 'Study',
      text: 'Friendly reminder to hydrate and actually sleep before finals. Half the panic disappears after six hours of rest.',
      ts: Date.now() - 1000 * 60 * 21,
      baseLikes: 18,
    },
    {
      id: 'seed-confess-4',
      tag: 'Confession',
      text: 'Best quiet hour on campus is right after 4 PM near the old corridor benches before everyone rushes for buses.',
      ts: Date.now() - 1000 * 60 * 9,
      baseLikes: 9,
    },
  ],
});

// Fast in-memory cache of active mutes/bans synced on startup & every ban/unban
// so socket events never trigger a database query per message.
const activeBanCache = new Map(); // clientId -> { clientId, reason, type, permanent, until, createdAt }

function cacheBanEntry(ban) {
  if (!ban || !ban.clientId) return;
  activeBanCache.set(ban.clientId, {
    clientId: ban.clientId,
    reason: ban.reason || 'Violated campus rules',
    type: ban.permanent ? 'permanent' : ban.type === 'mute' ? 'mute' : 'ban',
    permanent: Boolean(ban.permanent),
    until: ban.permanent ? null : ban.until,
    createdAt: ban.createdAt || Date.now(),
  });
}

function getCachedRestriction(clientId, now = Date.now()) {
  const entry = activeBanCache.get(clientId);
  if (!entry) {
    return { restricted: false, kind: null, permanent: false, remainingMin: 0, until: null, reason: '' };
  }
  if (!entry.permanent && typeof entry.until === 'number' && entry.until <= now) {
    activeBanCache.delete(clientId);
    return { restricted: false, kind: null, permanent: false, remainingMin: 0, until: null, reason: '' };
  }
  const remainingMin = entry.permanent ? null : Math.ceil(Math.max(0, entry.until - now) / 60_000);
  return {
    restricted: true,
    kind: entry.type === 'mute' ? 'mute' : 'ban',
    permanent: entry.permanent,
    remainingMin,
    until: entry.permanent ? null : entry.until,
    reason: entry.reason,
  };
}

function getCachedBanStatus(clientId, now = Date.now()) {
  const status = getCachedRestriction(clientId, now);
  return {
    banned: status.restricted && status.kind === 'ban',
    permanent: status.permanent,
    remainingMin: status.remainingMin,
    reason: status.reason,
  };
}

async function hydrateBanCache() {
  try {
    const bans = await storage.listActiveBans();
    activeBanCache.clear();
    bans.forEach(cacheBanEntry);
    if (bans.length > 0) {
      console.log(`[storage] Loaded ${bans.length} active ban/mute record(s) into cache.`);
    }
  } catch (err) {
    console.warn('[storage] Failed to hydrate ban cache:', err?.message || 'unknown error');
  }
}

// Fast in-memory cache for the latest active global notice
let currentActiveNotice = null;

function getLiveActiveNotice(now = Date.now()) {
  if (!currentActiveNotice) return null;
  if (!currentActiveNotice.isActive) {
    currentActiveNotice = null;
    return null;
  }
  if (currentActiveNotice.expiresAtMs && currentActiveNotice.expiresAtMs <= now) {
    const expiredId = currentActiveNotice.id;
    currentActiveNotice = null;
    io.emit('notice_cleared', { id: expiredId });
    return null;
  }
  return currentActiveNotice;
}

async function hydrateActiveNotice() {
  try {
    currentActiveNotice = await storage.getActiveNotice();
  } catch (err) {
    console.warn('[storage] Failed to hydrate active notice:', err?.message || 'unknown error');
  }
}

// Check once per minute if an active notice expired so open clients clear it promptly
const noticeExpiryTimer = setInterval(() => {
  getLiveActiveNotice();
}, 60_000);
if (typeof noticeExpiryTimer.unref === 'function') {
  noticeExpiryTimer.unref();
}

const VALID_NOTICE_TYPES = new Set(['info', 'warning', 'urgent']);
const VALID_NOTICE_MODES = new Set(['banner', 'popup']);
const ALLOWED_NOTICE_HOURS = new Set([0, 1, 6, 24, 168]);

async function sendDiscordModerationAlert({ report, distinctReports, autoMuted }) {
  if (!isAllowedDiscordWebhook(DISCORD_WEBHOOK_URL)) return;

  const previewLines = report.messages
    .slice(-8)
    .map((m) => `• **${String(m.alias || 'Anon').slice(0, 32)}**: ${String(m.text || '').slice(0, 140)}`)
    .join('\n');

  const payload = {
    username: 'JGCIAN Moderation',
    embeds: [
      {
        title: autoMuted ? '🚨 Auto Temp-Mute Triggered' : '🚩 New Chat Report',
        color: autoMuted ? 0xfb7185 : 0xfbbf24,
        fields: [
          { name: 'Reason', value: report.reason, inline: true },
          { name: 'Distinct Reports (1h)', value: String(distinctReports), inline: true },
          { name: 'Reported Client', value: `\`${String(report.reportedClientId).slice(0, 24)}\``, inline: false },
          { name: 'Room', value: `\`${String(report.roomId || 'n/a')}\``, inline: true },
          {
            name: `Recent Messages (${report.messages.length} saved)`,
            value: previewLines || 'No messages captured in room buffer.',
            inline: false,
          },
        ],
        timestamp: new Date(report.ts).toISOString(),
      },
    ],
  };

  try {
    await fetch(DISCORD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    });
  } catch (err) {
    console.warn('Discord webhook alert failed:', err?.message || 'unknown error');
  }
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Gzip compression for minimal mobile-data footprint
app.use(compression({ threshold: 256 }));

// Lightweight security headers (strict, CDN-free, iframe-compatible)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; base-uri 'self'; form-action 'self';"
  );
  next();
});

app.use(express.json({ limit: '16kb' }));

// Static assets with efficient caching headers
app.use(
  express.static(PUBLIC_DIR, {
    maxAge: '1h',
    etag: true,
    setHeaders: (res, filePath) => {
      if (
        filePath.endsWith('.html') ||
        filePath.endsWith('sw.js') ||
        filePath.endsWith('manifest.json')
      ) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  })
);

function buildStatsPayload() {
  return {
    online: activeClients.size,
    lobby: lobbyClients.size,
    queue: matchQueue.length,
    isPeakHour: isDhakaPeakHour(),
  };
}

function handleHealth(_req, res) {
  const stats = buildStatsPayload();
  res.json({
    ok: true,
    uptime: Math.floor(process.uptime()),
    connections: activeSockets.size,
    ...stats,
  });
}

app.get('/health', handleHealth);
app.get('/api/health', handleHealth);

// Optional Campus Access Gate status (never exposes raw INVITE_CODE)
app.get('/api/gate-status', (_req, res) => {
  res.json({
    required: Boolean(INVITE_CODE),
    codeHash: INVITE_CODE ? INVITE_HASH : null,
  });
});

app.post('/api/verify-invite', (req, res) => {
  if (!INVITE_CODE) {
    return res.json({ ok: true, required: false, codeHash: null });
  }
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  if (!code || !safeEqualSecret(code, INVITE_CODE)) {
    return res.status(401).json({ ok: false, error: 'Invalid weekly college code.' });
  }
  return res.json({ ok: true, required: true, codeHash: INVITE_HASH });
});

const adminLoginLimiter = createRateLimiter({ maxEvents: 12, windowMs: 60_000 });

function formatRestrictionError(status) {
  if (!status || !status.restricted) return '';
  if (status.permanent) {
    return `You are permanently banned.${status.reason ? ` Reason: ${status.reason}` : ''}`;
  }
  const label = status.kind === 'mute' ? 'temporarily muted' : 'banned';
  return `You are ${label} for ${status.remainingMin}m.${status.reason ? ` Reason: ${status.reason}` : ''}`;
}

function disconnectBannedClient(clientId, ban) {
  removeFromQueue(clientId);
  leaveClientCurrentRoom(clientId, true);

  const isMute = ban && ban.type === 'mute';
  if (isMute) {
    emitToClient(clientId, 'moderation:muted', {
      message: `You have been muted for ${ban.remainingMin}m.${ban.reason ? ` Reason: ${ban.reason}` : ''}`,
      remainingMin: ban.remainingMin,
      reason: ban.reason,
    });
    return;
  }

  const msg = ban?.permanent
    ? `You have been permanently banned.${ban.reason ? ` Reason: ${ban.reason}` : ''}`
    : `You have been banned for ${ban?.remainingMin || 1}m.${ban?.reason ? ` Reason: ${ban.reason}` : ''}`;

  const client = activeClients.get(clientId);
  if (!client) return;

  for (const sockId of Array.from(client.socketIds)) {
    const targetSocket = io.sockets.sockets.get(sockId);
    if (targetSocket) {
      targetSocket.emit('moderation:banned', {
        message: msg,
        permanent: Boolean(ban?.permanent),
        remainingMin: ban?.remainingMin || null,
        reason: ban?.reason || '',
      });
      targetSocket.disconnect(true);
    }
  }
}

// Middleware: disable all /admin/api/* routes with HTTP 503 if ADMIN_KEY is unset
function requireAdminEnabled(_req, res, next) {
  if (!ADMIN_KEY) {
    return res.status(503).json({
      ok: false,
      error: 'Admin panel is disabled because ADMIN_KEY is not configured on the server.',
    });
  }
  return next();
}

// Middleware: verify Authorization: Bearer <ADMIN_KEY> using constant-time SHA-256 comparison
function requireAdminApiAuth(req, res, next) {
  if (!ADMIN_KEY) {
    return res.status(503).json({
      ok: false,
      error: 'Admin panel is disabled because ADMIN_KEY is not configured on the server.',
    });
  }
  const authHeader = req.headers.authorization || '';
  if (!verifyAdminAuthHeader(authHeader, ADMIN_KEY)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized. Please log in again.' });
  }
  return next();
}

// Admin Panel HTML page (never caches so security updates take effect immediately)
app.get(['/admin', '/admin/'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  return res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});

// Admin API Login
app.post('/admin/api/login', requireAdminEnabled, (req, res) => {
  const ip = extractClientIp(req.headers, req.socket?.remoteAddress);
  if (!adminLoginLimiter.allow(ip)) {
    return res.status(429).json({
      ok: false,
      error: 'Too many login attempts. Please wait a minute and try again.',
    });
  }
  const submitted =
    typeof req.body?.key === 'string'
      ? req.body.key.trim()
      : typeof req.body?.password === 'string'
        ? req.body.password.trim()
        : '';

  if (!submitted || !safeEqualSecret(submitted, ADMIN_KEY)) {
    return res.status(401).json({ ok: false, error: 'Invalid admin key.' });
  }
  return res.json({ ok: true });
});

// Admin API Overview (counts + reports + confessions + active bans/mutes + notices)
app.get('/admin/api/overview', requireAdminApiAuth, async (_req, res) => {
  try {
    const stats = buildStatsPayload();
    const [reports, confessions, bans, notices] = await Promise.all([
      storage.listReports(200),
      storage.listConfessions(100),
      storage.listActiveBans(),
      storage.listNotices(30),
    ]);
    const activeNoticesCount = notices.filter((n) => n.status === 'live').length;

    return res.json({
      ok: true,
      storageMode: storage.mode,
      counts: {
        online: stats.online,
        lobby: stats.lobby,
        queue: stats.queue,
        openReports: reports.length,
        activeBans: bans.length,
        confessions: confessions.length,
        activeNoticesCount,
      },
      activeNoticesCount,
      reports,
      confessions,
      bans,
      notices,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || 'Failed to load overview.' });
  }
});

// Resolve / delete a report
app.post('/admin/api/reports/:id/resolve', requireAdminApiAuth, async (req, res) => {
  const reportId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  const resolved = reportId ? await storage.resolveReport(reportId) : false;
  if (!resolved) {
    return res.status(404).json({ ok: false, error: 'Report not found.' });
  }
  return res.json({ ok: true, id: reportId });
});

// Delete a confession and broadcast removal live to connected users
app.delete('/admin/api/confessions/:id', requireAdminApiAuth, async (req, res) => {
  const confessionId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  const deleted = confessionId ? await storage.deleteConfession(confessionId) : false;
  if (!deleted) {
    return res.status(404).json({ ok: false, error: 'Confession not found.' });
  }
  io.emit('confession_deleted', { id: confessionId });
  return res.json({ ok: true, id: confessionId });
});

// Create or update a mute, temporary ban, or permanent ban
app.post('/admin/api/bans', requireAdminApiAuth, async (req, res) => {
  const { clientId, durationMinutes, reason, type } = req.body || {};
  const result = await storage.setBan({
    clientId,
    durationMinutes,
    reason,
    type,
  });
  if (!result.ok) {
    return res.status(400).json({ ok: false, error: result.error });
  }

  cacheBanEntry(result.ban);
  disconnectBannedClient(result.ban.clientId, result.ban);
  broadcastPresence();

  return res.json({ ok: true, ban: result.ban });
});

// Unban / unmute a clientId
app.delete('/admin/api/bans/:clientId', requireAdminApiAuth, async (req, res) => {
  const targetId = typeof req.params.clientId === 'string' ? req.params.clientId.trim() : '';
  const removed = targetId ? await storage.removeBan(targetId) : false;
  if (!removed) {
    return res.status(404).json({ ok: false, error: 'Active ban or mute not found.' });
  }
  activeBanCache.delete(targetId);
  return res.json({ ok: true, clientId: targetId });
});

// Admin Notices / Global Broadcasts
app.get('/admin/api/notices', requireAdminApiAuth, async (_req, res) => {
  const notices = await storage.listNotices(30);
  const activeNoticesCount = notices.filter((n) => n.status === 'live').length;
  return res.json({
    ok: true,
    activeNoticesCount,
    online: activeClients.size,
    notices,
  });
});

app.post('/admin/api/notices', requireAdminApiAuth, async (req, res) => {
  const body = req.body || {};
  const rawTitle = typeof body.title === 'string' ? sanitizeText(body.title, 60) : '';
  const title = rawTitle || null;
  const message = typeof body.message === 'string' ? sanitizeText(body.message, 280) : '';

  if (!message || message.length < 2) {
    return res.status(400).json({ ok: false, error: 'Notice message must be 2–280 characters.' });
  }

  const type = typeof body.type === 'string' && VALID_NOTICE_TYPES.has(body.type)
    ? body.type
    : null;
  if (!type) {
    return res.status(400).json({ ok: false, error: 'Invalid notice type (info, warning, urgent).' });
  }

  const displayMode = typeof body.displayMode === 'string' && VALID_NOTICE_MODES.has(body.displayMode)
    ? body.displayMode
    : null;
  if (!displayMode) {
    return res.status(400).json({ ok: false, error: 'Invalid displayMode (banner or popup).' });
  }

  const rawHours =
    body.durationHours === null || body.durationHours === undefined || body.durationHours === ''
      ? 0
      : Number(body.durationHours);
  if (!Number.isFinite(rawHours) || !ALLOWED_NOTICE_HOURS.has(rawHours)) {
    return res.status(400).json({
      ok: false,
      error: 'durationHours must be 0 (no expiry), 1, 6, 24, or 168.',
    });
  }

  const replaceExisting = body.replaceExisting !== false;
  if (replaceExisting) {
    await storage.deactivateAllActiveNotices();
    if (currentActiveNotice) {
      io.emit('notice_cleared', { id: currentActiveNotice.id });
    }
  }

  const now = Date.now();
  const expiresAtMs = rawHours > 0 ? now + rawHours * 60 * 60 * 1000 : null;
  const notice = await storage.createNotice({
    title,
    message,
    type,
    displayMode,
    expiresAtMs,
    now,
  });

  currentActiveNotice = notice;
  io.emit('notice_published', notice);

  return res.json({
    ok: true,
    notice,
    reachedOnline: activeClients.size,
  });
});

app.post('/admin/api/notices/:id/stop', requireAdminApiAuth, async (req, res) => {
  const noticeId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  const stopped = noticeId ? await storage.deactivateNotice(noticeId) : false;
  if (!stopped) {
    return res.status(404).json({ ok: false, error: 'Notice not found.' });
  }
  if (currentActiveNotice && currentActiveNotice.id === noticeId) {
    currentActiveNotice = await storage.getActiveNotice();
  }
  io.emit('notice_cleared', { id: noticeId });
  return res.json({ ok: true, id: noticeId });
});

app.delete('/admin/api/notices/:id', requireAdminApiAuth, async (req, res) => {
  const noticeId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  const deleted = noticeId ? await storage.deleteNotice(noticeId) : false;
  if (!deleted) {
    return res.status(404).json({ ok: false, error: 'Notice not found.' });
  }
  if (currentActiveNotice && currentActiveNotice.id === noticeId) {
    currentActiveNotice = await storage.getActiveNotice();
  }
  io.emit('notice_cleared', { id: noticeId });
  return res.json({ ok: true, id: noticeId });
});

// Optional Protected Admin Reports Endpoint (disabled/403 if ADMIN_KEY is unset)
app.get('/admin/reports', async (req, res) => {
  if (!ADMIN_KEY) {
    return res.status(403).json({
      ok: false,
      error: 'Admin reports endpoint is disabled. Set ADMIN_KEY in environment variables to enable.',
    });
  }

  const authHeader = req.headers.authorization || '';
  if (!verifyAdminAuthHeader(authHeader, ADMIN_KEY)) {
    res.setHeader('WWW-Authenticate', 'Basic realm="JGCIAN Admin"');
    return res.status(401).json({ ok: false, error: 'Unauthorized.' });
  }

  const [reports, activeBans] = await Promise.all([
    storage.listReports(200),
    storage.listActiveBans(),
  ]);
  const activeMutes = activeBans.filter((b) => b.type === 'mute');
  return res.json({
    ok: true,
    storageMode: storage.mode,
    totalReports: reports.length,
    activeMutes,
    activeBans,
    reports,
  });
});

// SPA fallback to public/index.html for clean routes
app.get('*', (req, res, next) => {
  if (
    req.path.startsWith('/socket.io') ||
    req.path.startsWith('/api/') ||
    req.path.startsWith('/admin/api/')
  ) {
    return next();
  }
  return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

const server = http.createServer(app);
const io = new SocketIOServer(server, {
  serveClient: true,
  pingInterval: 20000,
  pingTimeout: 15000,
  maxHttpBufferSize: 16 * 1024, // 16KB cap for mobile data efficiency
  transports: ['websocket', 'polling'],
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    if (!origin) return callback(null, true);
    try {
      const originHost = new URL(origin).host;
      const requestHost = req.headers['x-forwarded-host'] || req.headers.host;
      if (!requestHost || originHost === String(requestHost).split(',')[0].trim()) {
        return callback(null, true);
      }
      return callback(null, false);
    } catch {
      return callback(null, false);
    }
  },
});

// ---------------------------------------------------------------------------
// Server-authoritative state keyed by anonymous clientId (CGNAT-safe)
// ---------------------------------------------------------------------------
const activeSockets = new Map(); // socketId -> { clientId, ip, inLobby }
const activeClients = new Map(); // clientId -> { id, alias, roomId, socketIds: Set<string>, inLobbyCount }
const ipConnectionCounts = new Map(); // ip -> count
const lobbyClients = new Set(); // unique clientIds currently viewing Open Lobby
const matchQueue = []; // [{ id: clientId, joinedAt }]
const rooms = new Map(); // roomId -> { id, members: Map<clientId, MemberState>, buffer: [], createdAt }

const lobbyMessages = [
  {
    id: 'seed-lobby-1',
    alias: 'Campus Host',
    text: 'Welcome to the JGCIAN Open Lobby. Keep it respectful, leave phone numbers out, and drop your Adda topics.',
    ts: Date.now() - 1000 * 60 * 18,
    isSystem: true,
  },
  {
    id: 'seed-lobby-2',
    alias: 'Library Owl #42',
    text: 'Anyone else surviving 2nd year syllabus review on pure tea tonight?',
    ts: Date.now() - 1000 * 60 * 7,
    isSystem: false,
  },
];

// Confessions, reactions, reports, and bans are persisted via `storage` (Supabase or RAM).
// Active 1-on-1 rooms, live matching queues, and live chat history stay strictly in RAM.

// Per-clientId rate limiters (never penalizes other students sharing a carrier IP)
const messageCooldown = createCooldownLimiter(MESSAGE_COOLDOWN_MS);
const confessionCooldown = createDetailedCooldown(CONFESSION_COOLDOWN_MS);
const likeLimiter = createRateLimiter({ maxEvents: 25, windowMs: 10000 });

let lastKnownPeakHour = isDhakaPeakHour();
const peakHourTimer = setInterval(() => {
  const current = isDhakaPeakHour();
  if (current !== lastKnownPeakHour) {
    lastKnownPeakHour = current;
    broadcastPresence();
  }
}, 60_000);
peakHourTimer.unref();

function broadcastPresence() {
  lastKnownPeakHour = isDhakaPeakHour();
  io.emit('presence:update', buildStatsPayload());
}

function removeFromQueue(clientId) {
  const idx = matchQueue.findIndex((item) => item.id === clientId);
  if (idx !== -1) {
    matchQueue.splice(idx, 1);
  }
}

function emitToClient(clientId, event, payload) {
  const client = activeClients.get(clientId);
  if (!client) return;
  client.socketIds.forEach((sid) => {
    const s = io.sockets.sockets.get(sid);
    if (s) s.emit(event, payload);
  });
}

function joinClientSocketsToRoom(clientId, roomId) {
  const client = activeClients.get(clientId);
  if (!client) return;
  client.socketIds.forEach((sid) => {
    const s = io.sockets.sockets.get(sid);
    if (s) s.join(roomId);
  });
}

function leaveClientSocketsFromRoom(clientId, roomId) {
  const client = activeClients.get(clientId);
  if (!client) return;
  client.socketIds.forEach((sid) => {
    const s = io.sockets.sockets.get(sid);
    if (s) s.leave(roomId);
  });
}

function clearMemberGraceTimer(member) {
  if (member && member.graceTimerId) {
    clearTimeout(member.graceTimerId);
    member.graceTimerId = null;
  }
}

function closeRoom(roomId, departedClientId, notifyPartner = true) {
  const room = rooms.get(roomId);
  if (!room) return;

  room.members.forEach((member, cid) => {
    clearMemberGraceTimer(member);
    leaveClientSocketsFromRoom(cid, roomId);
    const c = activeClients.get(cid);
    if (c && c.roomId === roomId) {
      c.roomId = null;
    }
    if (notifyPartner && cid !== departedClientId) {
      emitToClient(cid, 'chat:partner_left', { roomId });
      emitToClient(cid, 'partner_left', { roomId });
    }
  });

  // Immediately clear buffered chat messages when the room closes
  room.buffer.length = 0;
  rooms.delete(roomId);
}

function leaveClientCurrentRoom(clientId, notifyPartner = true) {
  const client = activeClients.get(clientId);
  if (!client || !client.roomId) return;
  closeRoom(client.roomId, clientId, notifyPartner);
}

function pairClients(entryA, entryB) {
  const clientA = activeClients.get(entryA.id);
  const clientB = activeClients.get(entryB.id);

  if (!clientA || !clientB || clientA.socketIds.size === 0 || clientB.socketIds.size === 0) {
    return false;
  }

  const roomId = `r-${crypto.randomUUID().slice(0, 12)}`;

  const members = new Map();
  members.set(clientA.id, {
    clientId: clientA.id,
    alias: clientA.alias,
    connected: true,
    disconnectedAt: null,
    graceTimerId: null,
  });
  members.set(clientB.id, {
    clientId: clientB.id,
    alias: clientB.alias,
    connected: true,
    disconnectedAt: null,
    graceTimerId: null,
  });

  const room = {
    id: roomId,
    members,
    buffer: [],
    createdAt: Date.now(),
  };

  rooms.set(roomId, room);
  clientA.roomId = roomId;
  clientB.roomId = roomId;
  joinClientSocketsToRoom(clientA.id, roomId);
  joinClientSocketsToRoom(clientB.id, roomId);

  emitToClient(clientA.id, 'match:found', {
    roomId,
    partnerAlias: clientB.alias,
    startedAt: room.createdAt,
  });

  emitToClient(clientB.id, 'match:found', {
    roomId,
    partnerAlias: clientA.alias,
    startedAt: room.createdAt,
  });

  return true;
}

function findGraceRoomForClient(clientId) {
  for (const room of rooms.values()) {
    const member = room.members.get(clientId);
    if (member) {
      return { room, member };
    }
  }
  return null;
}

function decrementIpCount(ip) {
  const next = (ipConnectionCounts.get(ip) || 1) - 1;
  if (next <= 0) {
    ipConnectionCounts.delete(ip);
  } else {
    ipConnectionCounts.set(ip, next);
  }
}

// Connection middleware: optional invite gate + CGNAT-friendly IP ceiling + per-clientId tab limit
io.use((socket, next) => {
  if (INVITE_CODE) {
    const providedHash = typeof socket.handshake.auth?.inviteHash === 'string'
      ? socket.handshake.auth.inviteHash
      : '';
    if (!safeEqualSecret(providedHash, INVITE_HASH)) {
      return next(new Error('Invite code required.'));
    }
  }

  const ip = extractClientIp(socket.handshake.headers, socket.handshake.address);
  const currentIpCount = ipConnectionCounts.get(ip) || 0;
  if (currentIpCount >= MAX_CONNECTIONS_PER_IP) {
    return next(new Error('Network busy. Please retry shortly.'));
  }

  const rawClientId = socket.handshake.auth?.clientId;
  const clientId = normalizeClientId(rawClientId) || `srv-${crypto.randomUUID()}`;

  // Enforce active temporary or permanent bans from fast RAM cache (zero DB latency)
  const banStatus = getCachedBanStatus(clientId);
  if (banStatus.banned) {
    const errText = banStatus.permanent
      ? `You are permanently banned.${banStatus.reason ? ` Reason: ${banStatus.reason}` : ''}`
      : `You are banned for ${banStatus.remainingMin}m.${banStatus.reason ? ` Reason: ${banStatus.reason}` : ''}`;
    return next(new Error(errText));
  }

  const existingClient = activeClients.get(clientId);

  if (existingClient && existingClient.socketIds.size >= MAX_SOCKETS_PER_CLIENT) {
    return next(new Error('Too many open tabs (max 2 per device).'));
  }

  socket.data.clientId = clientId;
  socket.data.clientIp = ip;
  return next();
});

io.on('connection', (socket) => {
  const clientId = socket.data.clientId;
  const ip = socket.data.clientIp;

  ipConnectionCounts.set(ip, (ipConnectionCounts.get(ip) || 0) + 1);
  activeSockets.set(socket.id, { clientId, ip, inLobby: false });

  let client = activeClients.get(clientId);
  if (!client) {
    client = {
      id: clientId,
      alias: generateCampusAlias(),
      roomId: null,
      socketIds: new Set(),
      inLobbyCount: 0,
    };
    activeClients.set(clientId, client);
  }
  client.socketIds.add(socket.id);

  // Immediately push the latest active global notice (or null) on every connection
  socket.emit('active_notice', getLiveActiveNotice());

  // Send compact initial snapshot (hydrates confessions asynchronously without blocking sockets)
  void (async () => {
    const confessions = await storage.listConfessions(100, { category: 'All', viewerClientId: clientId });
    socket.emit('app:init', {
      clientId,
      alias: client.alias,
      ...buildStatsPayload(),
      lobbyMessages: lobbyMessages.slice(-40),
      confessions,
    });
  })();

  // Seamless 15-second grace-period rejoin if client was in an active 1-on-1 chat
  const graceMatch = findGraceRoomForClient(clientId);
  if (graceMatch) {
    const { room, member } = graceMatch;
    const wasDropped = !member.connected;
    const sinceTs = member.disconnectedAt ?? 0;

    clearMemberGraceTimer(member);
    member.connected = true;
    member.disconnectedAt = null;
    client.roomId = room.id;
    socket.join(room.id);

    const partnerEntry = Array.from(room.members.values()).find((m) => m.clientId !== clientId);
    const missedMessages = wasDropped
      ? getMissedMessages(room.buffer, sinceTs, clientId)
      : getMissedMessages(room.buffer, 0, clientId);

    socket.emit('chat:rejoined', {
      roomId: room.id,
      partnerAlias: partnerEntry?.alias || 'Campus Stranger',
      missedMessages,
    });

    if (wasDropped && partnerEntry) {
      emitToClient(partnerEntry.clientId, 'chat:partner_reconnected', {
        roomId: room.id,
        message: 'Partner reconnected.',
      });
    }
  }

  broadcastPresence();

  socket.on('app:sync', () => {
    socket.emit('presence:update', buildStatsPayload());
  });

  // Matchmaking queue start — pure instant random 1-on-1 pairing
  socket.on('match:start', () => {
    const status = getCachedRestriction(clientId);
    if (status.restricted) {
      emitToClient(clientId, status.kind === 'ban' ? 'moderation:banned' : 'moderation:muted', {
        message: formatRestrictionError(status),
        remainingMin: status.remainingMin,
        permanent: status.permanent,
      });
      return;
    }

    leaveClientCurrentRoom(clientId, true);
    removeFromQueue(clientId);

    const entry = {
      id: clientId,
      joinedAt: Date.now(),
    };

    const matchIdx = findNextRandomMatchIndex(matchQueue, clientId);
    if (matchIdx !== -1) {
      const [partner] = matchQueue.splice(matchIdx, 1);
      const paired = pairClients(entry, partner);
      if (paired) {
        broadcastPresence();
        return;
      }
    }

    matchQueue.push(entry);
    emitToClient(clientId, 'match:searching', {
      queuePosition: matchQueue.length,
    });
    broadcastPresence();
  });

  socket.on('match:cancel', () => {
    removeFromQueue(clientId);
    emitToClient(clientId, 'match:cancelled');
    broadcastPresence();
  });

  // Active 1-on-1 chat message (mute/ban check, 400ms cooldown, max 500 chars, content filter)
  socket.on('chat:message', (payload = {}, ack) => {
    const status = getCachedRestriction(clientId);
    if (status.restricted) {
      if (typeof ack === 'function') {
        ack({ ok: false, error: formatRestrictionError(status) });
      }
      return;
    }

    const current = activeClients.get(clientId);
    if (!current || !current.roomId) {
      if (typeof ack === 'function') ack({ ok: false, error: 'No active chat.' });
      return;
    }

    if (!messageCooldown.allow(clientId)) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Please wait a moment before sending again.' });
      return;
    }

    const text = sanitizeText(payload.text, MAX_CHAT_MESSAGE_LENGTH);
    if (!text) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Message cannot be empty.' });
      return;
    }

    const safety = checkMessageSafety(text);
    if (!safety.ok) {
      if (typeof ack === 'function') ack({ ok: false, error: safety.error });
      return;
    }

    const room = rooms.get(current.roomId);
    if (!room) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Chat ended.' });
      return;
    }

    const message = {
      id: crypto.randomUUID(),
      roomId: room.id,
      text,
      ts: Date.now(),
    };

    // Short in-memory room buffer strictly for 15s grace-period recovery
    appendCapped(
      room.buffer,
      { ...message, senderClientId: clientId, alias: current.alias },
      MAX_ROOM_BUFFER
    );

    const partnerEntry = Array.from(room.members.values()).find((m) => m.clientId !== clientId);
    if (partnerEntry) {
      emitToClient(partnerEntry.clientId, 'chat:message', {
        ...message,
        sender: 'stranger',
        alias: current.alias,
      });
    }

    if (typeof ack === 'function') {
      ack({ ok: true, message: { ...message, sender: 'me' } });
    }
  });

  socket.on('chat:typing', (payload = {}) => {
    const current = activeClients.get(clientId);
    if (!current || !current.roomId) return;
    socket.to(current.roomId).emit('chat:typing', {
      isTyping: Boolean(payload.isTyping),
    });
  });

  socket.on('chat:leave', () => {
    leaveClientCurrentRoom(clientId, true);
    emitToClient(clientId, 'chat:left');
    broadcastPresence();
  });

  // Smart Report in 1-on-1 chat (persists last 20 messages + Discord alert + auto temp-mute)
  socket.on('chat:report', async (payload = {}, ack) => {
    const current = activeClients.get(clientId);
    if (!current || !current.roomId) {
      if (typeof ack === 'function') ack({ ok: false, error: 'No active chat to report.' });
      return;
    }

    const room = rooms.get(current.roomId);
    if (!room) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Chat already ended.' });
      return;
    }

    const partnerEntry = Array.from(room.members.values()).find((m) => m.clientId !== clientId);
    if (!partnerEntry) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Could not identify partner.' });
      return;
    }

    const reason = normalizeReportReason(payload.reason);
    const recentMessages = room.buffer.slice(-20).map((m) => ({
      alias: m.alias,
      senderClientId: m.senderClientId,
      text: m.text,
      ts: m.ts,
    }));

    const result = await storage.createReport({
      reason,
      reporterClientId: clientId,
      reportedClientId: partnerEntry.clientId,
      roomId: room.id,
      messages: recentMessages,
    });

    const distinctReports =
      typeof result.distinctReports === 'number'
        ? result.distinctReports
        : await storage.countRecentReportsForUser(partnerEntry.clientId, REPORT_WINDOW_MS);

    let autoMuted = Boolean(result.autoMuted);
    if (autoMuted) {
      cacheBanEntry({
        clientId: partnerEntry.clientId,
        reason: 'Auto-muted after multiple reports',
        type: 'mute',
        permanent: false,
        until: result.muteUntil || Date.now() + AUTO_MUTE_MINUTES * 60_000,
      });
    } else if (distinctReports >= AUTO_MUTE_THRESHOLD) {
      const existingStatus = getCachedRestriction(partnerEntry.clientId);
      if (!existingStatus.restricted) {
        const muteRes = await storage.setBan({
          clientId: partnerEntry.clientId,
          durationMinutes: AUTO_MUTE_MINUTES,
          type: 'mute',
          reason: 'Auto-muted after multiple reports',
        });
        if (muteRes.ok) {
          cacheBanEntry(muteRes.ban);
          autoMuted = true;
        }
      }
    }

    // Optional instant Discord alert (non-blocking)
    void sendDiscordModerationAlert({
      report: result.report,
      distinctReports,
      autoMuted,
    });

    // If partner was auto-muted, end active room cleanly
    if (autoMuted) {
      removeFromQueue(partnerEntry.clientId);
      emitToClient(partnerEntry.clientId, 'moderation:muted', {
        message: 'You have been temporarily muted for 30 minutes due to multiple reports.',
        remainingMin: AUTO_MUTE_MINUTES,
      });
    }

    if (payload.leaveChat !== false) {
      leaveClientCurrentRoom(clientId, true);
    }

    if (typeof ack === 'function') {
      ack({ ok: true, reportId: result.report.id, autoMuted });
    }
    broadcastPresence();
  });

  // Join / leave Open Lobby room
  socket.on('lobby:join', () => {
    const banStatus = getCachedBanStatus(clientId);
    if (banStatus.banned) {
      emitToClient(clientId, 'moderation:banned', {
        message: formatRestrictionError(getCachedRestriction(clientId)),
        permanent: banStatus.permanent,
        remainingMin: banStatus.remainingMin,
      });
      return;
    }
    const sockMeta = activeSockets.get(socket.id);
    const current = activeClients.get(clientId);
    if (!sockMeta || !current || sockMeta.inLobby) return;
    sockMeta.inLobby = true;
    current.inLobbyCount += 1;
    lobbyClients.add(clientId);
    socket.join('open-lobby');
    socket.emit('lobby:history', {
      messages: lobbyMessages.slice(-40),
      activeCount: lobbyClients.size,
    });
    broadcastPresence();
  });

  socket.on('lobby:leave', () => {
    const sockMeta = activeSockets.get(socket.id);
    const current = activeClients.get(clientId);
    if (!sockMeta || !current || !sockMeta.inLobby) return;
    sockMeta.inLobby = false;
    current.inLobbyCount = Math.max(0, current.inLobbyCount - 1);
    if (current.inLobbyCount === 0) {
      lobbyClients.delete(clientId);
    }
    socket.leave('open-lobby');
    broadcastPresence();
  });

  socket.on('lobby:message', (payload = {}, ack) => {
    const status = getCachedRestriction(clientId);
    if (status.restricted) {
      if (typeof ack === 'function') {
        ack({ ok: false, error: formatRestrictionError(status) });
      }
      return;
    }

    const current = activeClients.get(clientId);
    if (!current) return;

    if (!messageCooldown.allow(clientId)) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Slow down a moment.' });
      return;
    }

    const text = sanitizeText(payload.text, MAX_LOBBY_MESSAGE_LENGTH);
    if (!text) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Write something first.' });
      return;
    }

    const safety = checkMessageSafety(text);
    if (!safety.ok) {
      if (typeof ack === 'function') ack({ ok: false, error: safety.error });
      return;
    }

    const msg = {
      id: crypto.randomUUID(),
      alias: current.alias,
      text,
      ts: Date.now(),
      isSystem: false,
    };

    appendCapped(lobbyMessages, msg, 60);
    io.to('open-lobby').emit('lobby:message', msg);

    if (typeof ack === 'function') ack({ ok: true, id: msg.id });
  });

  // Anonymous Campus Wall (Confess)
  socket.on('confess:list', async (payload = {}) => {
    const category = typeof payload?.category === 'string' ? payload.category : 'All';
    const items = await storage.listConfessions(100, { category, viewerClientId: clientId });
    socket.emit('confess:list', items);
  });

  socket.on('confess:create', async (payload = {}, ack) => {
    const status = getCachedRestriction(clientId);
    if (status.restricted) {
      if (typeof ack === 'function') {
        ack({ ok: false, error: formatRestrictionError(status) });
      }
      return;
    }

    const waitMs = confessionCooldown.remainingMs(clientId);
    if (waitMs > 0) {
      const waitSec = Math.ceil(waitMs / 1000);
      if (typeof ack === 'function') {
        ack({ ok: false, error: `Please wait ${waitSec}s before posting again.` });
      }
      return;
    }

    const text = sanitizeText(payload.text, MAX_CONFESSION_LENGTH);
    if (text.length < 4) {
      if (typeof ack === 'function') {
        ack({ ok: false, error: 'Write at least 4 characters.' });
      }
      return;
    }

    const safety = checkMessageSafety(text);
    if (!safety.ok) {
      if (typeof ack === 'function') ack({ ok: false, error: safety.error });
      return;
    }

    const item = await storage.createConfession({
      id: crypto.randomUUID(),
      tag: normalizeConfessionTag(payload.tag),
      text,
      authorClientId: clientId,
      ts: Date.now(),
    });

    confessionCooldown.mark(clientId);
    io.emit('confess:created', item);

    if (typeof ack === 'function') {
      ack({ ok: true, item, cooldownMs: CONFESSION_COOLDOWN_MS });
    }
  });

  socket.on('confess:like', async (payload = {}, ack) => {
    if (!likeLimiter.allow(clientId)) return;
    if (typeof payload.id !== 'string') return;
    const updated = await storage.toggleReaction(payload.id, clientId);
    if (!updated) return;

    // Broadcast authoritative total count to everyone (without exposing clientIds)
    io.emit('confess:updated', { id: updated.id, likes: updated.likes });
    if (typeof ack === 'function') {
      ack({ ok: true, id: updated.id, likes: updated.likes, likedByMe: updated.likedByMe });
    }
  });

  // Disconnect handling with 15-second grace period for 1-on-1 chats
  socket.on('disconnect', () => {
    const sockMeta = activeSockets.get(socket.id);
    activeSockets.delete(socket.id);
    decrementIpCount(ip);

    const current = activeClients.get(clientId);
    if (!current) {
      broadcastPresence();
      return;
    }

    current.socketIds.delete(socket.id);

    if (sockMeta && sockMeta.inLobby) {
      current.inLobbyCount = Math.max(0, current.inLobbyCount - 1);
      if (current.inLobbyCount === 0) {
        lobbyClients.delete(clientId);
      }
    }

    // Only trigger queue removal or room grace timer when this clientId has NO open tabs left
    if (current.socketIds.size === 0) {
      removeFromQueue(clientId);

      const activeRoom = current.roomId ? rooms.get(current.roomId) : null;
      if (activeRoom) {
        const member = activeRoom.members.get(clientId);
        if (member && member.connected) {
          member.connected = false;
          member.disconnectedAt = Date.now();
          clearMemberGraceTimer(member);

          const partner = Array.from(activeRoom.members.values()).find(
            (m) => m.clientId !== clientId
          );
          if (partner) {
            emitToClient(partner.clientId, 'chat:partner_reconnecting', {
              roomId: activeRoom.id,
              message: "Partner's signal dropped. Reconnecting...",
              graceMs: RECONNECT_GRACE_MS,
            });
          }

          member.graceTimerId = setTimeout(() => {
            const roomStillOpen = rooms.get(activeRoom.id);
            if (!roomStillOpen) return;
            const latestMember = roomStillOpen.members.get(clientId);
            if (latestMember && !latestMember.connected) {
              closeRoom(activeRoom.id, clientId, true);
              activeClients.delete(clientId);
              messageCooldown.remove(clientId);
              likeLimiter.remove(clientId);
              broadcastPresence();
            }
          }, RECONNECT_GRACE_MS);
        }
      } else {
        activeClients.delete(clientId);
        messageCooldown.remove(clientId);
        likeLimiter.remove(clientId);
      }
    }

    broadcastPresence();
  });
});

async function startServer() {
  await Promise.all([hydrateBanCache(), hydrateActiveNotice()]);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`JGCIAN Strangers listening on http://0.0.0.0:${PORT} (storage: ${storage.mode})`);
  });
}

void startServer();

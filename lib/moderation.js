import crypto from 'node:crypto';

/**
 * Easy-to-edit list of blocked English, Banglish, and Bangla profanity/abuse terms.
 * Keep entries lowercase. Short ASCII words are matched on word boundaries to avoid
 * false positives (e.g., "class" won't trigger).
 */
export const BLOCKED_WORDS = [
  // English examples
  'fuck',
  'fucking',
  'bitch',
  'asshole',
  'motherfucker',
  'bastard',
  'slut',
  'whore',
  // Banglish examples (edit or expand freely)
  'magi',
  'khanki',
  'madarchod',
  'banchod',
  'harami',
  'choda',
  'balchal',
  // Bangla examples
  'মাগি',
  'খানকি',
  'মাদারচোদ',
  'বানচোদ',
  'হারামি',
];

export const REPORT_REASONS = [
  'Harassment',
  'Spam',
  'Sharing Personal Info',
  'Other',
];

// Detects Bangladeshi mobile numbers across formats:
// 01712345678, +8801712345678, 8801712345678, 01712-345-678, +88 018 1234 5678
const BD_PHONE_RE = /(?:\+?88[\s.-]?)?01[3-9](?:[\s.-]?\d){8}\b/;

// Detects external URLs, protocol links, social/messenger domains, and common bare domains
const URL_RE =
  /(?:https?:\/\/|www\.|[a-z0-9-]+\.(?:com|net|org|io|me|bd|edu|info|xyz|link|gg|ly|app|co|tv|in|uk)(?:\/|\b)|(?:facebook|fb|instagram|t\.me|wa\.me|whatsapp|telegram|discord|youtu\.be|youtube|tiktok|snapchat)\.(?:com|me|gg|be|net|org)?)/i;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getActiveBlockedWords() {
  const extraRaw = process.env.EXTRA_BLOCKED_WORDS || '';
  if (!extraRaw.trim()) return BLOCKED_WORDS;
  const extras = extraRaw
    .split(',')
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
  return extras.length > 0 ? BLOCKED_WORDS.concat(extras) : BLOCKED_WORDS;
}

function containsBlockedWord(text) {
  const lower = text.toLowerCase();
  const list = getActiveBlockedWords();
  for (const word of list) {
    const clean = String(word || '').trim().toLowerCase();
    if (!clean) continue;

    // ASCII alphanumeric words use word boundaries; Unicode Bangla uses substring check
    if (/^[a-z0-9\s]+$/.test(clean)) {
      const re = new RegExp(`\\b${escapeRegex(clean)}\\b`, 'i');
      if (re.test(lower)) return true;
    } else if (lower.includes(clean)) {
      return true;
    }
  }
  return false;
}

/**
 * Server-side message content filter.
 * Blocks Bangladeshi phone numbers, external URLs/links, and BLOCKED_WORDS.
 */
export function checkMessageSafety(text) {
  if (typeof text !== 'string') {
    return { ok: false, reason: 'invalid', error: 'Invalid message.' };
  }

  if (BD_PHONE_RE.test(text)) {
    return {
      ok: false,
      reason: 'phone',
      error: 'Sharing phone numbers is blocked to keep your privacy safe.',
    };
  }

  if (URL_RE.test(text)) {
    return {
      ok: false,
      reason: 'link',
      error: 'External links and social URLs are not allowed here.',
    };
  }

  if (containsBlockedWord(text)) {
    return {
      ok: false,
      reason: 'profanity',
      error: 'Please keep chats respectful — abusive words are blocked.',
    };
  }

  return { ok: true };
}

/**
 * Normalize a report reason against the allowlist.
 */
export function normalizeReportReason(reason) {
  if (typeof reason === 'string' && REPORT_REASONS.includes(reason)) {
    return reason;
  }
  return 'Other';
}

/**
 * Validate Discord webhook URL strictly to prevent SSRF.
 */
export function isAllowedDiscordWebhook(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const allowedHosts = new Set([
      'discord.com',
      'discordapp.com',
      'ptb.discord.com',
      'canary.discord.com',
    ]);
    if (!allowedHosts.has(parsed.hostname.toLowerCase())) return false;
    return parsed.pathname.startsWith('/api/webhooks/');
  } catch {
    return false;
  }
}

/**
 * Hash an invite code deterministically using SHA-256 so the raw code is never
 * exposed to the browser or stored in plaintext in localStorage.
 */
export function hashInviteCode(code) {
  if (typeof code !== 'string' || !code.trim()) return '';
  return crypto.createHash('sha256').update(`jgcian-gate:${code.trim()}`).digest('hex');
}

/**
 * Constant-time secret comparison using SHA-256 digests.
 */
export function safeEqualSecret(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
  if (!expected) return false;
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Parse Authorization header supporting both Bearer token and HTTP Basic Auth.
 * For Basic Auth, accepts `ADMIN_KEY` as either password or username.
 */
export function verifyAdminAuthHeader(authHeader, adminKey) {
  if (typeof adminKey !== 'string' || !adminKey) return false;
  if (typeof authHeader !== 'string' || !authHeader.trim()) return false;

  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    return safeEqualSecret(token, adminKey);
  }

  if (authHeader.startsWith('Basic ')) {
    try {
      const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
      const colonIdx = decoded.indexOf(':');
      if (colonIdx === -1) return false;
      const username = decoded.slice(0, colonIdx);
      const password = decoded.slice(colonIdx + 1);
      return safeEqualSecret(password, adminKey) || safeEqualSecret(username, adminKey);
    } catch {
      return false;
    }
  }

  return false;
}

const BAN_CLIENT_ID_RE = /^[a-zA-Z0-9._:-]{3,64}$/;
const MAX_BAN_DURATION_MINUTES = 365 * 24 * 60; // 1 year cap for temporary bans

/**
 * Validate a clientId submitted for a manual ban or unban.
 */
export function normalizeBanClientId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return BAN_CLIENT_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Modular moderation, report, mute, and ban store:
 * - Retains latest `maxReports` entries (default 200)
 * - Auto temp-mutes a clientId for 30 minutes after 3 distinct reporters within 1 hour
 * - Tracks temporary and permanent bans enforced across Socket.io connections and actions
 */
export function createModerationStore({
  maxReports = 200,
  reportWindowMs = 60 * 60 * 1000,
  reportThreshold = 3,
  muteDurationMs = 30 * 60 * 1000,
} = {}) {
  const reports = [];
  const mutedUntil = new Map(); // clientId -> timestamp (auto temp-mutes)
  const bans = new Map(); // clientId -> { clientId, reason, type, permanent, createdAt, until }

  function sanitizeReason(reason, fallback = 'Violated campus rules') {
    if (typeof reason !== 'string') return fallback;
    const clean = reason.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 140);
    return clean || fallback;
  }

  function isMuted(clientId, now = Date.now()) {
    const until = mutedUntil.get(clientId);
    if (typeof until !== 'number') {
      return { muted: false, remainingMs: 0, remainingMin: 0 };
    }
    if (until <= now) {
      mutedUntil.delete(clientId);
      return { muted: false, remainingMs: 0, remainingMin: 0 };
    }
    const remainingMs = until - now;
    return {
      muted: true,
      remainingMs,
      remainingMin: Math.ceil(remainingMs / 60_000),
      until,
      reason: 'Auto-muted after multiple reports',
    };
  }

  function isBanned(clientId, now = Date.now()) {
    const entry = bans.get(clientId);
    if (!entry) {
      return { banned: false, permanent: false, remainingMs: 0, remainingMin: 0, reason: '', type: null, until: null };
    }
    if (!entry.permanent && typeof entry.until === 'number' && entry.until <= now) {
      bans.delete(clientId);
      return { banned: false, permanent: false, remainingMs: 0, remainingMin: 0, reason: '', type: null, until: null };
    }
    if (entry.permanent) {
      return {
        banned: true,
        permanent: true,
        remainingMs: Infinity,
        remainingMin: null,
        reason: entry.reason,
        type: entry.type || 'permanent',
        until: null,
      };
    }
    const remainingMs = Math.max(0, entry.until - now);
    return {
      banned: true,
      permanent: false,
      remainingMs,
      remainingMin: Math.ceil(remainingMs / 60_000),
      reason: entry.reason,
      type: entry.type || 'ban',
      until: entry.until,
    };
  }

  function isRestricted(clientId, now = Date.now()) {
    const banStatus = isBanned(clientId, now);
    if (banStatus.banned) {
      return {
        restricted: true,
        kind: banStatus.type === 'mute' ? 'mute' : 'ban',
        permanent: banStatus.permanent,
        remainingMin: banStatus.remainingMin,
        until: banStatus.until,
        reason: banStatus.reason,
      };
    }
    const muteStatus = isMuted(clientId, now);
    if (muteStatus.muted) {
      return {
        restricted: true,
        kind: 'mute',
        permanent: false,
        remainingMin: muteStatus.remainingMin,
        until: muteStatus.until,
        reason: muteStatus.reason,
      };
    }
    return {
      restricted: false,
      kind: null,
      permanent: false,
      remainingMin: 0,
      until: null,
      reason: '',
    };
  }

  function setBan({ clientId, durationMinutes = null, reason = '', type = null, now = Date.now() }) {
    const normalizedId = normalizeBanClientId(clientId);
    if (!normalizedId) {
      return { ok: false, error: 'Invalid clientId (3–64 letters, numbers, -, _, ., :).' };
    }

    const isPerm =
      durationMinutes === null ||
      durationMinutes === undefined ||
      durationMinutes === '' ||
      Number(durationMinutes) === 0;

    let entry;
    if (isPerm) {
      entry = {
        clientId: normalizedId,
        reason: sanitizeReason(reason, 'Permanent ban by moderator'),
        type: 'permanent',
        permanent: true,
        createdAt: now,
        until: null,
      };
    } else {
      const mins = Math.round(Number(durationMinutes));
      if (!Number.isFinite(mins) || mins < 0 || mins > MAX_BAN_DURATION_MINUTES) {
        return { ok: false, error: 'Duration must be between 1 and 525600 minutes (or 0 for permanent).' };
      }
      const resolvedType = type === 'mute' ? 'mute' : 'ban';
      entry = {
        clientId: normalizedId,
        reason: sanitizeReason(reason, resolvedType === 'mute' ? 'Muted by moderator' : 'Banned by moderator'),
        type: resolvedType,
        permanent: false,
        createdAt: now,
        until: now + mins * 60_000,
      };
    }

    bans.set(normalizedId, entry);
    // Clear overlapping auto-mute so the explicit admin decision is authoritative
    if (entry.permanent || entry.type === 'ban') {
      mutedUntil.delete(normalizedId);
    }

    return {
      ok: true,
      ban: {
        ...entry,
        remainingMin: entry.permanent ? null : Math.ceil((entry.until - now) / 60_000),
      },
    };
  }

  function removeBan(clientId) {
    if (typeof clientId !== 'string') return false;
    const trimmed = clientId.trim();
    const hadBan = bans.delete(trimmed);
    const hadMute = mutedUntil.delete(trimmed);
    return hadBan || hadMute;
  }

  function addReport({
    id,
    reason,
    reporterClientId,
    reportedClientId,
    roomId,
    messages = [],
    now = Date.now(),
  }) {
    const entry = {
      id: id || crypto.randomUUID(),
      ts: now,
      reason: normalizeReportReason(reason),
      reporterClientId,
      reportedClientId,
      roomId,
      messages: Array.isArray(messages) ? messages.slice(-20) : [],
    };

    reports.push(entry);
    if (reports.length > maxReports) {
      reports.splice(0, reports.length - maxReports);
    }

    const distinctReporters = new Set(
      reports
        .filter(
          (r) =>
            r.reportedClientId === reportedClientId &&
            now - r.ts <= reportWindowMs
        )
        .map((r) => r.reporterClientId)
    );

    let autoMuted = false;
    let muteUntil = null;
    if (distinctReporters.size >= reportThreshold) {
      const currentMute = isMuted(reportedClientId, now);
      if (!currentMute.muted) {
        muteUntil = now + muteDurationMs;
        mutedUntil.set(reportedClientId, muteUntil);
        autoMuted = true;
      } else {
        muteUntil = currentMute.until;
      }
    }

    return {
      report: entry,
      distinctReports: distinctReporters.size,
      autoMuted,
      muteUntil,
    };
  }

  function resolveReport(reportId) {
    if (typeof reportId !== 'string' || !reportId) return false;
    const idx = reports.findIndex((r) => r.id === reportId);
    if (idx === -1) return false;
    reports.splice(idx, 1);
    return true;
  }

  function listReports() {
    const counts = new Map();
    for (const r of reports) {
      counts.set(r.reportedClientId, (counts.get(r.reportedClientId) || 0) + 1);
    }
    return reports
      .slice()
      .reverse()
      .map((r) => ({
        ...r,
        reportCount: counts.get(r.reportedClientId) || 1,
      }));
  }

  function listActiveMutes(now = Date.now()) {
    const active = [];
    for (const [clientId, until] of mutedUntil.entries()) {
      if (until > now) {
        active.push({ clientId, until, remainingMin: Math.ceil((until - now) / 60_000) });
      } else {
        mutedUntil.delete(clientId);
      }
    }
    return active;
  }

  function listActiveBans(now = Date.now()) {
    const items = [];
    const seen = new Set();

    for (const [clientId, entry] of bans.entries()) {
      if (!entry.permanent && typeof entry.until === 'number' && entry.until <= now) {
        bans.delete(clientId);
        continue;
      }
      seen.add(clientId);
      items.push({
        clientId: entry.clientId,
        reason: entry.reason,
        type: entry.type || (entry.permanent ? 'permanent' : 'ban'),
        permanent: Boolean(entry.permanent),
        createdAt: entry.createdAt,
        until: entry.permanent ? null : entry.until,
        remainingMin: entry.permanent ? null : Math.ceil((entry.until - now) / 60_000),
      });
    }

    for (const [clientId, until] of mutedUntil.entries()) {
      if (until <= now) {
        mutedUntil.delete(clientId);
        continue;
      }
      if (seen.has(clientId)) continue;
      items.push({
        clientId,
        reason: 'Auto-muted after multiple reports',
        type: 'mute',
        permanent: false,
        createdAt: until - muteDurationMs,
        until,
        remainingMin: Math.ceil((until - now) / 60_000),
      });
    }

    // Permanent first, then soonest-to-latest or newest created
    items.sort((a, b) => {
      if (a.permanent !== b.permanent) return a.permanent ? -1 : 1;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });

    return items;
  }

  return {
    addReport,
    resolveReport,
    isMuted,
    isBanned,
    isRestricted,
    setBan,
    removeBan,
    listReports,
    listActiveMutes,
    listActiveBans,
  };
}

// Lightweight standalone filter smoke test: `node lib/moderation.js --test`
if (
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  process.argv[1].endsWith('moderation.js') &&
  process.argv.includes('--test')
) {
  const cases = [
    { name: 'allows casual greeting', text: 'Hey, how is campus today?', ok: true },
    { name: 'allows word "class" (no false positive)', text: 'Morning class starts at 9', ok: true },
    { name: 'allows benign Bangla text', text: 'কেমন আছো বন্ধু?', ok: true },
    { name: 'blocks BD local phone', text: 'call me 01712345678', ok: false, reason: 'phone' },
    { name: 'blocks BD +88 phone', text: '+8801812-345678', ok: false, reason: 'phone' },
    { name: 'blocks external URL', text: 'check https://example.com', ok: false, reason: 'link' },
    { name: 'blocks bare social domain', text: 'add me on fb.com/test', ok: false, reason: 'link' },
    { name: 'blocks English profanity', text: 'you are fucking rude', ok: false, reason: 'profanity' },
    { name: 'blocks Banglish profanity', text: 'tui ekta madarchod', ok: false, reason: 'profanity' },
    { name: 'blocks Bangla profanity', text: 'তুই হারামি', ok: false, reason: 'profanity' },
  ];

  let failed = 0;
  for (const tc of cases) {
    const res = checkMessageSafety(tc.text);
    const pass = res.ok === tc.ok && (!tc.reason || res.reason === tc.reason);
    if (pass) {
      console.log(`PASS: ${tc.name}`);
    } else {
      failed += 1;
      console.error(`FAIL: ${tc.name} -> got ${JSON.stringify(res)}`);
    }
  }
  console.log(`\nModeration filter checks: ${cases.length - failed}/${cases.length} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

/**
 * Pure server-side matchmaking, validation, and sanitization helpers
 * for JGCIAN Strangers. Zero external dependencies for fast startup
 * and deterministic unit testing via node:test.
 */

export const CONFESSION_TAGS = new Set([
  'Confession',
  'Funny',
  'Study',
  'Campus',
]);

/**
 * Strip control characters and collapse excessive whitespace.
 */
export function sanitizeText(value, maxLength = 500) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLength);
}

/**
 * Find the next waiting peer index in strict FIFO queue order for pure random 1-on-1 chat.
 * Skips any entry matching the candidate's own clientId.
 */
export function findNextRandomMatchIndex(queue, candidateId) {
  if (!Array.isArray(queue) || !candidateId) return -1;
  for (let i = 0; i < queue.length; i++) {
    const peer = queue[i];
    if (peer && peer.id && peer.id !== candidateId) {
      return i;
    }
  }
  return -1;
}

/**
 * Create a lightweight sliding-window rate limiter per client key.
 */
export function createRateLimiter({ maxEvents = 6, windowMs = 5000 } = {}) {
  const buckets = new Map();

  return {
    allow(key, now = Date.now()) {
      const timestamps = buckets.get(key) || [];
      const fresh = timestamps.filter((ts) => now - ts < windowMs);
      if (fresh.length >= maxEvents) {
        buckets.set(key, fresh);
        return false;
      }
      fresh.push(now);
      buckets.set(key, fresh);
      return true;
    },
    remove(key) {
      buckets.delete(key);
    },
  };
}

/**
 * Generate a short anonymous campus alias from a numeric seed or random value.
 */
const ALIAS_PREFIXES = [
  'Emerald',
  'Misty',
  'Quiet',
  'Midnight',
  'River',
  'Campus',
  'Banyan',
  'Monsoon',
  'Lantern',
  'Library',
];
const ALIAS_NOUNS = [
  'Owl',
  'Scholar',
  'Bench',
  'Notebook',
  'Sparrow',
  'Chai',
  'Poet',
  'Echo',
  'Breeze',
  'Wanderer',
];

export function generateCampusAlias(seedA = Math.random(), seedB = Math.random(), tagNum) {
  const pIndex = Math.floor(Math.abs(seedA) * ALIAS_PREFIXES.length) % ALIAS_PREFIXES.length;
  const nIndex = Math.floor(Math.abs(seedB) * ALIAS_NOUNS.length) % ALIAS_NOUNS.length;
  const num = typeof tagNum === 'number'
    ? Math.abs(Math.floor(tagNum)) % 90 + 10
    : Math.floor(Math.random() * 90) + 10;
  return `${ALIAS_PREFIXES[pIndex]} ${ALIAS_NOUNS[nIndex]} #${num}`;
}

/**
 * Normalize a confession tag against the allowlist.
 */
export function normalizeConfessionTag(tag) {
  if (typeof tag === 'string' && CONFESSION_TAGS.has(tag)) {
    return tag;
  }
  return 'Confession';
}

/**
 * Cap an array cleanly keeping the most recent items.
 */
export function appendCapped(list, item, maxItems = 80) {
  list.push(item);
  if (list.length > maxItems) {
    list.splice(0, list.length - maxItems);
  }
  return list;
}

const CLIENT_ID_RE = /^[a-zA-Z0-9_-]{12,64}$/;

/**
 * Validate a client-supplied anonymous clientId from Socket.io auth.
 * Returns null if missing or malformed so the server can issue a fallback ID.
 */
export function normalizeClientId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return CLIENT_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Enforce a minimum cooldown (ms) between consecutive actions per key.
 */
export function createCooldownLimiter(cooldownMs = 400) {
  const lastSeen = new Map();

  return {
    allow(key, now = Date.now()) {
      const prev = lastSeen.get(key);
      if (typeof prev === 'number' && now - prev < cooldownMs) {
        return false;
      }
      lastSeen.set(key, now);
      return true;
    },
    remove(key) {
      lastSeen.delete(key);
    },
  };
}

/**
 * Determine whether the given timestamp falls inside Campus Adda Peak Hour
 * (21:00–22:59 inclusive) in Asia/Dhaka timezone (UTC+6).
 */
export function isDhakaPeakHour(date = new Date()) {
  try {
    const hourStr = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Dhaka',
      hour: 'numeric',
      hour12: false,
    }).format(date);
    const hour = Number(hourStr) % 24;
    return hour >= 21 && hour < 23;
  } catch {
    const utcHour = date.getUTCHours();
    const dhakaHour = (utcHour + 6) % 24;
    return dhakaHour >= 21 && dhakaHour < 23;
  }
}

/**
 * Extract the best client IP string respecting the first hop of X-Forwarded-For
 * when running behind a reverse proxy.
 */
export function extractClientIp(headers = {}, fallbackAddress = '') {
  const forwarded = headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return typeof fallbackAddress === 'string' && fallbackAddress.trim()
    ? fallbackAddress.trim()
    : 'unknown';
}

/**
 * Return buffered messages missed by a reconnecting client since `sinceTs`.
 */
export function getMissedMessages(buffer, sinceTs, recipientClientId) {
  if (!Array.isArray(buffer) || buffer.length === 0) return [];
  const cutoff = typeof sinceTs === 'number' ? sinceTs : 0;
  return buffer
    .filter((msg) => msg.ts >= cutoff)
    .map((msg) => ({
      id: msg.id,
      roomId: msg.roomId,
      text: msg.text,
      ts: msg.ts,
      sender: msg.senderClientId === recipientClientId ? 'me' : 'stranger',
      alias: msg.alias,
    }));
}

/**
 * Check remaining cooldown time (ms) for a key without mutating state.
 */
export function createDetailedCooldown(cooldownMs = 60_000) {
  const lastPosted = new Map();

  return {
    remainingMs(key, now = Date.now()) {
      const prev = lastPosted.get(key);
      if (typeof prev !== 'number') return 0;
      return Math.max(0, cooldownMs - (now - prev));
    },
    mark(key, now = Date.now()) {
      lastPosted.set(key, now);
    },
    remove(key) {
      lastPosted.delete(key);
    },
  };
}

/**
 * Modular confession store keeping the latest `maxPosts` entries in memory.
 * To swap in MongoDB or Supabase later, replace `list`, `create`, and
 * `toggleReaction` with async database calls while preserving the same
 * return shape (`{ id, tag, text, ts, likes, likedByClient }`).
 */
export function createConfessionStore({ maxPosts = 100, seed = [] } = {}) {
  const posts = seed.slice(-maxPosts).map((item) => ({
    id: item.id,
    tag: normalizeConfessionTag(item.tag),
    text: sanitizeText(item.text, 280),
    ts: item.ts || Date.now(),
    likedBy: new Set(Array.isArray(item.likedBy) ? item.likedBy : []),
    baseLikes: Number(item.baseLikes) || 0,
  }));

  function toPublic(post, viewerClientId) {
    return {
      id: post.id,
      tag: post.tag,
      text: post.text,
      ts: post.ts,
      likes: post.baseLikes + post.likedBy.size,
      likedByMe: viewerClientId ? post.likedBy.has(viewerClientId) : false,
    };
  }

  return {
    list({ category = 'All', viewerClientId = null } = {}) {
      const filtered =
        category && category !== 'All' && CONFESSION_TAGS.has(category)
          ? posts.filter((p) => p.tag === category)
          : posts;
      return filtered
        .slice()
        .reverse()
        .map((p) => toPublic(p, viewerClientId));
    },

    create({ id, tag, text, ts = Date.now() }) {
      const cleanText = sanitizeText(text, 280);
      const post = {
        id,
        tag: normalizeConfessionTag(tag),
        text: cleanText,
        ts,
        likedBy: new Set(),
        baseLikes: 0,
      };
      appendCapped(posts, post, maxPosts);
      return toPublic(post, null);
    },

    toggleReaction(postId, clientId) {
      if (typeof postId !== 'string' || typeof clientId !== 'string' || !clientId) {
        return null;
      }
      const post = posts.find((p) => p.id === postId);
      if (!post) return null;

      let likedByMe;
      if (post.likedBy.has(clientId)) {
        post.likedBy.delete(clientId);
        likedByMe = false;
      } else {
        post.likedBy.add(clientId);
        likedByMe = true;
      }

      return {
        id: post.id,
        likes: post.baseLikes + post.likedBy.size,
        likedByMe,
      };
    },

    remove(postId) {
      if (typeof postId !== 'string' || !postId) return false;
      const idx = posts.findIndex((p) => p.id === postId);
      if (idx === -1) return false;
      posts.splice(idx, 1);
      return true;
    },

    count() {
      return posts.length;
    },
  };
}



import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendCapped,
  createConfessionStore,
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
} from './matchmaker.js';

test('sanitizeText strips control characters and trims length', () => {
  assert.equal(sanitizeText('  hello\u0000world \n\n\n\nend  ', 100), 'helloworld \n\nend');
  assert.equal(sanitizeText('abcdef', 3), 'abc');
  assert.equal(sanitizeText(12345), '');
});

test('findNextRandomMatchIndex pairs FIFO and skips self', () => {
  const queue = [
    { id: 'me', joinedAt: 1 },
    { id: 'first-peer', joinedAt: 2 },
    { id: 'second-peer', joinedAt: 3 },
  ];
  assert.equal(findNextRandomMatchIndex(queue, 'me'), 1);
  assert.equal(findNextRandomMatchIndex([{ id: 'me', joinedAt: 1 }], 'me'), -1);
  assert.equal(findNextRandomMatchIndex([], 'me'), -1);
});

test('createRateLimiter enforces sliding window limit', () => {
  const limiter = createRateLimiter({ maxEvents: 2, windowMs: 1000 });
  assert.equal(limiter.allow('sock1', 0), true);
  assert.equal(limiter.allow('sock1', 200), true);
  assert.equal(limiter.allow('sock1', 400), false);
  assert.equal(limiter.allow('sock1', 1100), true);
  limiter.remove('sock1');
  assert.equal(limiter.allow('sock1', 1100), true);
});

test('generateCampusAlias and normalizeConfessionTag produce expected values', () => {
  const alias = generateCampusAlias(0, 0, 27);
  assert.equal(alias, 'Emerald Owl #37');
  assert.equal(normalizeConfessionTag('Funny'), 'Funny');
  assert.equal(normalizeConfessionTag('InvalidTag'), 'Confession');
});

test('appendCapped bounds list length cleanly', () => {
  const items = [1, 2, 3];
  appendCapped(items, 4, 3);
  assert.deepEqual(items, [2, 3, 4]);
});

test('normalizeClientId validates UUID-like anonymous IDs', () => {
  assert.equal(normalizeClientId('550e8400-e29b-41d4-a716-446655440000'), '550e8400-e29b-41d4-a716-446655440000');
  assert.equal(normalizeClientId('short'), null);
  assert.equal(normalizeClientId('bad id with spaces!!!'), null);
  assert.equal(normalizeClientId(null), null);
});

test('createCooldownLimiter enforces 400ms per-clientId cooldown', () => {
  const cooldown = createCooldownLimiter(400);
  assert.equal(cooldown.allow('cid-a', 1000), true);
  assert.equal(cooldown.allow('cid-a', 1200), false);
  assert.equal(cooldown.allow('cid-b', 1200), true);
  assert.equal(cooldown.allow('cid-a', 1400), true);
  cooldown.remove('cid-a');
  assert.equal(cooldown.allow('cid-a', 1450), true);
});

test('isDhakaPeakHour matches 21:00–22:59 Asia/Dhaka time', () => {
  // 15:30 UTC = 21:30 Asia/Dhaka (UTC+6) -> peak hour
  assert.equal(isDhakaPeakHour(new Date('2026-12-19T15:30:00Z')), true);
  // 17:00 UTC = 23:00 Asia/Dhaka -> off peak
  assert.equal(isDhakaPeakHour(new Date('2026-12-19T17:00:00Z')), false);
  // 14:59 UTC = 20:59 Asia/Dhaka -> off peak
  assert.equal(isDhakaPeakHour(new Date('2026-12-19T14:59:00Z')), false);
});

test('extractClientIp reads first forwarded hop cleanly', () => {
  assert.equal(extractClientIp({ 'x-forwarded-for': '203.0.113.10, 10.0.0.1' }, '127.0.0.1'), '203.0.113.10');
  assert.equal(extractClientIp({}, '::ffff:192.0.2.1'), '::ffff:192.0.2.1');
});

test('getMissedMessages returns messages since disconnect with correct sender labels', () => {
  const buf = [
    { id: '1', roomId: 'r1', text: 'before', ts: 1000, senderClientId: 'b', alias: 'Owl' },
    { id: '2', roomId: 'r1', text: 'missed-from-b', ts: 2500, senderClientId: 'b', alias: 'Owl' },
    { id: '3', roomId: 'r1', text: 'echo-from-a', ts: 2600, senderClientId: 'a', alias: 'Chai' },
  ];
  const missed = getMissedMessages(buf, 2000, 'a');
  assert.equal(missed.length, 2);
  assert.equal(missed[0].sender, 'stranger');
  assert.equal(missed[0].text, 'missed-from-b');
  assert.equal(missed[1].sender, 'me');
});

test('createDetailedCooldown tracks 60s anti-spam remaining time', () => {
  const cd = createDetailedCooldown(60_000);
  assert.equal(cd.remainingMs('cid-1', 1000), 0);
  cd.mark('cid-1', 1000);
  assert.equal(cd.remainingMs('cid-1', 21_000), 40_000);
  assert.equal(cd.remainingMs('cid-2', 21_000), 0);
  assert.equal(cd.remainingMs('cid-1', 61_000), 0);
});

test('createConfessionStore enforces 100-post cap, category filtering, and 1 reaction per clientId', () => {
  const store = createConfessionStore({ maxPosts: 3 });
  const p1 = store.create({ id: 'p1', tag: 'Funny', text: 'Joke 1', ts: 1 });
  store.create({ id: 'p2', tag: 'Study', text: 'Tip 1', ts: 2 });
  store.create({ id: 'p3', tag: 'Campus', text: 'Campus note', ts: 3 });
  store.create({ id: 'p4', tag: 'Confession', text: 'Latest note', ts: 4 });

  assert.equal(p1.tag, 'Funny');
  assert.equal(store.count(), 3);
  assert.equal(store.list({ category: 'All' })[0].id, 'p4');
  assert.equal(store.list({ category: 'Study' }).length, 1);

  const liked = store.toggleReaction('p4', 'client-a');
  assert.deepEqual(liked, { id: 'p4', likes: 1, likedByMe: true });
  const likedB = store.toggleReaction('p4', 'client-b');
  assert.deepEqual(likedB, { id: 'p4', likes: 2, likedByMe: true });
  const unlikedA = store.toggleReaction('p4', 'client-a');
  assert.deepEqual(unlikedA, { id: 'p4', likes: 1, likedByMe: false });
});

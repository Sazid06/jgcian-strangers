import assert from 'node:assert/strict';
import test from 'node:test';
import { checkMessageSafety } from './lib/moderation.js';
import { createStorage } from './storage.js';

function createMockLogger() {
  const logs: string[] = [];
  const warns: string[] = [];
  return {
    logs,
    warns,
    log: (...args: unknown[]) => logs.push(args.join(' ')),
    warn: (...args: unknown[]) => warns.push(args.join(' ')),
  };
}

test('createStorage runs in memory (v1) mode and supports full confessions, reports, and bans CRUD', async () => {
  const logger = createMockLogger();
  const storage = createStorage({
    logger,
    seedConfessions: [{ id: 'seed-1', tag: 'Campus', text: 'Seed note', ts: 1000 }],
  });

  assert.equal(storage.mode, 'memory');
  assert.ok(logger.logs.some((line) => line.includes('Storage mode: memory (v1)')));

  // Confessions & reactions
  const created = await storage.createConfession({
    id: 'c-new',
    category: 'Funny',
    text: 'Test confession note',
    ts: 2000,
  });
  assert.equal(created.id, 'c-new');
  assert.equal((await storage.listConfessions(10)).length, 2);

  const rx1 = await storage.toggleReaction('c-new', 'voter-1');
  assert.equal(rx1?.likes, 1);
  assert.equal(rx1?.likedByMe, true);
  const rx2 = await storage.toggleReaction('c-new', 'voter-1');
  assert.equal(rx2?.likes, 0);
  assert.equal(rx2?.likedByMe, false);

  assert.equal(await storage.deleteConfession('c-new'), true);
  assert.equal((await storage.listConfessions(10)).length, 1);

  // Reports
  const now = Date.now();
  const rep = await storage.createReport({
    reason: 'Harassment',
    reportedClientId: 'bad-user-1234',
    reporterClientId: 'rep-1',
    messages: [{ alias: 'A', text: 'hi', ts: now }],
    ts: now,
  });
  assert.equal(await storage.countRecentReportsForUser('bad-user-1234', 3_600_000, now), 1);
  assert.equal((await storage.listReports()).length, 1);
  assert.equal(await storage.resolveReport(rep.report.id), true);
  assert.equal((await storage.listReports()).length, 0);

  // Bans
  const banRes = await storage.setBan({
    clientId: 'bad-user-1234',
    durationMinutes: 1440,
    reason: 'Repeated spam',
    now,
  });
  assert.equal(banRes.ok, true);
  assert.equal((await storage.getBan('bad-user-1234', now + 1000))?.permanent, false);
  assert.equal((await storage.listActiveBans(now + 1000)).length, 1);
  assert.equal(await storage.removeBan('bad-user-1234'), true);
  assert.equal(await storage.getBan('bad-user-1234', now + 2000), null);
});

test('createStorage handles notices lifecycle and expiry in memory mode', async () => {
  const storage = createStorage({ logger: createMockLogger() });

  const now = Date.now();
  const expired = await storage.createNotice({
    title: 'Old Event',
    message: 'Already finished',
    type: 'info',
    displayMode: 'banner',
    expiresAtMs: now - 10_000,
    now: now - 60_000,
  });
  assert.equal(expired.status, 'live');
  assert.equal((await storage.listNotices(30, now)).find((n) => n.id === expired.id)?.status, 'expired');
  assert.equal(await storage.getActiveNotice(now), null);

  const liveBanner = await storage.createNotice({
    title: 'Adda Hour',
    message: 'Campus Adda starts at 9 PM tonight!',
    type: 'warning',
    displayMode: 'banner',
    expiresAtMs: now + 3_600_000,
    now,
  });
  assert.equal(liveBanner.status, 'live');
  assert.equal((await storage.getActiveNotice(now))?.id, liveBanner.id);

  await storage.deactivateAllActiveNotices();
  assert.equal(await storage.getActiveNotice(now), null);

  const popup = await storage.createNotice({
    title: 'Important Alert',
    message: 'Server maintenance in 5 minutes',
    type: 'urgent',
    displayMode: 'popup',
    expiresAtMs: null,
    now: now + 1000,
  });
  assert.equal((await storage.getActiveNotice(now + 2000))?.id, popup.id);
  assert.equal((await storage.listNotices(30, now + 2000)).length, 3);

  assert.equal(await storage.deactivateNotice(popup.id), true);
  assert.equal(await storage.getActiveNotice(now + 3000), null);

  assert.equal(await storage.deleteNotice(expired.id), true);
  assert.equal((await storage.listNotices(30, now + 3000)).length, 2);
});

test('EXTRA_BLOCKED_WORDS env var extends profanity filter dynamically', () => {
  const prev = process.env.EXTRA_BLOCKED_WORDS;
  process.env.EXTRA_BLOCKED_WORDS = 'badwordx, customabuse';
  try {
    assert.equal(checkMessageSafety('you said badwordx').reason, 'profanity');
    assert.equal(checkMessageSafety('stop customabuse now').reason, 'profanity');
    assert.equal(checkMessageSafety('normal friendly text').ok, true);
  } finally {
    if (prev === undefined) delete process.env.EXTRA_BLOCKED_WORDS;
    else process.env.EXTRA_BLOCKED_WORDS = prev;
  }
});

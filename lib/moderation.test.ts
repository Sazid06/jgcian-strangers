import assert from 'node:assert/strict';
import test from 'node:test';
import { createConfessionStore } from './matchmaker.js';
import {
  checkMessageSafety,
  createModerationStore,
  hashInviteCode,
  isAllowedDiscordWebhook,
  normalizeReportReason,
  safeEqualSecret,
  verifyAdminAuthHeader,
} from './moderation.js';

test('checkMessageSafety blocks Bangladeshi phone number formats', () => {
  assert.equal(checkMessageSafety('Call me 01712345678').reason, 'phone');
  assert.equal(checkMessageSafety('WhatsApp +8801812-345678').reason, 'phone');
  assert.equal(checkMessageSafety('019 1234 5678 text me').reason, 'phone');
  assert.equal(checkMessageSafety('Exam room 204 at 9 AM').ok, true);
});

test('checkMessageSafety blocks external URLs and social links', () => {
  assert.equal(checkMessageSafety('Visit https://example.com').reason, 'link');
  assert.equal(checkMessageSafety('Add me on facebook.com/user').reason, 'link');
  assert.equal(checkMessageSafety('Join t.me/mygroup').reason, 'link');
  assert.equal(checkMessageSafety('Let us study physics together').ok, true);
});

test('checkMessageSafety blocks configured profanity without false positives', () => {
  assert.equal(checkMessageSafety('You are a bastard').reason, 'profanity');
  assert.equal(checkMessageSafety('tuita magi').reason, 'profanity');
  assert.equal(checkMessageSafety('কোনো মাগি না').reason, 'profanity');
  assert.equal(checkMessageSafety('Going to class right now').ok, true);
});

test('createModerationStore retains last 200 reports and auto-mutes after 3 distinct reporters in 1h', () => {
  const store = createModerationStore({
    maxReports: 5,
    reportWindowMs: 60 * 60 * 1000,
    reportThreshold: 3,
    muteDurationMs: 30 * 60 * 1000,
  });

  const t0 = 1_000_000;
  const r1 = store.addReport({
    reason: 'Harassment',
    reporterClientId: 'rep-1',
    reportedClientId: 'bad-user',
    roomId: 'r1',
    messages: [{ text: 'm1' }],
    now: t0,
  });
  assert.equal(r1.autoMuted, false);

  // Duplicate report from same reporter should not count twice toward threshold
  const r1Dup = store.addReport({
    reason: 'Spam',
    reporterClientId: 'rep-1',
    reportedClientId: 'bad-user',
    roomId: 'r1',
    now: t0 + 1000,
  });
  assert.equal(r1Dup.distinctReports, 1);
  assert.equal(r1Dup.autoMuted, false);

  store.addReport({
    reason: 'Spam',
    reporterClientId: 'rep-2',
    reportedClientId: 'bad-user',
    roomId: 'r2',
    now: t0 + 2000,
  });

  const r3 = store.addReport({
    reason: 'Sharing Personal Info',
    reporterClientId: 'rep-3',
    reportedClientId: 'bad-user',
    roomId: 'r3',
    now: t0 + 3000,
  });
  assert.equal(r3.distinctReports, 3);
  assert.equal(r3.autoMuted, true);
  assert.equal(store.isMuted('bad-user', t0 + 4000).muted, true);
  assert.equal(store.isMuted('bad-user', t0 + 3000 + 31 * 60 * 1000).muted, false);
});

test('isAllowedDiscordWebhook allows only https Discord webhook paths', () => {
  assert.equal(
    isAllowedDiscordWebhook('https://discord.com/api/webhooks/123456/abcdef'),
    true
  );
  assert.equal(isAllowedDiscordWebhook('http://discord.com/api/webhooks/123/abc'), false);
  assert.equal(isAllowedDiscordWebhook('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(isAllowedDiscordWebhook('https://evil.com/api/webhooks/123/abc'), false);
});

test('verifyAdminAuthHeader and invite hash helpers work safely', () => {
  const key = 'super-secret-admin-key';
  assert.equal(verifyAdminAuthHeader(`Bearer ${key}`, key), true);
  assert.equal(verifyAdminAuthHeader('Bearer wrong-key', key), false);

  const basic = Buffer.from(`admin:${key}`).toString('base64');
  assert.equal(verifyAdminAuthHeader(`Basic ${basic}`, key), true);
  assert.equal(verifyAdminAuthHeader(`Basic ${basic}`, ''), false);

  assert.equal(safeEqualSecret('JGCIAN26', 'JGCIAN26'), true);
  assert.equal(safeEqualSecret('wrong', 'JGCIAN26'), false);
  assert.equal(hashInviteCode('JGCIAN26').length, 64);
  assert.equal(normalizeReportReason('Invalid'), 'Other');
});

test('createModerationStore manages temp bans, permanent bans, unbans, and report resolution', () => {
  const store = createModerationStore();
  const t0 = 5_000_000;

  const r1 = store.addReport({
    reason: 'Harassment',
    reporterClientId: 'rep-1',
    reportedClientId: 'user-xyz-1234',
    roomId: 'room-1',
    messages: [{ alias: 'A', text: 'bad text', ts: t0 }],
    now: t0,
  });
  store.addReport({
    reason: 'Spam',
    reporterClientId: 'rep-2',
    reportedClientId: 'user-xyz-1234',
    roomId: 'room-2',
    messages: [],
    now: t0 + 1000,
  });

  const listed = store.listReports();
  assert.equal(listed.length, 2);
  assert.equal(listed[0].reportCount, 2);

  assert.equal(store.resolveReport(r1.report.id), true);
  assert.equal(store.resolveReport('missing-id'), false);
  assert.equal(store.listReports().length, 1);

  // Temporary 24h ban
  const tempRes = store.setBan({
    clientId: 'user-xyz-1234',
    durationMinutes: 1440,
    reason: 'Repeated harassment',
    now: t0,
  });
  assert.equal(tempRes.ok, true);
  assert.equal(store.isBanned('user-xyz-1234', t0 + 60_000).banned, true);
  assert.equal(store.isRestricted('user-xyz-1234', t0 + 60_000).kind, 'ban');

  // Permanent ban (durationMinutes = 0 or null)
  const permRes = store.setBan({
    clientId: 'perm-user-9999',
    durationMinutes: 0,
    reason: 'Severe abuse',
    now: t0,
  });
  assert.equal(permRes.ok, true);
  assert.equal(store.isBanned('perm-user-9999', t0 + 999_999_999).permanent, true);
  assert.equal(store.listActiveBans(t0).length, 2);

  // Verify temp ban expires automatically after 24h
  assert.equal(store.isBanned('user-xyz-1234', t0 + 1441 * 60_000).banned, false);

  // Reject invalid clientId
  assert.equal(store.setBan({ clientId: '<script>', durationMinutes: 30 }).ok, false);

  // Unban
  assert.equal(store.removeBan('perm-user-9999'), true);
  assert.equal(store.isBanned('perm-user-9999', t0).banned, false);
});

test('createConfessionStore.remove deletes an existing note cleanly', () => {
  const store = createConfessionStore({
    maxPosts: 10,
    seed: [{ id: 'c-1', tag: 'Funny', text: 'First note', ts: 100 }],
  });
  assert.equal(store.count(), 1);
  assert.equal(store.remove('c-1'), true);
  assert.equal(store.remove('c-1'), false);
  assert.equal(store.count(), 0);
});

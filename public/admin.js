/* JGCIAN Strangers — Admin Moderation Panel Client (XSS-safe textContent rendering) */
(() => {
  'use strict';

  const SESSION_KEY_NAME = 'jgcian_admin_key_v1';

  const state = {
    adminKey: '',
    activeTab: 'reports',
    confessFilter: 'All',
    noticeType: 'info',
    reports: [],
    confessions: [],
    bans: [],
    notices: [],
    counts: { online: 0, lobby: 0, openReports: 0, activeBans: 0, activeNoticesCount: 0 },
  };

  const els = {
    loginView: document.getElementById('login-view'),
    dashboardView: document.getElementById('dashboard-view'),
    loginForm: document.getElementById('login-form'),
    adminKeyInput: document.getElementById('admin-key-input'),
    togglePwBtn: document.getElementById('toggle-pw-btn'),
    loginError: document.getElementById('login-error'),
    loginSubmitBtn: document.getElementById('login-submit-btn'),

    refreshBtn: document.getElementById('refresh-btn'),
    logoutBtn: document.getElementById('logout-btn'),
    storageModePill: document.getElementById('storage-mode-pill'),

    statOnline: document.getElementById('stat-online'),
    statLobby: document.getElementById('stat-lobby'),
    statReports: document.getElementById('stat-reports'),
    statBans: document.getElementById('stat-bans'),
    tabReportsCount: document.getElementById('tab-reports-count'),
    tabBansCount: document.getElementById('tab-bans-count'),
    tabNoticesCount: document.getElementById('tab-notices-count'),

    tabBtns: Array.from(document.querySelectorAll('.tab-btn')),
    tabPanels: {
      reports: document.getElementById('panel-reports'),
      confessions: document.getElementById('panel-confessions'),
      bans: document.getElementById('panel-bans'),
      notices: document.getElementById('panel-notices'),
    },

    reportsList: document.getElementById('reports-list'),
    confessionsList: document.getElementById('confessions-list'),
    filterBtns: Array.from(document.querySelectorAll('[data-filter]')),
    bansList: document.getElementById('bans-list'),

    noticeForm: document.getElementById('notice-form'),
    noticeTitleInput: document.getElementById('notice-title-input'),
    noticeMessageInput: document.getElementById('notice-message-input'),
    noticeCharCount: document.getElementById('notice-char-count'),
    noticeTypeBtns: Array.from(document.querySelectorAll('[data-notice-type]')),
    noticeModeSelect: document.getElementById('notice-mode-select'),
    noticeExpirySelect: document.getElementById('notice-expiry-select'),
    noticeReplaceCheckbox: document.getElementById('notice-replace-checkbox'),
    noticeSubmitBtn: document.getElementById('notice-submit-btn'),
    noticeReachHint: document.getElementById('notice-reach-hint'),
    noticesList: document.getElementById('notices-list'),

    manualBanForm: document.getElementById('manual-ban-form'),
    banClientIdInput: document.getElementById('ban-client-id'),
    banDurationSelect: document.getElementById('ban-duration'),
    banReasonInput: document.getElementById('ban-reason'),

    confirmDialog: document.getElementById('confirm-dialog'),
    confirmTitle: document.getElementById('confirm-title'),
    confirmMessage: document.getElementById('confirm-message'),
    confirmCancelBtn: document.getElementById('confirm-cancel-btn'),
    confirmOkBtn: document.getElementById('confirm-ok-btn'),

    toast: document.getElementById('toast'),
  };

  let toastTimer = null;
  function showToast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2800);
  }

  function showConfirm(title, message, confirmLabel = 'Confirm') {
    return new Promise((resolve) => {
      els.confirmTitle.textContent = title;
      els.confirmMessage.textContent = message;
      els.confirmOkBtn.textContent = confirmLabel;

      const cleanup = (answer) => {
        els.confirmCancelBtn.removeEventListener('click', onCancel);
        els.confirmOkBtn.removeEventListener('click', onOk);
        els.confirmDialog.removeEventListener('cancel', onCancel);
        if (els.confirmDialog.open) els.confirmDialog.close();
        resolve(answer);
      };

      const onCancel = () => cleanup(false);
      const onOk = () => cleanup(true);

      els.confirmCancelBtn.addEventListener('click', onCancel);
      els.confirmOkBtn.addEventListener('click', onOk);
      els.confirmDialog.addEventListener('cancel', onCancel);

      if (typeof els.confirmDialog.showModal === 'function') {
        els.confirmDialog.showModal();
      } else {
        els.confirmDialog.setAttribute('open', '');
      }
    });
  }

  function saveKey(key) {
    state.adminKey = key;
    try {
      sessionStorage.setItem(SESSION_KEY_NAME, key);
    } catch {
      // Fallback to in-memory only
    }
  }

  function clearKey() {
    state.adminKey = '';
    try {
      sessionStorage.removeItem(SESSION_KEY_NAME);
    } catch {
      // Ignore
    }
  }

  function readSavedKey() {
    try {
      return sessionStorage.getItem(SESSION_KEY_NAME) || '';
    } catch {
      return '';
    }
  }

  function setLoginError(msg) {
    if (!msg) {
      els.loginError.hidden = true;
      els.loginError.textContent = '';
      return;
    }
    els.loginError.textContent = msg;
    els.loginError.hidden = false;
  }

  function showLogin(errorMsg = '') {
    els.dashboardView.hidden = true;
    els.loginView.hidden = false;
    setLoginError(errorMsg);
  }

  function showDashboard() {
    els.loginView.hidden = true;
    els.dashboardView.hidden = false;
  }

  function formatRelative(ts) {
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'Just now';
    const min = Math.floor(diffSec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    return `${Math.floor(hr / 24)}d ago`;
  }

  function formatExactTime(ts) {
    try {
      return new Date(ts).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  }

  function shortId(id) {
    const s = String(id || '');
    if (s.length <= 16) return s;
    return `${s.slice(0, 8)}…${s.slice(-6)}`;
  }

  function formatRemaining(ban) {
    if (ban.permanent) return 'Permanent';
    const mins = Number(ban.remainingMin) || 0;
    if (mins >= 1440) {
      const days = Math.floor(mins / 1440);
      const hrs = Math.floor((mins % 1440) / 60);
      return hrs > 0 ? `${days}d ${hrs}h left` : `${days}d left`;
    }
    if (mins >= 60) {
      const hrs = Math.floor(mins / 60);
      const rem = mins % 60;
      return rem > 0 ? `${hrs}h ${rem}m left` : `${hrs}h left`;
    }
    return `${Math.max(1, mins)}m left`;
  }

  function reasonBadgeClass(reason) {
    const r = String(reason || '').toLowerCase();
    if (r.includes('harassment')) return 'badge badge-harassment';
    if (r.includes('spam')) return 'badge badge-spam';
    if (r.includes('personal')) return 'badge badge-info';
    return 'badge badge-neutral';
  }

  function createEmptyCard(text) {
    const card = document.createElement('div');
    card.className = 'glass-card empty-state';
    card.textContent = text;
    return card;
  }

  async function adminFetch(path, options = {}) {
    const headers = Object.assign(
      { Authorization: `Bearer ${state.adminKey}` },
      options.headers || {}
    );
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(path, { ...options, headers, cache: 'no-store' });
    let data = {};
    try {
      data = await res.json();
    } catch {
      // Non-JSON fallback
    }
    if (res.status === 503) {
      clearKey();
      showLogin(data.error || 'Admin panel is disabled on this server (ADMIN_KEY not set).');
      throw new Error(data.error || 'Admin disabled');
    }
    if (res.status === 401) {
      clearKey();
      showLogin('Session expired or invalid admin key.');
      throw new Error('Unauthorized');
    }
    return { ok: res.ok, status: res.status, data };
  }

  function updateCountsUI() {
    const onlineCount = Number(state.counts.online) || 0;
    const liveNotices = state.notices.filter((n) => n.status === 'live').length;
    els.statOnline.textContent = String(onlineCount);
    els.statLobby.textContent = String(state.counts.lobby || 0);
    els.statReports.textContent = String(state.reports.length);
    els.statBans.textContent = String(state.bans.length);
    els.tabReportsCount.textContent = String(state.reports.length);
    els.tabBansCount.textContent = String(state.bans.length);
    if (els.tabNoticesCount) {
      els.tabNoticesCount.textContent = String(liveNotices);
    }
    if (els.noticeReachHint) {
      els.noticeReachHint.textContent = `Reaches ${onlineCount} online now + future visitors`;
    }
  }

  function renderReports() {
    els.reportsList.textContent = '';
    if (state.reports.length === 0) {
      els.reportsList.appendChild(createEmptyCard('No open reports. Campus is looking calm.'));
      return;
    }

    state.reports.forEach((report) => {
      const card = document.createElement('article');
      card.className = 'glass-card mod-card';

      const top = document.createElement('div');
      top.className = 'card-top';

      const badges = document.createElement('div');
      badges.className = 'meta-badges';

      const reasonPill = document.createElement('span');
      reasonPill.className = reasonBadgeClass(report.reason);
      reasonPill.textContent = report.reason || 'Other';

      const countPill = document.createElement('span');
      countPill.className = 'badge badge-neutral';
      const cnt = Number(report.reportCount) || 1;
      countPill.textContent = `${cnt} ${cnt === 1 ? 'report' : 'reports'}`;

      badges.append(reasonPill, countPill);

      const timeEl = document.createElement('span');
      timeEl.className = 'timestamp';
      timeEl.textContent = formatRelative(report.ts);
      timeEl.title = formatExactTime(report.ts);

      top.append(badges, timeEl);

      // Reported client ID snippet
      const idRow = document.createElement('div');
      idRow.className = 'id-row';

      const idLabel = document.createElement('span');
      idLabel.className = 'id-label';
      idLabel.textContent = 'Reported ID';

      const idCode = document.createElement('code');
      idCode.className = 'id-code';
      idCode.textContent = shortId(report.reportedClientId);
      idCode.title = String(report.reportedClientId || '');

      idRow.append(idLabel, idCode);

      // Collapsible transcript
      const details = document.createElement('details');
      details.className = 'transcript-box';

      const summary = document.createElement('summary');
      const msgs = Array.isArray(report.messages) ? report.messages : [];
      const sumText = document.createElement('span');
      sumText.textContent = `Chat transcript (${msgs.length} ${msgs.length === 1 ? 'msg' : 'msgs'})`;
      const sumHint = document.createElement('span');
      sumHint.textContent = 'Toggle';
      summary.append(sumText, sumHint);
      details.appendChild(summary);

      const stream = document.createElement('div');
      stream.className = 'transcript-stream';

      if (msgs.length === 0) {
        const emptyTx = document.createElement('div');
        emptyTx.className = 'timestamp';
        emptyTx.textContent = 'No messages captured in buffer.';
        stream.appendChild(emptyTx);
      } else {
        msgs.forEach((m) => {
          const isReported = m.senderClientId === report.reportedClientId;
          const bubble = document.createElement('div');
          bubble.className = `tx-bubble ${isReported ? 'is-reported' : 'is-partner'}`;

          const meta = document.createElement('span');
          meta.className = 'tx-meta';
          meta.textContent = isReported
            ? `Reported · ${m.alias || 'User'}`
            : `Partner · ${m.alias || 'Reporter'}`;

          const body = document.createElement('span');
          body.textContent = String(m.text || '');

          bubble.append(meta, body);
          stream.appendChild(bubble);
        });
      }
      details.appendChild(stream);

      // One-tap moderation actions
      const actions = document.createElement('div');
      actions.className = 'action-grid';

      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'btn-action btn-mute';
      muteBtn.textContent = 'Mute 30m';
      muteBtn.addEventListener('click', async () => {
        await applyBan({
          clientId: report.reportedClientId,
          durationMinutes: 30,
          type: 'mute',
          reason: `Muted from report: ${report.reason}`,
        });
      });

      const ban24Btn = document.createElement('button');
      ban24Btn.type = 'button';
      ban24Btn.className = 'btn-action btn-ban';
      ban24Btn.textContent = 'Ban 24h';
      ban24Btn.addEventListener('click', async () => {
        await applyBan({
          clientId: report.reportedClientId,
          durationMinutes: 1440,
          type: 'ban',
          reason: `24h ban from report: ${report.reason}`,
        });
      });

      const permBtn = document.createElement('button');
      permBtn.type = 'button';
      permBtn.className = 'btn-action btn-danger';
      permBtn.textContent = 'Perm Ban';
      permBtn.addEventListener('click', async () => {
        const ok = await showConfirm(
          'Permanent Ban?',
          `Permanently ban ${shortId(report.reportedClientId)} and disconnect any active sessions?`,
          'Perm Ban'
        );
        if (!ok) return;
        await applyBan({
          clientId: report.reportedClientId,
          durationMinutes: 0,
          type: 'permanent',
          reason: `Permanent ban from report: ${report.reason}`,
        });
      });

      const resolveBtn = document.createElement('button');
      resolveBtn.type = 'button';
      resolveBtn.className = 'btn-action btn-resolve';
      resolveBtn.textContent = 'Resolve / Delete';
      resolveBtn.addEventListener('click', async () => {
        const ok = await showConfirm(
          'Resolve Report?',
          'Mark this report as resolved and remove it from the open queue?',
          'Resolve'
        );
        if (!ok) return;
        await resolveReport(report.id);
      });

      actions.append(muteBtn, ban24Btn, permBtn, resolveBtn);
      card.append(top, idRow, details, actions);
      els.reportsList.appendChild(card);
    });
  }

  function renderConfessions() {
    els.confessionsList.textContent = '';
    const items =
      state.confessFilter === 'All'
        ? state.confessions
        : state.confessions.filter((c) => c.tag === state.confessFilter);

    if (items.length === 0) {
      els.confessionsList.appendChild(
        createEmptyCard(
          state.confessFilter === 'All'
            ? 'No confessions on the wall.'
            : `No ${state.confessFilter} notes right now.`
        )
      );
      return;
    }

    items.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'glass-card mod-card';

      const top = document.createElement('div');
      top.className = 'card-top';

      const tagPill = document.createElement('span');
      const slug = String(item.tag || 'confession').toLowerCase();
      tagPill.className = `badge badge-${slug}`;
      tagPill.textContent = item.tag || 'Confession';

      const timeEl = document.createElement('span');
      timeEl.className = 'timestamp';
      timeEl.textContent = formatRelative(item.ts);
      timeEl.title = formatExactTime(item.ts);

      top.append(tagPill, timeEl);

      const note = document.createElement('p');
      note.className = 'confess-note';
      note.textContent = String(item.text || '');

      const bottom = document.createElement('div');
      bottom.className = 'confess-bottom';

      const likesChip = document.createElement('span');
      likesChip.className = 'likes-chip';
      const heartSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      heartSvg.setAttribute('viewBox', '0 0 20 20');
      heartSvg.setAttribute('width', '15');
      heartSvg.setAttribute('height', '15');
      heartSvg.setAttribute('fill', 'none');
      heartSvg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute(
        'd',
        'M10 16.5C10 16.5 3.5 12.6 3.5 7.7C3.5 5.6 5.1 4 7 4C8.3 4 9.4 4.7 10 5.7C10.6 4.7 11.7 4 13 4C14.9 4 16.5 5.6 16.5 7.7C16.5 12.6 10 16.5 10 16.5Z'
      );
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.8');
      path.setAttribute('stroke-linejoin', 'round');
      heartSvg.appendChild(path);
      const likesText = document.createElement('span');
      likesText.textContent = `${Number(item.likes) || 0} reactions`;
      likesChip.append(heartSvg, likesText);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-action btn-danger';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        const ok = await showConfirm(
          'Delete Confession?',
          'This removes the note immediately from all connected users.',
          'Delete'
        );
        if (!ok) return;
        await deleteConfession(item.id);
      });

      bottom.append(likesChip, delBtn);
      card.append(top, note, bottom);
      els.confessionsList.appendChild(card);
    });
  }

  function renderBans() {
    els.bansList.textContent = '';
    if (state.bans.length === 0) {
      els.bansList.appendChild(createEmptyCard('No active mutes or bans right now.'));
      return;
    }

    state.bans.forEach((ban) => {
      const card = document.createElement('article');
      card.className = 'glass-card mod-card';

      const top = document.createElement('div');
      top.className = 'card-top';

      const badges = document.createElement('div');
      badges.className = 'meta-badges';

      const typeBadge = document.createElement('span');
      const bType = ban.permanent ? 'permanent' : ban.type === 'mute' ? 'mute' : 'ban';
      typeBadge.className = `badge badge-${bType}`;
      typeBadge.textContent =
        bType === 'permanent' ? 'PERMANENT' : bType === 'mute' ? 'MUTED' : 'BANNED';

      const timeBadge = document.createElement('span');
      timeBadge.className = 'badge badge-neutral';
      timeBadge.textContent = formatRemaining(ban);

      badges.append(typeBadge, timeBadge);

      const unbanBtn = document.createElement('button');
      unbanBtn.type = 'button';
      unbanBtn.className = 'btn-action btn-resolve';
      unbanBtn.textContent = 'Unban';
      unbanBtn.addEventListener('click', async () => {
        await unbanClient(ban.clientId);
      });

      top.append(badges, unbanBtn);

      const idRow = document.createElement('div');
      idRow.className = 'id-row';
      const idCode = document.createElement('code');
      idCode.className = 'id-code';
      idCode.textContent = String(ban.clientId || '');
      idRow.appendChild(idCode);

      const reason = document.createElement('p');
      reason.className = 'ban-reason-text';
      reason.textContent = ban.reason || 'No reason provided.';

      card.append(top, idRow, reason);
      els.bansList.appendChild(card);
    });
  }

  function renderNotices() {
    if (!els.noticesList) return;
    els.noticesList.textContent = '';
    if (state.notices.length === 0) {
      els.noticesList.appendChild(createEmptyCard('No notices published yet.'));
      return;
    }

    state.notices.forEach((notice) => {
      const card = document.createElement('article');
      card.className = 'glass-card mod-card';

      const top = document.createElement('div');
      top.className = 'card-top';

      const badges = document.createElement('div');
      badges.className = 'meta-badges';

      const status = notice.status || (notice.isActive ? 'live' : 'ended');
      const statusBadge = document.createElement('span');
      statusBadge.className = `badge badge-${status}`;
      statusBadge.textContent = status.toUpperCase();

      const typeBadge = document.createElement('span');
      const t = notice.type || 'info';
      typeBadge.className = `badge badge-${t === 'info' ? 'info' : t}`;
      typeBadge.textContent = t.charAt(0).toUpperCase() + t.slice(1);

      const modeBadge = document.createElement('span');
      modeBadge.className = 'badge badge-neutral';
      modeBadge.textContent = notice.displayMode === 'popup' ? 'Pop-up' : 'Banner';

      badges.append(statusBadge, typeBadge, modeBadge);

      const timeEl = document.createElement('span');
      timeEl.className = 'timestamp';
      timeEl.textContent = formatRelative(notice.createdAt);
      timeEl.title = formatExactTime(notice.createdAt);

      top.append(badges, timeEl);
      card.appendChild(top);

      if (notice.title) {
        const titleEl = document.createElement('h3');
        titleEl.className = 'notice-card-title';
        titleEl.textContent = String(notice.title);
        card.appendChild(titleEl);
      }

      const bodyEl = document.createElement('p');
      bodyEl.className = 'confess-note';
      bodyEl.textContent = String(notice.message || '');
      card.appendChild(bodyEl);

      const actions = document.createElement('div');
      actions.className = 'action-grid';

      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'btn-action btn-mute';
      stopBtn.textContent = status === 'live' ? 'Stop' : 'Stopped';
      stopBtn.disabled = status !== 'live';
      stopBtn.addEventListener('click', async () => {
        await stopNotice(notice.id);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-action btn-danger';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        const ok = await showConfirm(
          'Delete Notice?',
          'Remove this notice from history and clear it immediately from open screens?',
          'Delete'
        );
        if (!ok) return;
        await deleteNotice(notice.id);
      });

      actions.append(stopBtn, delBtn);
      card.appendChild(actions);
      els.noticesList.appendChild(card);
    });
  }

  function renderAll() {
    updateCountsUI();
    renderReports();
    renderConfessions();
    renderBans();
    renderNotices();
  }

  async function loadOverview({ silent = false } = {}) {
    try {
      const { ok, data } = await adminFetch('/admin/api/overview');
      if (!ok) {
        if (!silent) showToast(data.error || 'Failed to load overview.');
        return;
      }
      state.counts = data.counts || state.counts;
      state.reports = Array.isArray(data.reports) ? data.reports : [];
      state.confessions = Array.isArray(data.confessions) ? data.confessions : [];
      state.bans = Array.isArray(data.bans) ? data.bans : [];
      state.notices = Array.isArray(data.notices) ? data.notices : [];
      if (els.storageModePill) {
        els.storageModePill.textContent = 'Storage: Memory (v1)';
      }
      renderAll();
      if (!silent) showToast('Overview refreshed.');
    } catch {
      // Handled inside adminFetch
    }
  }

  async function resolveReport(reportId) {
    try {
      const { ok, data } = await adminFetch(
        `/admin/api/reports/${encodeURIComponent(reportId)}/resolve`,
        { method: 'POST' }
      );
      if (!ok) {
        showToast(data.error || 'Could not resolve report.');
        return;
      }
      state.reports = state.reports.filter((r) => r.id !== reportId);
      updateCountsUI();
      renderReports();
      showToast('Report resolved.');
    } catch {
      // Handled
    }
  }

  async function deleteConfession(id) {
    try {
      const { ok, data } = await adminFetch(
        `/admin/api/confessions/${encodeURIComponent(id)}`,
        { method: 'DELETE' }
      );
      if (!ok) {
        showToast(data.error || 'Could not delete confession.');
        return;
      }
      state.confessions = state.confessions.filter((c) => c.id !== id);
      updateCountsUI();
      renderConfessions();
      showToast('Confession deleted.');
    } catch {
      // Handled
    }
  }

  async function applyBan({ clientId, durationMinutes, reason, type }) {
    try {
      const { ok, data } = await adminFetch('/admin/api/bans', {
        method: 'POST',
        body: JSON.stringify({ clientId, durationMinutes, reason, type }),
      });
      if (!ok) {
        showToast(data.error || 'Could not apply restriction.');
        return false;
      }
      const label = data.ban?.permanent
        ? 'Permanent ban applied.'
        : data.ban?.type === 'mute'
          ? `Muted for ${data.ban.remainingMin}m.`
          : `Banned for ${data.ban.remainingMin}m.`;
      showToast(label);
      await loadOverview({ silent: true });
      return true;
    } catch {
      return false;
    }
  }

  async function unbanClient(clientId) {
    try {
      const { ok, data } = await adminFetch(
        `/admin/api/bans/${encodeURIComponent(clientId)}`,
        { method: 'DELETE' }
      );
      if (!ok) {
        showToast(data.error || 'Could not unban user.');
        return;
      }
      state.bans = state.bans.filter((b) => b.clientId !== clientId);
      updateCountsUI();
      renderBans();
      showToast('Restriction lifted.');
    } catch {
      // Handled
    }
  }

  async function publishNotice(payload) {
    try {
      const { ok, data } = await adminFetch('/admin/api/notices', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!ok) {
        showToast(data.error || 'Could not publish notice.');
        return false;
      }
      showToast(`Notice sent to ${Number(data.reachedOnline) || 0} online now.`);
      await loadOverview({ silent: true });
      return true;
    } catch {
      return false;
    }
  }

  async function stopNotice(id) {
    try {
      const { ok, data } = await adminFetch(
        `/admin/api/notices/${encodeURIComponent(id)}/stop`,
        { method: 'POST' }
      );
      if (!ok) {
        showToast(data.error || 'Could not stop notice.');
        return;
      }
      showToast('Notice stopped.');
      await loadOverview({ silent: true });
    } catch {
      // Handled
    }
  }

  async function deleteNotice(id) {
    try {
      const { ok, data } = await adminFetch(
        `/admin/api/notices/${encodeURIComponent(id)}`,
        { method: 'DELETE' }
      );
      if (!ok) {
        showToast(data.error || 'Could not delete notice.');
        return;
      }
      state.notices = state.notices.filter((n) => n.id !== id);
      updateCountsUI();
      renderNotices();
      showToast('Notice deleted.');
    } catch {
      // Handled
    }
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    els.tabBtns.forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    Object.entries(els.tabPanels).forEach(([name, panel]) => {
      panel.classList.toggle('is-active', name === tabName);
    });
  }

  // Event Listeners
  els.togglePwBtn.addEventListener('click', () => {
    const isHidden = els.adminKeyInput.type === 'password';
    els.adminKeyInput.type = isHidden ? 'text' : 'password';
    els.togglePwBtn.setAttribute('aria-pressed', isHidden ? 'true' : 'false');
    els.togglePwBtn.setAttribute('aria-label', isHidden ? 'Hide admin key' : 'Show admin key');
    els.togglePwBtn.querySelector('.eye-open').hidden = isHidden;
    els.togglePwBtn.querySelector('.eye-closed').hidden = !isHidden;
  });

  els.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const key = els.adminKeyInput.value.trim();
    if (!key) {
      setLoginError('Please enter your admin key.');
      return;
    }
    setLoginError('');
    els.loginSubmitBtn.disabled = true;
    try {
      const res = await fetch('/admin/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setLoginError(data.error || 'Invalid admin key.');
        return;
      }
      saveKey(key);
      els.adminKeyInput.value = '';
      showDashboard();
      await loadOverview({ silent: true });
      showToast('Signed in.');
    } catch {
      setLoginError('Could not reach server. Check your connection.');
    } finally {
      els.loginSubmitBtn.disabled = false;
    }
  });

  els.refreshBtn.addEventListener('click', () => {
    void loadOverview({ silent: false });
  });

  els.logoutBtn.addEventListener('click', () => {
    clearKey();
    state.reports = [];
    state.confessions = [];
    state.bans = [];
    showLogin('');
    showToast('Logged out.');
  });

  els.tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab || 'reports');
    });
  });

  els.filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confessFilter = btn.dataset.filter || 'All';
      els.filterBtns.forEach((f) => {
        const active = f === btn;
        f.classList.toggle('is-active', active);
        f.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      renderConfessions();
    });
  });

  els.manualBanForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const clientId = els.banClientIdInput.value.trim();
    const selectedOpt = els.banDurationSelect.options[els.banDurationSelect.selectedIndex];
    const durationMinutes = Number(els.banDurationSelect.value);
    const type = selectedOpt?.dataset.type || (durationMinutes === 0 ? 'permanent' : 'ban');
    const reason = els.banReasonInput.value.trim();

    if (durationMinutes === 0) {
      const ok = await showConfirm(
        'Permanent Ban?',
        `Permanently ban ${shortId(clientId)} and disconnect any active sessions?`,
        'Perm Ban'
      );
      if (!ok) return;
    }

    const done = await applyBan({ clientId, durationMinutes, reason, type });
    if (done) {
      els.banClientIdInput.value = '';
      els.banReasonInput.value = '';
    }
  });

  // Notice Composer Events
  els.noticeTypeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.noticeType = btn.dataset.noticeType || 'info';
      els.noticeTypeBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    });
  });

  if (els.noticeMessageInput && els.noticeCharCount) {
    els.noticeMessageInput.addEventListener('input', () => {
      els.noticeCharCount.textContent = `${els.noticeMessageInput.value.length}/280`;
    });
  }

  if (els.noticeForm) {
    els.noticeForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = els.noticeTitleInput.value.trim();
      const message = els.noticeMessageInput.value.trim();
      const type = state.noticeType;
      const displayMode = els.noticeModeSelect.value;
      const durationHours = Number(els.noticeExpirySelect.value);
      const replaceExisting = els.noticeReplaceCheckbox.checked;

      if (message.length < 2) {
        showToast('Write a notice message first.');
        return;
      }

      if (type === 'urgent' || displayMode === 'popup') {
        const onlineCount = Number(state.counts.online) || 0;
        const ok = await showConfirm(
          `Send ${type.toUpperCase()} ${displayMode === 'popup' ? 'Pop-up' : 'Banner'}?`,
          `This will broadcast immediately to ${onlineCount} online user(s) and future visitors.`,
          'Send Now'
        );
        if (!ok) return;
      }

      els.noticeSubmitBtn.disabled = true;
      try {
        const done = await publishNotice({
          title,
          message,
          type,
          displayMode,
          durationHours,
          replaceExisting,
        });
        if (done) {
          els.noticeTitleInput.value = '';
          els.noticeMessageInput.value = '';
          els.noticeCharCount.textContent = '0/280';
        }
      } finally {
        els.noticeSubmitBtn.disabled = false;
      }
    });
  }

  // Boot: restore sessionStorage key if present
  const saved = readSavedKey();
  if (saved) {
    state.adminKey = saved;
    showDashboard();
    void loadOverview({ silent: true });
  } else {
    showLogin('');
  }
})();

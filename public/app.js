/* JGCIAN Strangers — Ultra-lightweight CGNAT-resilient real-time client */
(() => {
  'use strict';

  const STORAGE_CLIENT_ID_KEY = 'jgcian_client_id_v1';
  const STORAGE_INVITE_HASH_KEY = 'jgcian_invite_hash_v1';
  const STORAGE_DISMISSED_NOTICES_KEY = 'jgc_dismissed_notices';

  const NOTICE_TYPE_LABELS = {
    info: 'Info',
    warning: 'Warning',
    urgent: 'Urgent',
  };

  function loadDismissedNotices() {
    try {
      const raw = localStorage.getItem(STORAGE_DISMISSED_NOTICES_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return new Set();
      return new Set(parsed.filter((item) => typeof item === 'string' && item.length > 0).slice(-50));
    } catch {
      return new Set();
    }
  }

  function saveDismissedNotice(id) {
    if (!id) return;
    state.dismissedNoticeIds.add(id);
    const trimmed = Array.from(state.dismissedNoticeIds).slice(-50);
    state.dismissedNoticeIds = new Set(trimmed);
    try {
      localStorage.setItem(STORAGE_DISMISSED_NOTICES_KEY, JSON.stringify(trimmed));
    } catch {
      // Ignore storage access restrictions
    }
  }

  function getOrCreateClientId() {
    try {
      const existing = localStorage.getItem(STORAGE_CLIENT_ID_KEY);
      if (existing && /^[a-zA-Z0-9_-]{12,64}$/.test(existing)) {
        return existing;
      }
    } catch {
      // Ignore storage access restrictions
    }

    let generated = '';
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      generated = window.crypto.randomUUID();
    } else if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      generated = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    } else {
      generated = `cid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    }

    try {
      localStorage.setItem(STORAGE_CLIENT_ID_KEY, generated);
    } catch {
      // Ephemeral fallback if storage is blocked
    }
    return generated;
  }

  const state = {
    clientId: getOrCreateClientId(),
    activeView: 'home',
    alias: 'Anonymous',
    online: 0,
    lobbyCount: 0,
    queueCount: 0,
    isPeakHour: false,
    roomId: null,
    partnerAlias: '',
    isSearching: false,
    searchTimerId: null,
    searchStartedAt: 0,
    typingTimeoutId: null,
    lastTypingSent: 0,
    confessTag: 'Confession',
    confessFilter: 'All',
    inLobby: false,
    seenLobbyIds: new Set(),
    seenChatIds: new Set(),
    confessions: new Map(),
    likedIds: new Set(),
    inviteHash: '',
    activeNotice: null,
    dismissedNoticeIds: loadDismissedNotices(),
  };

  // DOM Cache
  const els = {
    brandHomeBtn: document.getElementById('brand-home-btn'),
    onlineCount: document.getElementById('online-count'),
    healthDot: document.getElementById('health-dot'),
    connPill: document.getElementById('conn-pill'),
    connPillText: document.getElementById('conn-pill-text'),
    addaState: document.getElementById('adda-state'),
    startRandomBtn: document.getElementById('start-random-btn'),
    openLobbyBtn: document.getElementById('open-lobby-btn'),
    lobbyCardCount: document.getElementById('lobby-card-count'),
    safetyRulesLink: document.getElementById('safety-rules-link'),
    rulesBackChatBtn: document.getElementById('rules-back-chat-btn'),

    views: {
      home: document.getElementById('view-home'),
      searching: document.getElementById('view-searching'),
      chat: document.getElementById('view-chat'),
      lobby: document.getElementById('view-lobby'),
      confess: document.getElementById('view-confess'),
      rules: document.getElementById('view-rules'),
    },

    dockItems: Array.from(document.querySelectorAll('.dock-item')),

    searchCriteriaText: document.getElementById('search-criteria-text'),
    searchTimer: document.getElementById('search-timer'),
    searchQueueCount: document.getElementById('search-queue-count'),
    cancelSearchBtn: document.getElementById('cancel-search-btn'),
    searchToLobbyBtn: document.getElementById('search-to-lobby-btn'),

    partnerAvatar: document.getElementById('partner-avatar'),
    partnerName: document.getElementById('partner-name'),
    partnerSub: document.getElementById('partner-sub'),
    chatMessages: document.getElementById('chat-messages'),
    chatTyping: document.getElementById('chat-typing'),
    chatForm: document.getElementById('chat-form'),
    chatInput: document.getElementById('chat-input'),
    nextStrangerBtn: document.getElementById('next-stranger-btn'),
    leaveChatBtn: document.getElementById('leave-chat-btn'),

    myAliasLabel: document.getElementById('my-alias-label'),
    lobbyActiveBadge: document.getElementById('lobby-active-badge'),
    lobbyMessages: document.getElementById('lobby-messages'),
    lobbyForm: document.getElementById('lobby-form'),
    lobbyInput: document.getElementById('lobby-input'),

    confessCountChip: document.getElementById('confess-count-chip'),
    confessFilterBtns: Array.from(document.querySelectorAll('[data-confess-filter]')),
    openConfessFab: document.getElementById('open-confess-fab'),
    confessDialog: document.getElementById('confess-dialog'),
    closeConfessDialogBtn: document.getElementById('close-confess-dialog-btn'),
    confessForm: document.getElementById('confess-form'),
    confessInput: document.getElementById('confess-input'),
    confessCounter: document.getElementById('confess-counter'),
    confessFeedback: document.getElementById('confess-feedback'),
    confessFeed: document.getElementById('confess-feed'),
    confessTags: Array.from(document.querySelectorAll('[data-confess-tag]')),

    reportChatBtn: document.getElementById('report-chat-btn'),
    reportDialog: document.getElementById('report-dialog'),
    closeReportDialogBtn: document.getElementById('close-report-dialog-btn'),
    reportReasonBtns: Array.from(document.querySelectorAll('[data-report-reason]')),
    reportFeedback: document.getElementById('report-feedback'),

    inviteGate: document.getElementById('invite-gate'),
    inviteGateForm: document.getElementById('invite-gate-form'),
    inviteCodeInput: document.getElementById('invite-code-input'),
    inviteFeedback: document.getElementById('invite-feedback'),

    appShell: document.querySelector('.app-shell'),
    noticeBanner: document.getElementById('notice-banner'),
    noticeBannerTitle: document.getElementById('notice-banner-title'),
    noticeBannerMessage: document.getElementById('notice-banner-message'),
    noticeBannerClose: document.getElementById('notice-banner-close'),
    noticePopupDialog: document.getElementById('notice-popup-dialog'),
    noticePopupCard: document.getElementById('notice-popup-card'),
    noticePopupBadge: document.getElementById('notice-popup-badge'),
    noticePopupTitle: document.getElementById('notice-popup-title'),
    noticePopupMessage: document.getElementById('notice-popup-message'),
    noticePopupClose: document.getElementById('notice-popup-close'),
    noticePopupX: document.getElementById('notice-popup-x'),

    toast: document.getElementById('toast'),
  };

  function normalizeNoticeType(raw) {
    const val = typeof raw === 'string' ? raw.toLowerCase() : 'info';
    if (val === 'warning' || val === 'urgent') return val;
    return 'info';
  }

  function clearActiveNotice(targetId) {
    if (targetId && state.activeNotice && state.activeNotice.id !== targetId) {
      return;
    }
    state.activeNotice = null;
    if (els.noticeBanner) els.noticeBanner.hidden = true;
    if (els.appShell) els.appShell.classList.remove('has-notice-banner');
    if (els.noticePopupDialog && els.noticePopupDialog.open) {
      els.noticePopupDialog.close();
    } else if (els.noticePopupDialog && els.noticePopupDialog.hasAttribute('open')) {
      els.noticePopupDialog.removeAttribute('open');
    }
  }

  function renderActiveNotice(notice, { isLiveBroadcast = false } = {}) {
    if (!notice || !notice.id || !notice.message) {
      clearActiveNotice(null);
      return;
    }
    if (state.dismissedNoticeIds.has(notice.id)) {
      clearActiveNotice(notice.id);
      return;
    }

    const type = normalizeNoticeType(notice.type);
    const mode =
      String(notice.displayMode || notice.display_mode || 'banner').toLowerCase() === 'popup'
        ? 'popup'
        : 'banner';
    const title = typeof notice.title === 'string' ? notice.title.trim() : '';
    const message = String(notice.message).trim();
    if (!message) {
      clearActiveNotice(null);
      return;
    }

    const isNewNotice = !state.activeNotice || state.activeNotice.id !== notice.id;
    state.activeNotice = { id: notice.id, type, mode, title, message };

    if (mode === 'popup') {
      if (els.noticeBanner) els.noticeBanner.hidden = true;
      if (els.appShell) els.appShell.classList.remove('has-notice-banner');

      if (els.noticePopupCard) {
        els.noticePopupCard.classList.remove('type-info', 'type-warning', 'type-urgent');
        els.noticePopupCard.classList.add(`type-${type}`);
      }
      if (els.noticePopupBadge) {
        els.noticePopupBadge.textContent = NOTICE_TYPE_LABELS[type] || 'Info';
      }
      if (els.noticePopupTitle) {
        els.noticePopupTitle.textContent = title || 'Campus Notice';
      }
      if (els.noticePopupMessage) {
        els.noticePopupMessage.textContent = message;
      }

      if (els.noticePopupDialog && !els.noticePopupDialog.open) {
        if (typeof els.noticePopupDialog.showModal === 'function') {
          els.noticePopupDialog.showModal();
        } else {
          els.noticePopupDialog.setAttribute('open', '');
        }
        if (els.noticePopupClose && typeof els.noticePopupClose.focus === 'function') {
          els.noticePopupClose.focus();
        }
      }

      if (isLiveBroadcast && isNewNotice && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(120);
        } catch {
          // Ignore vibrate restrictions
        }
      }
      return;
    }

    // Banner mode
    if (els.noticePopupDialog && els.noticePopupDialog.open) {
      els.noticePopupDialog.close();
    } else if (els.noticePopupDialog && els.noticePopupDialog.hasAttribute('open')) {
      els.noticePopupDialog.removeAttribute('open');
    }

    if (els.noticeBanner) {
      els.noticeBanner.classList.remove('type-info', 'type-warning', 'type-urgent');
      els.noticeBanner.classList.add(`type-${type}`);
      els.noticeBanner.hidden = false;
    }
    if (els.appShell) els.appShell.classList.add('has-notice-banner');

    if (els.noticeBannerTitle) {
      if (title) {
        els.noticeBannerTitle.textContent = title;
        els.noticeBannerTitle.hidden = false;
      } else {
        els.noticeBannerTitle.textContent = '';
        els.noticeBannerTitle.hidden = true;
      }
    }
    if (els.noticeBannerMessage) {
      els.noticeBannerMessage.textContent = message;
    }
  }

  function dismissCurrentNotice() {
    if (state.activeNotice && state.activeNotice.id) {
      saveDismissedNotice(state.activeNotice.id);
    }
    clearActiveNotice(null);
  }

  let toastTimer = null;
  function showToast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2600);
  }

  function setConnPill(visible, text = 'Reconnecting...') {
    if (!els.connPill) return;
    els.connPill.hidden = !visible;
    if (visible && els.connPillText) {
      els.connPillText.textContent = text;
    }
  }

  function setHealthStatus(status, pillText) {
    const dot = els.healthDot;
    dot.classList.remove('is-online', 'is-offline', 'is-connecting');
    if (status === 'online') {
      dot.classList.add('is-online');
      dot.setAttribute('aria-label', 'Connected to server');
      dot.setAttribute('title', 'Connected');
      setConnPill(false);
    } else if (status === 'offline') {
      dot.classList.add('is-offline');
      dot.setAttribute('aria-label', 'Disconnected from server');
      dot.setAttribute('title', 'Reconnecting');
      setConnPill(true, pillText || 'Reconnecting...');
    } else {
      dot.classList.add('is-connecting');
      dot.setAttribute('aria-label', 'Connecting to server');
      dot.setAttribute('title', 'Connecting');
      setConnPill(false);
    }
  }

  function updateAddaBanner() {
    els.addaState.textContent = state.isPeakHour ? 'Live Now' : 'Nightly';
    els.addaState.classList.toggle('is-live', state.isPeakHour);
  }

  function updatePresenceUI() {
    els.onlineCount.textContent = String(state.online);
    els.lobbyCardCount.textContent = `${state.lobbyCount} active`;
    els.lobbyActiveBadge.textContent = `${state.lobbyCount} in room`;
    els.searchQueueCount.textContent = String(Math.max(1, state.queueCount));
    updateAddaBanner();
  }

  function formatTime(ts) {
    const d = new Date(ts || Date.now());
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatRelative(ts) {
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'Just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    return `${Math.floor(diffHr / 24)}d ago`;
  }

  function startSearchTimer() {
    stopSearchTimer();
    state.searchStartedAt = Date.now();
    els.searchTimer.textContent = '00:00';
    state.searchTimerId = setInterval(() => {
      const elapsed = Math.floor((Date.now() - state.searchStartedAt) / 1000);
      const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const secs = String(elapsed % 60).padStart(2, '0');
      els.searchTimer.textContent = `${mins}:${secs}`;
    }, 1000);
  }

  function stopSearchTimer() {
    if (state.searchTimerId) {
      clearInterval(state.searchTimerId);
      state.searchTimerId = null;
    }
  }

  function setActiveDock(tabName) {
    els.dockItems.forEach((btn) => {
      const isMatch = btn.dataset.tab === tabName;
      btn.classList.toggle('is-active', isMatch);
      if (isMatch) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });
  }

  function switchView(viewName) {
    if (!els.views[viewName]) return;

    const leavingLobby = state.activeView === 'lobby' && viewName !== 'lobby';
    const enteringLobby = viewName === 'lobby' && state.activeView !== 'lobby';

    Object.entries(els.views).forEach(([key, section]) => {
      section.classList.toggle('is-active', key === viewName);
    });

    state.activeView = viewName;

    if (viewName === 'home' || viewName === 'searching' || viewName === 'chat') {
      setActiveDock('chat');
    } else {
      setActiveDock(viewName);
    }

    if (leavingLobby && state.inLobby && socket) {
      state.inLobby = false;
      socket.emit('lobby:leave');
    }
    if (enteringLobby && socket) {
      state.inLobby = true;
      socket.emit('lobby:join');
    }
    if (viewName === 'confess' && socket) {
      socket.emit('confess:list', { category: state.confessFilter });
    }

    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  // Safe DOM Message Builders (no innerHTML for user content)
  function appendMessageBubble(container, { text, senderType, alias, ts }) {
    const row = document.createElement('div');
    row.className = `bubble-row is-${senderType}`;

    if (senderType === 'other' && alias) {
      const senderEl = document.createElement('span');
      senderEl.className = 'bubble-sender';
      senderEl.textContent = alias;
      row.appendChild(senderEl);
    }

    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = text;
    row.appendChild(bubble);

    if (senderType !== 'system' && ts) {
      const timeEl = document.createElement('span');
      timeEl.className = 'bubble-time';
      timeEl.textContent = formatTime(ts);
      row.appendChild(timeEl);
    }

    container.appendChild(row);
    container.scrollTop = container.scrollHeight;
  }

  function renderConfessionCard(item) {
    const card = document.createElement('article');
    card.className = 'glass-card confess-card';
    card.dataset.confessId = item.id;

    const meta = document.createElement('div');
    meta.className = 'confess-meta';

    const tag = document.createElement('span');
    const tagSlug = String(item.tag || 'Confession').toLowerCase();
    tag.className = `confess-tag-pill tag-${tagSlug}`;
    tag.textContent = item.tag;

    const time = document.createElement('span');
    time.textContent = formatRelative(item.ts);

    meta.append(tag, time);

    const text = document.createElement('p');
    text.className = 'confess-text';
    text.textContent = item.text;

    const actions = document.createElement('div');
    actions.className = 'confess-actions';

    const likeBtn = document.createElement('button');
    likeBtn.type = 'button';
    const liked = Boolean(item.likedByMe || state.likedIds.has(item.id));
    likeBtn.className = liked ? 'like-btn is-liked' : 'like-btn';
    likeBtn.setAttribute('aria-label', `${liked ? 'Remove heart' : 'Heart'} confession (${item.likes})`);
    likeBtn.setAttribute('aria-pressed', liked ? 'true' : 'false');

    const heartSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    heartSvg.setAttribute('viewBox', '0 0 20 20');
    heartSvg.setAttribute('width', '15');
    heartSvg.setAttribute('height', '15');
    heartSvg.setAttribute('fill', liked ? 'currentColor' : 'none');
    heartSvg.setAttribute('aria-hidden', 'true');

    const heartPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    heartPath.setAttribute(
      'd',
      'M10 16.5C10 16.5 3.5 12.6 3.5 7.7C3.5 5.6 5.1 4 7 4C8.3 4 9.4 4.7 10 5.7C10.6 4.7 11.7 4 13 4C14.9 4 16.5 5.6 16.5 7.7C16.5 12.6 10 16.5 10 16.5Z'
    );
    heartPath.setAttribute('stroke', 'currentColor');
    heartPath.setAttribute('stroke-width', '1.75');
    heartPath.setAttribute('stroke-linejoin', 'round');
    heartSvg.appendChild(heartPath);

    const countSpan = document.createElement('span');
    countSpan.className = 'like-count';
    countSpan.textContent = String(item.likes);

    likeBtn.append(heartSvg, countSpan);
    likeBtn.addEventListener('click', () => {
      if (!socket || !socket.connected) {
        showToast('Offline — reconnecting...');
        return;
      }
      socket.emit('confess:like', { id: item.id }, (res) => {
        if (!res || !res.ok) return;
        item.likes = Number(res.likes) || 0;
        item.likedByMe = Boolean(res.likedByMe);
        if (item.likedByMe) state.likedIds.add(item.id);
        else state.likedIds.delete(item.id);
        likeBtn.classList.toggle('is-liked', item.likedByMe);
        likeBtn.setAttribute('aria-pressed', item.likedByMe ? 'true' : 'false');
        likeBtn.setAttribute('aria-label', `${item.likedByMe ? 'Remove heart' : 'Heart'} confession (${item.likes})`);
        heartSvg.setAttribute('fill', item.likedByMe ? 'currentColor' : 'none');
        countSpan.textContent = String(item.likes);
      });
    });

    actions.appendChild(likeBtn);
    card.append(meta, text, actions);
    return card;
  }

  function renderConfessionsFeed() {
    els.confessFeed.textContent = '';
    const allItems = Array.from(state.confessions.values()).sort((a, b) => b.ts - a.ts);
    const items =
      state.confessFilter === 'All'
        ? allItems
        : allItems.filter((item) => item.tag === state.confessFilter);

    if (els.confessCountChip) {
      els.confessCountChip.textContent = `${items.length} ${items.length === 1 ? 'note' : 'notes'}`;
    }

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'glass-card confess-card';
      const p = document.createElement('p');
      p.className = 'section-sub';
      p.textContent =
        state.confessFilter === 'All'
          ? 'No notes yet. Tap + to share the first anonymous thought.'
          : `No ${state.confessFilter} notes yet. Tap + to post one.`;
      empty.appendChild(p);
      els.confessFeed.appendChild(empty);
      return;
    }
    items.forEach((item) => {
      els.confessFeed.appendChild(renderConfessionCard(item));
    });
  }

  function resetChatUI() {
    state.seenChatIds.clear();
    els.chatMessages.textContent = '';
    els.chatTyping.hidden = true;
  }

  function startMatch() {
    if (!socket || !socket.connected) {
      showToast('Reconnecting to server… try again in a second.');
      return;
    }
    resetChatUI();
    state.isSearching = true;
    els.searchCriteriaText.textContent = 'Pairing you with an anonymous stranger';

    switchView('searching');
    startSearchTimer();

    socket.emit('match:start');
  }

  // Socket.io Setup (initialized after optional campus access gate check)
  let socket = null;
  let hasConnectedOnce = false;
  let coldStartTimerId = null;
  let coldStartBannerActive = false;

  const COLD_START_MESSAGE =
    'Waking up campus server... first load may take 30–50 seconds.';

  function startColdStartTimer() {
    if (hasConnectedOnce || coldStartTimerId !== null) return;
    coldStartTimerId = setTimeout(() => {
      coldStartTimerId = null;
      if (!hasConnectedOnce) {
        coldStartBannerActive = true;
        setConnPill(true, COLD_START_MESSAGE);
      }
    }, 2000);
  }

  function clearColdStartTimer(hidePill = false) {
    if (coldStartTimerId !== null) {
      clearTimeout(coldStartTimerId);
      coldStartTimerId = null;
    }
    if (hidePill && coldStartBannerActive) {
      coldStartBannerActive = false;
      setConnPill(false);
    } else if (!hidePill) {
      coldStartBannerActive = false;
    }
  }

  function showInviteGate(message) {
    if (!els.inviteGate) return;
    els.inviteGate.hidden = false;
    if (els.inviteFeedback) {
      if (message) {
        els.inviteFeedback.textContent = message;
        els.inviteFeedback.hidden = false;
      } else {
        els.inviteFeedback.hidden = true;
      }
    }
    if (els.inviteCodeInput) {
      els.inviteCodeInput.focus();
    }
  }

  function hideInviteGate() {
    if (!els.inviteGate) return;
    els.inviteGate.hidden = true;
    if (els.inviteFeedback) {
      els.inviteFeedback.hidden = true;
    }
  }

  function bindSocketEvents(sock) {
    sock.on('connect', () => {
      hasConnectedOnce = true;
      clearColdStartTimer(true);
      setHealthStatus('online');
      sock.emit('app:sync');
      if (state.inLobby) {
        sock.emit('lobby:join');
      }
    });

    sock.on('disconnect', (reason) => {
      if (reason !== 'io client disconnect') {
        setHealthStatus(
          'offline',
          coldStartBannerActive ? COLD_START_MESSAGE : 'Reconnecting...'
        );
      }
    });

    sock.on('connect_error', (err) => {
      const msg = err && typeof err.message === 'string' ? err.message : '';
      if (msg.includes('Invite code required')) {
        try {
          localStorage.removeItem(STORAGE_INVITE_HASH_KEY);
        } catch {
          // Ignore storage restrictions
        }
        state.inviteHash = '';
        sock.disconnect();
        clearColdStartTimer(false);
        setHealthStatus('offline', 'Locked');
        showInviteGate('Please enter the current weekly college code.');
      } else if (msg.toLowerCase().includes('banned')) {
        sock.disconnect();
        clearColdStartTimer(false);
        setHealthStatus('offline', 'Banned');
        showToast(msg);
      } else if (msg.includes('Too many open tabs')) {
        clearColdStartTimer(false);
        setHealthStatus('offline', 'Max 2 tabs open');
        showToast(msg);
      } else {
        setHealthStatus(
          'offline',
          coldStartBannerActive ? COLD_START_MESSAGE : 'Reconnecting...'
        );
      }
    });

    sock.on('moderation:muted', (data) => {
      state.isSearching = false;
      stopSearchTimer();
      state.roomId = null;
      els.chatTyping.hidden = true;
      if (els.reportDialog && els.reportDialog.open) {
        els.reportDialog.close();
      }
      showToast(data?.message || 'You have been temporarily muted.');
      switchView('home');
    });

    sock.on('moderation:banned', (data) => {
      state.isSearching = false;
      stopSearchTimer();
      state.roomId = null;
      els.chatTyping.hidden = true;
      if (els.reportDialog && els.reportDialog.open) {
        els.reportDialog.close();
      }
      setHealthStatus('offline', 'Banned');
      showToast(data?.message || 'You have been banned from JGCIAN Strangers.');
      switchView('home');
    });

    sock.on('app:init', (payload) => {
      if (payload.clientId && payload.clientId !== state.clientId) {
        state.clientId = payload.clientId;
        try {
          localStorage.setItem(STORAGE_CLIENT_ID_KEY, payload.clientId);
        } catch {
          // Ignore
        }
      }
      state.alias = payload.alias || state.alias;
      els.myAliasLabel.textContent = state.alias;
      state.online = Number(payload.online) || 0;
      state.lobbyCount = Number(payload.lobby) || 0;
      state.queueCount = Number(payload.queue) || 0;
      state.isPeakHour = Boolean(payload.isPeakHour);
      updatePresenceUI();

      if (Array.isArray(payload.lobbyMessages)) {
        payload.lobbyMessages.forEach((msg) => {
          if (state.seenLobbyIds.has(msg.id)) return;
          state.seenLobbyIds.add(msg.id);
          appendMessageBubble(els.lobbyMessages, {
            text: msg.text,
            senderType: msg.isSystem ? 'system' : msg.alias === state.alias ? 'me' : 'other',
            alias: msg.alias,
            ts: msg.ts,
          });
        });
      }

      if (Array.isArray(payload.confessions)) {
        state.confessions.clear();
        state.likedIds.clear();
        payload.confessions.forEach((item) => {
          state.confessions.set(item.id, item);
          if (item.likedByMe) state.likedIds.add(item.id);
        });
        renderConfessionsFeed();
      }
    });

    sock.on('presence:update', (data) => {
      state.online = Number(data.online) || 0;
      state.lobbyCount = Number(data.lobby) || 0;
      state.queueCount = Number(data.queue) || 0;
      if (typeof data.isPeakHour === 'boolean') {
        state.isPeakHour = data.isPeakHour;
      }
      updatePresenceUI();
    });

    sock.on('match:searching', (data) => {
      state.queueCount = Number(data.queuePosition) || 1;
      updatePresenceUI();
    });

    sock.on('match:cancelled', () => {
      state.isSearching = false;
      stopSearchTimer();
    });

    sock.on('match:found', (data) => {
      state.isSearching = false;
      stopSearchTimer();
      state.roomId = data.roomId;
      state.partnerAlias = data.partnerAlias || 'Campus Stranger';
      resetChatUI();

      els.partnerAvatar.textContent = state.partnerAlias.charAt(0).toUpperCase();
      els.partnerName.textContent = state.partnerAlias;
      els.partnerSub.textContent = 'Anonymous · Connected';

      appendMessageBubble(els.chatMessages, {
        text: `Matched with ${state.partnerAlias}. Keep it kind & anonymous.`,
        senderType: 'system',
      });

      switchView('chat');
      els.chatInput.focus();
    });

    sock.on('chat:rejoined', (data) => {
      state.isSearching = false;
      stopSearchTimer();
      state.roomId = data.roomId;
      state.partnerAlias = data.partnerAlias || state.partnerAlias || 'Campus Stranger';

      els.partnerAvatar.textContent = state.partnerAlias.charAt(0).toUpperCase();
      els.partnerName.textContent = state.partnerAlias;
      els.partnerSub.textContent = 'Anonymous · Connected';

      if (Array.isArray(data.missedMessages)) {
        data.missedMessages.forEach((msg) => {
          if (state.seenChatIds.has(msg.id)) return;
          state.seenChatIds.add(msg.id);
          appendMessageBubble(els.chatMessages, {
            text: msg.text,
            senderType: msg.sender === 'me' ? 'me' : 'other',
            alias: msg.sender === 'me' ? undefined : (msg.alias || state.partnerAlias),
            ts: msg.ts,
          });
        });
      }

      showToast('Back in your chat room.');
      if (state.activeView !== 'chat') {
        switchView('chat');
      }
    });

    sock.on('chat:partner_reconnecting', (data) => {
      els.chatTyping.hidden = true;
      els.partnerSub.textContent = 'Signal dropped · Reconnecting...';
      appendMessageBubble(els.chatMessages, {
        text: data?.message || "Partner's signal dropped. Reconnecting...",
        senderType: 'system',
      });
    });

    sock.on('chat:partner_reconnected', () => {
      els.partnerSub.textContent = 'Anonymous · Connected';
      appendMessageBubble(els.chatMessages, {
        text: 'Partner reconnected.',
        senderType: 'system',
      });
    });

    sock.on('chat:message', (msg) => {
      if (state.seenChatIds.has(msg.id)) return;
      state.seenChatIds.add(msg.id);
      els.chatTyping.hidden = true;
      appendMessageBubble(els.chatMessages, {
        text: msg.text,
        senderType: 'other',
        alias: msg.alias || state.partnerAlias,
        ts: msg.ts,
      });
    });

    sock.on('chat:typing', (data) => {
      els.chatTyping.hidden = !data.isTyping;
      clearTimeout(state.typingTimeoutId);
      if (data.isTyping) {
        state.typingTimeoutId = setTimeout(() => {
          els.chatTyping.hidden = true;
        }, 2800);
      }
    });

    sock.on('chat:partner_left', () => {
      state.roomId = null;
      els.chatTyping.hidden = true;
      els.partnerSub.textContent = 'Disconnected';
      appendMessageBubble(els.chatMessages, {
        text: 'Stranger left the chat. Tap Next to meet someone new.',
        senderType: 'system',
      });
    });

    sock.on('chat:left', () => {
      state.roomId = null;
      els.chatTyping.hidden = true;
    });

    sock.on('lobby:history', (data) => {
      if (Array.isArray(data.messages)) {
        data.messages.forEach((msg) => {
          if (state.seenLobbyIds.has(msg.id)) return;
          state.seenLobbyIds.add(msg.id);
          appendMessageBubble(els.lobbyMessages, {
            text: msg.text,
            senderType: msg.isSystem ? 'system' : msg.alias === state.alias ? 'me' : 'other',
            alias: msg.alias,
            ts: msg.ts,
          });
        });
      }
      if (typeof data.activeCount === 'number') {
        state.lobbyCount = data.activeCount;
        updatePresenceUI();
      }
    });

    sock.on('lobby:message', (msg) => {
      if (state.seenLobbyIds.has(msg.id)) return;
      state.seenLobbyIds.add(msg.id);
      appendMessageBubble(els.lobbyMessages, {
        text: msg.text,
        senderType: msg.isSystem ? 'system' : msg.alias === state.alias ? 'me' : 'other',
        alias: msg.alias,
        ts: msg.ts,
      });
    });

    sock.on('confess:list', (list) => {
      if (!Array.isArray(list)) return;
      if (state.confessFilter === 'All') {
        state.confessions.clear();
      }
      list.forEach((item) => {
        state.confessions.set(item.id, item);
        if (item.likedByMe) state.likedIds.add(item.id);
        else state.likedIds.delete(item.id);
      });
      renderConfessionsFeed();
    });

    sock.on('confess:created', (item) => {
      if (!item || !item.id || state.confessions.has(item.id)) return;
      state.confessions.set(item.id, item);
      renderConfessionsFeed();
    });

    sock.on('confess:updated', (data) => {
      const existing = state.confessions.get(data.id);
      if (!existing) return;
      existing.likes = Number(data.likes) || 0;
      const card = els.confessFeed.querySelector(`[data-confess-id="${CSS.escape(data.id)}"]`);
      if (card) {
        const countEl = card.querySelector('.like-count');
        const btn = card.querySelector('.like-btn');
        if (countEl) countEl.textContent = String(existing.likes);
        const liked = Boolean(existing.likedByMe || state.likedIds.has(existing.id));
        if (btn) btn.setAttribute('aria-label', `${liked ? 'Remove heart' : 'Heart'} confession (${existing.likes})`);
      }
    });

    sock.on('confession_deleted', (data) => {
      if (!data || !data.id) return;
      state.confessions.delete(data.id);
      state.likedIds.delete(data.id);
      renderConfessionsFeed();
    });

    sock.on('active_notice', (notice) => {
      if (notice && notice.id) {
        renderActiveNotice(notice, { isLiveBroadcast: false });
      } else {
        clearActiveNotice(null);
      }
    });

    sock.on('notice_published', (notice) => {
      if (notice && notice.id) {
        renderActiveNotice(notice, { isLiveBroadcast: true });
      }
    });

    sock.on('notice_cleared', (data) => {
      clearActiveNotice(data && data.id ? data.id : null);
    });
  }

  function connectSocket() {
    if (typeof window.io !== 'function') {
      clearColdStartTimer(false);
      setHealthStatus('offline', 'Reconnecting...');
      return;
    }

    startColdStartTimer();

    if (socket) {
      socket.auth = { clientId: state.clientId, inviteHash: state.inviteHash };
      if (!socket.connected) {
        socket.connect();
      }
      return;
    }

    socket = window.io({
      auth: { clientId: state.clientId, inviteHash: state.inviteHash },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 800,
      reconnectionDelayMax: 4000,
      timeout: 10000,
    });
    bindSocketEvents(socket);
  }

  async function bootstrap() {
    startColdStartTimer();
    try {
      const res = await fetch('/api/gate-status', { cache: 'no-store' });
      if (!res.ok) {
        connectSocket();
        return;
      }
      const data = await res.json();
      if (!data.required) {
        hideInviteGate();
        connectSocket();
        return;
      }

      let savedHash = '';
      try {
        savedHash = localStorage.getItem(STORAGE_INVITE_HASH_KEY) || '';
      } catch {
        // Ignore storage restrictions
      }

      if (savedHash && data.codeHash && savedHash === data.codeHash) {
        state.inviteHash = savedHash;
        hideInviteGate();
        connectSocket();
      } else {
        clearColdStartTimer(false);
        setHealthStatus('offline', 'Locked');
        showInviteGate('');
      }
    } catch {
      // Offline fallback: attempt socket connection (server enforces gate if enabled)
      connectSocket();
    }
  }

  // Event Listeners — Network online/offline hints for fluctuating mobile data
  window.addEventListener('offline', () => {
    setHealthStatus('offline', 'Reconnecting...');
  });

  window.addEventListener('online', () => {
    if (socket && !socket.connected) {
      setConnPill(true, 'Reconnecting...');
      socket.connect();
    }
  });

  // Event Listeners — Home CTAs & Navigation
  els.brandHomeBtn.addEventListener('click', () => {
    if (state.roomId) {
      switchView('chat');
    } else if (state.isSearching) {
      switchView('searching');
    } else {
      switchView('home');
    }
  });

  els.startRandomBtn.addEventListener('click', () => {
    startMatch();
  });

  els.openLobbyBtn.addEventListener('click', () => switchView('lobby'));
  els.safetyRulesLink.addEventListener('click', () => switchView('rules'));
  els.rulesBackChatBtn.addEventListener('click', () => {
    if (state.roomId) switchView('chat');
    else if (state.isSearching) switchView('searching');
    else switchView('home');
  });

  els.dockItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      if (tab === 'chat') {
        if (state.roomId) switchView('chat');
        else if (state.isSearching) switchView('searching');
        else switchView('home');
      } else {
        switchView(tab);
      }
    });
  });

  // Event Listeners — Searching
  els.cancelSearchBtn.addEventListener('click', () => {
    state.isSearching = false;
    stopSearchTimer();
    if (socket) socket.emit('match:cancel');
    switchView('home');
  });

  els.searchToLobbyBtn.addEventListener('click', () => {
    state.isSearching = false;
    stopSearchTimer();
    if (socket) socket.emit('match:cancel');
    switchView('lobby');
  });

  // Event Listeners — Active Chat
  els.chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.chatInput.value.trim();
    if (!text) return;
    if (!state.roomId || !socket || !socket.connected) {
      showToast('Waiting to reconnect…');
      return;
    }

    socket.emit('chat:message', { text }, (res) => {
      if (!res || !res.ok) {
        showToast(res?.error || 'Could not send message.');
        return;
      }
      if (!state.seenChatIds.has(res.message.id)) {
        state.seenChatIds.add(res.message.id);
        appendMessageBubble(els.chatMessages, {
          text: res.message.text,
          senderType: 'me',
          ts: res.message.ts,
        });
      }
      els.chatInput.value = '';
      socket.emit('chat:typing', { isTyping: false });
    });
  });

  els.chatInput.addEventListener('input', () => {
    if (!state.roomId || !socket || !socket.connected) return;
    const now = Date.now();
    if (now - state.lastTypingSent > 900) {
      state.lastTypingSent = now;
      socket.emit('chat:typing', { isTyping: els.chatInput.value.trim().length > 0 });
    }
  });

  els.nextStrangerBtn.addEventListener('click', () => {
    startMatch();
  });

  els.leaveChatBtn.addEventListener('click', () => {
    if (socket) socket.emit('chat:leave');
    state.roomId = null;
    switchView('home');
  });

  // Event Listeners — Open Lobby
  els.lobbyForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.lobbyInput.value.trim();
    if (!text) return;
    if (!socket || !socket.connected) {
      showToast('Offline — reconnecting...');
      return;
    }

    socket.emit('lobby:message', { text }, (res) => {
      if (!res || !res.ok) {
        showToast(res?.error || 'Failed to send.');
        return;
      }
      els.lobbyInput.value = '';
    });
  });

  // Event Listeners — Confessions (Anonymous Campus Wall)
  els.confessFilterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confessFilter = btn.dataset.confessFilter || 'All';
      els.confessFilterBtns.forEach((tab) => {
        const active = tab === btn;
        tab.classList.toggle('is-active', active);
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      renderConfessionsFeed();
      if (socket && socket.connected) {
        socket.emit('confess:list', { category: state.confessFilter });
      }
    });
  });

  if (els.openConfessFab && els.confessDialog) {
    els.openConfessFab.addEventListener('click', () => {
      els.confessFeedback.hidden = true;
      if (typeof els.confessDialog.showModal === 'function') {
        els.confessDialog.showModal();
      } else {
        els.confessDialog.setAttribute('open', '');
      }
      els.confessInput.focus();
    });
  }

  if (els.closeConfessDialogBtn && els.confessDialog) {
    els.closeConfessDialogBtn.addEventListener('click', () => {
      els.confessDialog.close();
    });
  }

  els.confessTags.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confessTag = btn.dataset.confessTag || 'Confession';
      els.confessTags.forEach((tagBtn) => {
        const active = tagBtn === btn;
        tagBtn.classList.toggle('is-active', active);
        tagBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    });
  });

  els.confessInput.addEventListener('input', () => {
    els.confessCounter.textContent = `${els.confessInput.value.length}/280`;
    if (!els.confessFeedback.hidden) els.confessFeedback.hidden = true;
  });

  els.confessForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.confessInput.value.trim();
    if (text.length < 4) {
      els.confessFeedback.textContent = 'Please write at least 4 characters.';
      els.confessFeedback.hidden = false;
      return;
    }
    if (!socket || !socket.connected) {
      els.confessFeedback.textContent = 'Offline — reconnecting to server.';
      els.confessFeedback.hidden = false;
      return;
    }

    socket.emit('confess:create', { tag: state.confessTag, text }, (res) => {
      if (!res || !res.ok) {
        els.confessFeedback.textContent = res?.error || 'Could not post note.';
        els.confessFeedback.hidden = false;
        return;
      }
      els.confessInput.value = '';
      els.confessCounter.textContent = '0/280';
      els.confessFeedback.hidden = true;
      if (els.confessDialog && els.confessDialog.open) {
        els.confessDialog.close();
      }
      showToast('Posted anonymously.');
    });
  });

  // Event Listeners — Smart Report Quick-Reason Sheet
  if (els.reportChatBtn && els.reportDialog) {
    els.reportChatBtn.addEventListener('click', () => {
      if (!state.roomId) {
        showToast('No active chat to report.');
        return;
      }
      if (els.reportFeedback) els.reportFeedback.hidden = true;
      if (typeof els.reportDialog.showModal === 'function') {
        els.reportDialog.showModal();
      } else {
        els.reportDialog.setAttribute('open', '');
      }
    });
  }

  if (els.closeReportDialogBtn && els.reportDialog) {
    els.closeReportDialogBtn.addEventListener('click', () => {
      els.reportDialog.close();
    });
  }

  els.reportReasonBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const reason = btn.dataset.reportReason || 'Other';
      if (!socket || !socket.connected) {
        if (els.reportFeedback) {
          els.reportFeedback.textContent = 'Offline — reconnecting to server.';
          els.reportFeedback.hidden = false;
        }
        return;
      }
      if (!state.roomId) {
        if (els.reportDialog && els.reportDialog.open) els.reportDialog.close();
        return;
      }

      socket.emit('chat:report', { reason, leaveChat: true }, (res) => {
        if (!res || !res.ok) {
          if (els.reportFeedback) {
            els.reportFeedback.textContent = res?.error || 'Could not submit report.';
            els.reportFeedback.hidden = false;
          }
          return;
        }
        if (els.reportDialog && els.reportDialog.open) {
          els.reportDialog.close();
        }
        state.roomId = null;
        els.chatTyping.hidden = true;
        switchView('home');
        showToast(
          res.autoMuted
            ? 'Report submitted. User muted and chat closed.'
            : 'Report submitted. Chat closed.'
        );
      });
    });
  });

  // Event Listeners — Optional Campus Access Gate
  if (els.inviteGateForm) {
    els.inviteGateForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = els.inviteCodeInput ? els.inviteCodeInput.value.trim() : '';
      if (!code) {
        showInviteGate('Please enter the invite code.');
        return;
      }
      if (els.inviteFeedback) els.inviteFeedback.hidden = true;
      try {
        const res = await fetch('/api/verify-invite', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          showInviteGate(data?.error || 'Invalid weekly college code.');
          return;
        }
        if (data.codeHash) {
          state.inviteHash = data.codeHash;
          try {
            localStorage.setItem(STORAGE_INVITE_HASH_KEY, data.codeHash);
          } catch {
            // Ignore storage restrictions
          }
        }
        if (els.inviteCodeInput) els.inviteCodeInput.value = '';
        hideInviteGate();
        connectSocket();
        showToast('Access unlocked. Welcome!');
      } catch {
        showInviteGate('Could not reach server. Check your connection.');
      }
    });
  }

  // Event Listeners — Admin Notice Dismiss Controls
  if (els.noticeBannerClose) {
    els.noticeBannerClose.addEventListener('click', dismissCurrentNotice);
  }
  if (els.noticePopupClose) {
    els.noticePopupClose.addEventListener('click', dismissCurrentNotice);
  }
  if (els.noticePopupX) {
    els.noticePopupX.addEventListener('click', dismissCurrentNotice);
  }
  if (els.noticePopupDialog) {
    els.noticePopupDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      dismissCurrentNotice();
    });
  }

  // Register lightweight app-shell service worker (PWA)
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // Ignore registration errors in restricted preview contexts
      });
    });
  }

  // Initial UI hydration & gate check
  updatePresenceUI();
  bootstrap();
})();

(() => {
  'use strict';

  const el = (id) => document.getElementById(id);
  const translateBtn = el('translateBtn');
  const cancelBtn = el('cancelBtn');
  const restoreBtn = el('restoreBtn');
  const settingsBtn = el('settingsBtn');
  const progressWrap = el('progressWrap');
  const progressFill = el('progressFill');
  const progressText = el('progressText');
  const statusEl = el('status');
  const modeBtns = Array.from(document.querySelectorAll('.seg-btn'));

  let tabId = null;
  let latestState = null;

  function setStatus(text, tone) {
    statusEl.textContent = text || '';
    statusEl.dataset.tone = tone || 'info';
  }

  function sendToContent(message, cb) {
    if (tabId == null) {
      if (cb) cb({ ok: false, code: 'UNKNOWN', message: '找不到当前标签页。' });
      return;
    }
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) {
          if (cb) cb({ ok: false, code: 'UNSUPPORTED', message: '此页面不支持整页翻译（浏览器内置页面或扩展商店页）。' });
          return;
        }
        if (cb) cb(response);
      });
    } catch (err) {
      if (cb) cb({ ok: false, code: 'UNKNOWN', message: '无法连接页面，请刷新后重试。' });
    }
  }

  function render(state) {
    if (!state) return;
    latestState = state;
    const s = state;

    for (const b of modeBtns) {
      const active = b.dataset.mode === s.mode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    const translating = s.status === 'translating';
    translateBtn.hidden = translating;
    cancelBtn.hidden = !translating;
    restoreBtn.disabled = s.status === 'idle';

    const showProgress = translating || s.status === 'done' || s.status === 'canceled';
    progressWrap.hidden = !showProgress;
    if (showProgress) {
      progressText.textContent = '已翻译 ' + s.doneSegments + ' / ' + s.totalSegments + ' 段';
      const pct = s.totalSegments > 0 ? Math.round((s.doneSegments / s.totalSegments) * 100) : 0;
      progressFill.style.width = pct + '%';
    }

    if (s.error && s.error.message) {
      setStatus(s.error.message, 'error');
    } else if (translating) {
      setStatus('正在翻译，可随时点「取消」。', 'info');
    } else if (s.status === 'canceled') {
      setStatus('已取消，已翻译的部分保留。', 'info');
    } else if (s.status === 'done') {
      if (s.totalSegments === 0) {
        setStatus('页面上没有找到可翻译的文本。', 'warn');
      } else if (s.errorSegments > 0) {
        const reasons = (s.errors || []).map((e) => e.message).filter(Boolean).join('；');
          setStatus(s.errorSegments + ' 段翻译失败' + (reasons ? '（' + reasons + '）' : '') + '，可再点「翻译整页」重试。', 'warn');
        } else {
          setStatus('翻译完成。', 'info');
        }
    }
  }

  function queryState() {
    sendToContent({ type: 'QT_PAGE_GET_STATE' }, (res) => {
      if (res && res.ok && res.state) render(res.state);
      else if (res && !res.ok) setStatus(res.message, 'warn');
    });
  }

  translateBtn.addEventListener('click', () => {
    sendToContent({ type: 'QT_PAGE_START' }, (res) => {
      if (!res) return;
      if (res.ok) render(res.state);
      else setStatus(res.message || '无法开始翻译。', 'warn');
    });
  });

  cancelBtn.addEventListener('click', () => {
    sendToContent({ type: 'QT_PAGE_CANCEL' }, () => {});
  });

  restoreBtn.addEventListener('click', () => {
    sendToContent({ type: 'QT_PAGE_RESTORE' }, (res) => {
      if (res && res.ok) setStatus('已还原原文。', 'info');
    });
  });

  settingsBtn.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  for (const b of modeBtns) {
    b.addEventListener('click', () => {
      sendToContent({ type: 'QT_PAGE_SET_MODE', mode: b.dataset.mode }, (res) => {
        if (res && res.ok && res.state) render(res.state);
      });
    });
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    // 只渲染当前标签页的广播，忽略其它标签页的进度/模式/错误
    if (message && message.type === 'QT_PAGE_STATE') {
      if (sender && sender.tab && sender.tab.id === tabId) render(message.state);
    }
  });

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (chrome.runtime.lastError || !tabs || !tabs[0]) return;
    tabId = tabs[0].id;
    queryState();
  });
})();

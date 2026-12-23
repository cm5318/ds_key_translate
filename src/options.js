(() => {
  'use strict';

  const STORAGE_KEY = 'deepseekApiKey';
  // 与 src/lib/constants.js 的 CLIENT_TIMEOUT_MS 保持一致（options.js 是普通脚本，不能直接 import）
  const CLIENT_TIMEOUT_MS = 35000;

  const input = document.getElementById('apiKey');
  const toggleBtn = document.getElementById('toggleKey');
  const saveBtn = document.getElementById('saveBtn');
  const testBtn = document.getElementById('testBtn');
  const status = document.getElementById('status');

  function setStatus(text, tone) {
    status.textContent = text;
    status.dataset.tone = tone || 'info';
  }

  function loadKey() {
    chrome.storage.local.get(STORAGE_KEY, (data) => {
      if (chrome.runtime.lastError) {
        setStatus('读取已保存的 Key 失败：' + chrome.runtime.lastError.message, 'error');
        return;
      }
      const key = data && typeof data[STORAGE_KEY] === 'string' ? data[STORAGE_KEY] : '';
      input.value = key;
      if (key) setStatus('已加载本机保存的 Key。', 'info');
    });
  }

  function toggleVisibility() {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggleBtn.textContent = show ? '隐藏' : '显示';
    toggleBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
  }

  function validateKey(value) {
    const key = value.trim();
    if (!key) return { ok: true, key: '' };
    if (/\s/.test(key)) return { ok: false, message: 'Key 里不能有空格或换行，请检查后重试。' };
    if (key.length < 16) return { ok: false, message: 'Key 看起来太短了，请确认是否完整复制。' };
    return { ok: true, key: key };
  }

  function saveKey() {
    const check = validateKey(input.value);
    if (!check.ok) {
      setStatus(check.message, 'error');
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const payload = {};
      payload[STORAGE_KEY] = check.key;
      chrome.storage.local.set(payload, () => {
        if (chrome.runtime.lastError) {
          setStatus('保存失败：' + chrome.runtime.lastError.message, 'error');
          resolve(false);
          return;
        }
        input.value = check.key;
        setStatus(check.key ? '已保存。可以点「测试连接」验证一下。' : '已清除保存的 Key。', check.key ? 'ok' : 'info');
        resolve(true);
      });
    });
  }

  // 只试连，不保存：把输入框里的 Key 随消息发给 background，由它直接发一次测试请求。
  function testConnection() {
    const check = validateKey(input.value);
    if (!check.ok) {
      setStatus(check.message, 'error');
      return;
    }
    if (!check.key) {
      setStatus('请先填写 API Key。', 'error');
      return;
    }

    testBtn.disabled = true;
    setStatus('正在测试连接（不会保存 Key）…', 'info');

    let settled = false;
    const finish = (text, tone) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      testBtn.disabled = false;
      setStatus(text, tone);
    };

    const timer = setTimeout(() => {
      finish('连接失败：请求超时，请检查网络后重试。', 'error');
    }, CLIENT_TIMEOUT_MS);

    try {
      chrome.runtime.sendMessage({ type: 'QT_TEST_CONNECTION', apiKey: check.key }, (response) => {
        if (chrome.runtime.lastError) {
          finish('连接失败：无法连接扩展后台，请刷新本页后重试。', 'error');
          return;
        }
        if (response && response.ok) {
          finish('连接成功，DeepSeek 返回：' + response.translation, 'ok');
        } else {
          finish('连接失败：' + ((response && response.message) || '未知错误'), 'error');
        }
      });
    } catch (err) {
      finish('连接失败：扩展已更新，请刷新本页后重试。', 'error');
    }
  }

  toggleBtn.addEventListener('click', toggleVisibility);
  saveBtn.addEventListener('click', () => {
    saveKey();
  });
  testBtn.addEventListener('click', testConnection);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') saveKey();
  });

  loadKey();
})();

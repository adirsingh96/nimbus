/**
 * Nimbus — Renderer process
 * Handles UI state, hotkey events from main, and communicates with the
 * main process via the `window.nimbus` API exposed by preload.js.
 */

// ─── Markdown → HTML ──────────────────────────────────────────────────────────
function renderMarkdown(text) {
  let html = text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    // Fenced code blocks
    .replace(/```(\w*)\n([\s\S]*?)```/g, (_m, _lang, code) =>
      `<pre><code>${code.trimEnd()}</code></pre>`)
    // Inline code
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    // Bold, italic
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/_(.+?)_/g, '<em>$1</em>')
    // Headings
    .replace(/^### (.+)$/gm, '<h3>$1</h3>')
    .replace(/^## (.+)$/gm, '<h2>$1</h2>')
    .replace(/^# (.+)$/gm,  '<h1>$1</h1>')
    // HR
    .replace(/^---$/gm, '<hr>')
    // Blockquotes (after > was already escaped to &gt;)
    .replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>')
    // List items
    .replace(/^[*-] (.+)$/gm,  '<li>$1</li>')
    .replace(/^\d+\. (.+)$/gm, '<li>$1</li>')
    // Wrap adjacent <li>s in <ul>
    .replace(/(<li>.*?<\/li>\n?)+/g, (m) => `<ul>${m}</ul>`)
    // Paragraphs
    .replace(/\n\n/g, '</p><p>')
    .replace(/\n/g,   '<br>');

  if (!html.startsWith('<')) html = `<p>${html}</p>`;
  return html;
}

// ─── Hotkey formatting ────────────────────────────────────────────────────────
const isMac = navigator.platform.toUpperCase().includes('MAC');

/**
 * Converts an Electron accelerator string (e.g. "CommandOrControl+Shift+G")
 * into a human-readable label for the current platform.
 */
function formatHotkey(accel) {
  if (!accel) return '';
  return accel
    .replace('CommandOrControl', isMac ? '⌘' : 'Ctrl')
    .replace('Command',          isMac ? '⌘' : 'Ctrl')
    .replace('Control',          isMac ? '⌃' : 'Ctrl')
    .replace('Shift',            isMac ? '⇧' : 'Shift+')
    .replace('Alt',              isMac ? '⌥' : 'Alt+')
    .replace(/\+([^+]+)$/, isMac ? '$1' : '+$1')  // last segment: no separator on Mac
    .replace(/\+\+/g, '+'); // clean up double separators on Windows
}

// ─── DOM refs ─────────────────────────────────────────────────────────────────
const emptyState         = document.getElementById('empty-state');
const loadingState       = document.getElementById('loading-state');
const responsesContainer = document.getElementById('responses-container');
const responseArea       = document.getElementById('response-area');
const noteInput          = document.getElementById('note-input');
const captureBtn         = document.getElementById('capture-btn');
const clearBtn           = document.getElementById('clear-btn');
const statusText         = document.getElementById('status-text');
const settingsBtn        = document.getElementById('settings-btn');
const settingsFooterBtn  = document.getElementById('settings-footer-btn');
const minimizeBtn        = document.getElementById('minimize-btn');
const closeBtn           = document.getElementById('close-btn');
const moveBtn            = document.getElementById('move-btn');
const captureKbd         = document.getElementById('capture-kbd');
const toggleKbd          = document.getElementById('toggle-kbd');
const moveKbd            = document.getElementById('move-kbd');
const emptyCaptureKbd    = document.getElementById('empty-capture-kbd');

// ─── State ────────────────────────────────────────────────────────────────────
let isCapturing = false;

// ─── Hotkey label loading ─────────────────────────────────────────────────────
function applyHotkeyLabels({ capture, toggle, move }) {
  const capLabel = formatHotkey(capture);
  const togLabel = formatHotkey(toggle);
  const movLabel = formatHotkey(move);

  captureKbd.textContent     = capLabel;
  toggleKbd.textContent      = togLabel;
  moveKbd.textContent        = movLabel;
  emptyCaptureKbd.textContent = capLabel; // keep empty-state hint in sync
  moveBtn.title = `Move to this screen (${movLabel})`;
}

// Load on startup
window.nimbus.getHotkeys().then(applyHotkeyLabels).catch(() => {
  // Fallback labels if IPC fails
  captureKbd.textContent      = isMac ? '⌘⇧G' : 'Ctrl+Shift+G';
  toggleKbd.textContent       = isMac ? '⌘⇧N' : 'Ctrl+Shift+N';
  moveKbd.textContent         = isMac ? '⌘⇧M' : 'Ctrl+Shift+M';
  emptyCaptureKbd.textContent = isMac ? '⌘⇧G' : 'Ctrl+Shift+G';
});

// Refresh labels whenever settings are saved
window.nimbus.onConfigUpdated(({ capture, toggle, move }) => {
  applyHotkeyLabels({ capture, toggle, move });
});

// ─── UI helpers ───────────────────────────────────────────────────────────────
let statusResetTimer = null;

function setStatus(msg, { temporary = false } = {}) {
  statusText.textContent = msg;
  if (temporary) {
    clearTimeout(statusResetTimer);
    statusResetTimer = setTimeout(() => { statusText.textContent = 'Ready'; }, 2500);
  }
}

function showLoading() {
  emptyState.style.display  = 'none';
  loadingState.style.display = 'flex';
  captureBtn.disabled = true;
  isCapturing = true;
  setStatus('Casting Revelio…');
}

function hideLoading() {
  loadingState.style.display = 'none';
  captureBtn.disabled = false;
  isCapturing = false;
}

function showEmptyIfNoResponses() {
  if (responsesContainer.children.length === 0) emptyState.style.display = 'flex';
}

const PROVIDER_LABELS = { anthropic: '🔮 Claude', openai: '⚡ GPT-4o' };

function addResponseCard(text, provider = 'anthropic') {
  emptyState.style.display = 'none';

  const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const providerLabel = PROVIDER_LABELS[provider] || provider;

  const card = document.createElement('div');
  card.className = 'response-card';
  card.innerHTML = `
    <div class="response-meta">
      <span class="response-timestamp">✦ ${timeStr}
        <span style="color:var(--gold-dim);font-size:10px;margin-left:4px;">${providerLabel}</span>
      </span>
      <button class="response-copy-btn">Copy</button>
    </div>
    <div class="response-body">${renderMarkdown(text)}</div>
  `;

  card.querySelector('.response-copy-btn').addEventListener('click', () => {
    navigator.clipboard.writeText(text).then(() => {
      const btn = card.querySelector('.response-copy-btn');
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
    });
  });

  responsesContainer.prepend(card);
  responseArea.scrollTop = 0;
  setStatus(`Last analysis: ${timeStr}`, { temporary: false });
}

/** Maps error types → user-friendly messages */
const ERROR_MESSAGES = {
  no_api_key:       { icon: '🔑', title: 'No API Key', showSettings: true },
  auth_error:       { icon: '🔑', title: 'Invalid API Key', showSettings: true },
  permission_error: { icon: '📷', title: 'Screen Recording Permission Needed', showSettings: false },
  network_error:    { icon: '🌐', title: 'No Internet Connection', showSettings: false },
  api_error:        { icon: '⚠',  title: 'Spell Failed', showSettings: false },
};

function addErrorCard(errorType, message) {
  emptyState.style.display = 'none';

  const meta = ERROR_MESSAGES[errorType] || ERROR_MESSAGES.api_error;

  const card = document.createElement('div');
  card.className = 'error-card';
  card.innerHTML = `
    <strong>${meta.icon} ${meta.title}</strong>
    <span>${message}</span>
    ${meta.showSettings ? '<button class="settings-link">Open Settings →</button>' : ''}
  `;

  if (meta.showSettings) {
    card.querySelector('.settings-link').addEventListener('click', () => window.nimbus.openSettings());
  }

  responsesContainer.prepend(card);
  responseArea.scrollTop = 0;
  setStatus('Error — see above');
}

// ─── Capture flow ─────────────────────────────────────────────────────────────
async function triggerCapture() {
  if (isCapturing) return;

  const userNote = noteInput.value.trim();
  showLoading();

  try {
    const result = await window.nimbus.triggerCapture(userNote);
    hideLoading();

    if (result.error) {
      addErrorCard(result.error, result.message || 'An unknown error occurred.');
    } else {
      addResponseCard(result.response, result.provider);
      noteInput.value = '';
    }
  } catch (err) {
    hideLoading();
    addErrorCard('api_error', `Unexpected error: ${err.message}`);
  }
}

// ─── Event listeners ──────────────────────────────────────────────────────────
captureBtn.addEventListener('click', triggerCapture);
noteInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') triggerCapture(); });

clearBtn.addEventListener('click', () => {
  responsesContainer.innerHTML = '';
  showEmptyIfNoResponses();
  setStatus('Ready');
});

closeBtn.addEventListener('click',         () => window.nimbus.closeOverlay());
minimizeBtn.addEventListener('click',      () => window.nimbus.minimizeOverlay());
settingsBtn.addEventListener('click',      () => window.nimbus.openSettings());
settingsFooterBtn.addEventListener('click',() => window.nimbus.openSettings());

// Move to current screen (button in header)
moveBtn.addEventListener('click', async () => {
  const result = await window.nimbus.moveToScreen();
  if (result) {
    setStatus(`Moved to ${result.label}`, { temporary: true });
  }
});

// Hotkey from main process — starts capture (and the window was already moved to cursor's screen)
const removeHotkeyListener   = window.nimbus.onStartCapture(triggerCapture);
// Screen-moved event from move hotkey (no capture, just reposition feedback)
const removeScreenMovedListener = window.nimbus.onScreenMoved(({ label }) => {
  setStatus(`Moved to ${label}`, { temporary: true });
});

window.addEventListener('unload', () => {
  removeHotkeyListener();
  removeScreenMovedListener();
});

// ─── Initial state ────────────────────────────────────────────────────────────
emptyState.style.display   = 'flex';
loadingState.style.display = 'none';
setStatus('Ready — press hotkey or click Analyze');

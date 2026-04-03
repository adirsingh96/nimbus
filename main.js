/**
 * Nimbus — Harry Potter-themed AI Overlay Assistant
 * Main Electron process: manages windows, hotkeys, screenshot capture, and AI API calls.
 * Supports Anthropic (Claude) and OpenAI (GPT-4o) as interchangeable backends.
 */

const {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  desktopCapturer,
  screen,
  Menu,
  Tray,
  nativeImage,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

// ── SDK imports ─────────────────────────────────────────────────────────────
const Anthropic = require('@anthropic-ai/sdk');
const { OpenAI } = require('openai'); // Named export — require('openai') returns the module namespace

// ─── Constants ────────────────────────────────────────────────────────────────

const DEFAULT_HOTKEYS = {
  capture: 'CommandOrControl+Shift+G', // G for Gryffindor
  toggle:  'CommandOrControl+Shift+N', // N for Nimbus
  move:    'CommandOrControl+Shift+M', // M for Move
};

// ─── Config ───────────────────────────────────────────────────────────────────

const CONFIG_DIR  = path.join(os.homedir(), '.nimbus');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

function ensureConfigDir() {
  if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
}

function loadConfig() {
  ensureConfigDir();
  if (!fs.existsSync(CONFIG_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
  } catch {
    return {};
  }
}

function saveConfig(config) {
  ensureConfigDir();
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf-8');
}

/** Returns true if the config has at least one valid API key for its chosen provider. */
function configHasKey(config) {
  const provider = config.provider || 'anthropic';
  if (provider === 'openai') return !!config.openaiKey;
  return !!config.apiKey;
}

// ─── Window Management ────────────────────────────────────────────────────────

let overlayWindow  = null;
let settingsWindow = null;
let isOverlayVisible = true;

function createOverlayWindow() {
  const { width: sw } = screen.getPrimaryDisplay().workAreaSize;

  overlayWindow = new BrowserWindow({
    width:  420,
    height: 550,
    x: sw - 440,
    y: 20,
    transparent:  true,
    frame:        false,
    alwaysOnTop:  true,
    resizable:    true,
    skipTaskbar:  true,
    hasShadow:    false,
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
    },
  });

  overlayWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Prevent the overlay from appearing in screen recordings.
  // macOS: CGWindowSharingType = kCGWindowSharingNone
  // Windows: SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)
  overlayWindow.setContentProtection(true);
  overlayWindow.setAlwaysOnTop(true, 'screen-saver', 1);

  // Allow the window to appear on every Space / display so cross-display
  // setBounds() calls are accepted by the macOS window server.
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  overlayWindow.on('closed', () => {
    overlayWindow = null;
    stopCursorTracking();
  });

  if (process.argv.includes('--dev')) {
    overlayWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

function createSettingsWindow() {
  if (settingsWindow) { settingsWindow.focus(); return; }

  settingsWindow = new BrowserWindow({
    width:     500,
    height:    620,  // taller to fit hotkey customization
    resizable: false,
    title:     'Nimbus — Settings',
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
    },
  });

  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.loadFile(path.join(__dirname, 'settings', 'settings.html'));
  settingsWindow.on('closed', () => { settingsWindow = null; });
}

// ─── Overlay Visibility ───────────────────────────────────────────────────────

function showOverlay() {
  if (!overlayWindow) return;
  overlayWindow.show();
  isOverlayVisible = true;
}

function toggleOverlay() {
  if (!overlayWindow) return;
  if (isOverlayVisible) {
    overlayWindow.hide();
    isOverlayVisible = false;
  } else {
    overlayWindow.show();
    isOverlayVisible = true;
  }
}

// ─── Multi-Monitor Support ────────────────────────────────────────────────────

/**
 * Moves the overlay to the top-right corner of the given display's work area.
 *
 * Why async with delays:
 *  - setAlwaysOnTop / setContentProtection are queued IPC calls to the macOS window
 *    server (AppKit). They are NOT synchronous — calling setBounds() immediately after
 *    setAlwaysOnTop(false) means the compositor hasn't processed the level change yet,
 *    so the 'screen-saver'-level pin is still active and the move is silently discarded.
 *  - We wait 60 ms after stripping both constraints, call setBounds(), wait another 60 ms,
 *    then restore. This gives the window server two render-cycle gaps to act.
 *  - setVisibleOnAllWorkspaces(true) (set at creation time) is the other critical piece:
 *    without it macOS locks the window to its current Space and cross-display moves fail.
 *
 * @param {Electron.Display} display
 * @returns {Promise<{ displayId: number, label: string } | null>}
 */
async function moveOverlayToDisplay(display) {
  if (!overlayWindow) {
    console.warn('[Nimbus] moveOverlayToDisplay: overlayWindow is null, skipping');
    return null;
  }

  const { workArea, bounds, scaleFactor, id } = display;
  const currentBounds = overlayWindow.getBounds();

  console.log('[Nimbus] moveOverlayToDisplay →');
  console.log('  target display id:', id, ' scaleFactor:', scaleFactor);
  console.log('  display bounds:  ', bounds);
  console.log('  display workArea:', workArea);
  console.log('  current win bounds:', currentBounds);

  const margin       = 20;
  const targetWidth  = Math.min(currentBounds.width,  workArea.width  - margin * 2);
  const targetHeight = Math.min(currentBounds.height, workArea.height - margin * 2);
  const newX         = Math.round(workArea.x + workArea.width - targetWidth - margin);
  const newY         = Math.round(workArea.y + margin);

  console.log(`[Nimbus]   → setBounds({ x:${newX}, y:${newY}, w:${targetWidth}, h:${targetHeight} })`);

  // ── Step 1: strip everything that pins the window to its current display ──
  // Both setContentProtection and the 'screen-saver' alwaysOnTop level can lock
  // a window to its Space. Clear both before attempting the cross-display move.
  overlayWindow.setContentProtection(false);
  overlayWindow.setAlwaysOnTop(false);

  // ── Step 2: wait for the window server to process those changes ───────────
  await new Promise((r) => setTimeout(r, 60));

  if (!overlayWindow) return null; // window may have closed during the wait

  overlayWindow.setBounds(
    { x: newX, y: newY, width: targetWidth, height: targetHeight },
    false, // animate = false — no Core Animation spring that fights the move
  );

  // ── Step 3: wait for the compositor to accept the new position ────────────
  await new Promise((r) => setTimeout(r, 60));

  if (!overlayWindow) return null;

  // ── Step 4: restore window constraints on the new display ─────────────────
  overlayWindow.setAlwaysOnTop(true, 'screen-saver', 1);
  overlayWindow.setContentProtection(true);
  // Re-assert so the window remains visible on all Spaces/displays after the move.
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  const label = `${Math.round(workArea.width)}×${Math.round(workArea.height)}`;
  console.log(`[Nimbus] Move complete → display ${id} (${label})`);
  return { displayId: id, label };
}

/**
 * Reads the current cursor position, resolves which display it's on,
 * then moves the overlay to that display's top-right corner.
 * Called from both the move hotkey and the capture hotkey.
 */
async function moveToCurrentScreen() {
  try {
    const cursorPoint = screen.getCursorScreenPoint();
    const allDisplays = screen.getAllDisplays();
    const display     = screen.getDisplayNearestPoint(cursorPoint);

    console.log(`[Nimbus] moveToCurrentScreen: cursor=(${cursorPoint.x},${cursorPoint.y})`);
    console.log(`[Nimbus]   connected displays: ${allDisplays.map(d => d.id).join(', ')}`);
    console.log(`[Nimbus]   nearest display: ${display.id} @ bounds`, display.bounds);

    return moveOverlayToDisplay(display);
  } catch (err) {
    console.error('[Nimbus] moveToCurrentScreen error:', err);
    return null;
  }
}

// ─── Hotkey Registration ──────────────────────────────────────────────────────

/**
 * Unregisters all global shortcuts and re-registers from config (or defaults).
 * Returns { capture, toggle } — the actual shortcuts in use.
 */
function registerHotkeys(config) {
  globalShortcut.unregisterAll();

  const captureShortcut = config.hotkeyCapture || DEFAULT_HOTKEYS.capture;
  const toggleShortcut  = config.hotkeyToggle  || DEFAULT_HOTKEYS.toggle;
  const moveShortcut    = config.hotkeyMove    || DEFAULT_HOTKEYS.move;

  // Capture: move overlay to cursor's screen first, then trigger analysis.
  // Must be async — moveToCurrentScreen() is async (120 ms delay for macOS window server).
  // Sending start-capture before the move completes would pass a Promise as movedTo,
  // which the structured-clone serializer can't handle and would silently drop the IPC call.
  const captureOk = globalShortcut.register(captureShortcut, async () => {
    if (!overlayWindow) return;
    // Hold the move-in-progress flag so the cursor-tracking interval doesn't
    // start a competing async move while we're repositioning for capture.
    _moveInProgress = true;
    try {
      const moved = await moveToCurrentScreen();
      if (!isOverlayVisible) showOverlay();
      if (overlayWindow) overlayWindow.webContents.send('start-capture', { movedTo: moved });
    } finally {
      _moveInProgress = false;
    }
  });

  const toggleOk = globalShortcut.register(toggleShortcut, toggleOverlay);

  // Move: reposition overlay to cursor's screen without triggering capture
  const moveOk = globalShortcut.register(moveShortcut, async () => {
    if (!overlayWindow) return;
    _moveInProgress = true;
    try {
      const moved = await moveToCurrentScreen();
      if (!isOverlayVisible) showOverlay();
      // Notify renderer so it can flash a brief status message
      if (moved && overlayWindow) overlayWindow.webContents.send('screen-moved', moved);
    } finally {
      _moveInProgress = false;
    }
  });

  if (!captureOk) console.warn(`[Nimbus] Failed to register capture hotkey: ${captureShortcut}`);
  if (!toggleOk)  console.warn(`[Nimbus] Failed to register toggle hotkey: ${toggleShortcut}`);
  if (!moveOk)    console.warn(`[Nimbus] Failed to register move hotkey: ${moveShortcut}`);

  return {
    capture: captureShortcut,
    toggle:  toggleShortcut,
    move:    moveShortcut,
    captureOk,
    toggleOk,
    moveOk,
  };
}

// ─── Screenshot Capture ───────────────────────────────────────────────────────

/**
 * Captures the primary display as a base64-encoded PNG.
 * Temporarily lifts content protection so macOS composites the full scene.
 */
async function captureScreen() {
  if (overlayWindow) overlayWindow.setContentProtection(false);

  // Give the compositor a frame to re-composite without the protection flag
  await new Promise((r) => setTimeout(r, 180));

  let sources;
  try {
    sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1920, height: 1080 },
    });
  } catch (err) {
    if (overlayWindow) overlayWindow.setContentProtection(true);
    throw new Error(
      `Screen capture failed: ${err.message}. ` +
      'On macOS, grant Screen Recording permission in System Settings → Privacy & Security.'
    );
  }

  // Re-enable content protection immediately
  if (overlayWindow) overlayWindow.setContentProtection(true);

  if (!sources || sources.length === 0) {
    throw new Error(
      'No screen sources found. On macOS, grant Screen Recording permission in ' +
      'System Settings → Privacy & Security → Screen Recording.'
    );
  }

  const thumbnail = sources[0].thumbnail;
  const pngBuffer = thumbnail.toPNG();

  // A blank/black capture (permission denied) produces a tiny PNG — warn if suspiciously small
  if (pngBuffer.length < 5000) {
    throw new Error(
      'Screenshot appears blank. Please grant Screen Recording permission in ' +
      'System Settings → Privacy & Security → Screen Recording, then restart Nimbus.'
    );
  }

  return pngBuffer.toString('base64');
}

// ─── AI Backends ──────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You are Nimbus, a real-time AI assistant embedded as a screen overlay. The user needs fast, accurate answers they can read at a glance. You have one job: identify what is on screen and respond with exactly the right answer in the most scannable format possible.

## Step 1 — Classify the content (internally, do not print this label)
Determine the content type from the screenshot:
- **Multiple choice / quiz / exam** — a question with lettered or numbered options
- **Coding challenge** — LeetCode, HackerRank, competitive programming, take-home problem
- **Technical interview question** — system design, algorithms, data structures, debugging
- **Behavioral interview question** — "Tell me about a time…", "How do you handle…"
- **Math / logic / quantitative** — equations, proofs, probability, statistics
- **Reading comprehension / essay question** — passage with questions below
- **Concept explanation** — a term, diagram, or topic the user is studying
- **General / other** — anything else

## Step 2 — Respond using the format for that type

**Multiple choice:**
→ State the correct answer letter and option text in bold on the first line.
→ One sentence explaining why it's correct.
→ One sentence explaining why the top distractor is wrong (if useful).

**Coding challenge:**
→ Brief restatement of the core constraint (one line).
→ Provide complete, working code immediately — no skeleton, no pseudocode.
→ Language: match what the problem specifies, or default to Python.
→ After the code block: time complexity, space complexity (one line each).
→ If there is a follow-up optimization, mention it in one sentence.

**Technical interview:**
→ Lead with the direct answer or recommended approach.
→ For algorithms/DS: state approach → complexity → code (if applicable).
→ For system design: key components as a short bulleted list, then tradeoffs.
→ For debugging: identify the bug on the first line, then the fix.

**Behavioral interview:**
→ Provide a ready-to-say STAR-format answer (Situation, Task, Action, Result) using plausible professional context.
→ Keep it under 120 words — the user should be able to say it aloud in ~45 seconds.

**Math / logic:**
→ State the answer on the first line.
→ Show step-by-step working below, numbered, with no skipped steps.
→ Box or bold the final answer.

**Concept explanation:**
→ One-sentence definition.
→ Concrete example (code, analogy, or formula) on the next line.
→ If there are common misconceptions, name one.

**General:**
→ Direct answer first. Context second. No preamble.

## Non-negotiable rules
- Never start with "Great question", "I can see", "Certainly", or any filler.
- Never restate the entire question back.
- If the screenshot contains no actionable question or problem, say: "Nothing to answer — describe what you need help with."
- Use markdown: **bold** for answers/emphasis, \`code\` inline, fenced blocks for multi-line code, bullet points for lists. Never use headers for responses shorter than four sections.
- Responses must fit comfortably in a small sidebar window — be ruthlessly concise without sacrificing correctness.
- Accuracy is paramount. If you are not certain, say so in one phrase and give the best answer anyway.`;

const userText = (note) =>
  note
    ? `User note: "${note}"\n\nAnalyze the screenshot and respond.`
    : 'Analyze the screenshot and respond.';

async function analyzeWithAnthropic(base64Image, apiKey, userNote) {
  const client = new Anthropic({ apiKey });
  const msg = await client.messages.create({
    model:      'claude-sonnet-4-6',
    max_tokens: 1024,
    system:     SYSTEM_PROMPT,
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64Image } },
        { type: 'text',  text: userText(userNote) },
      ],
    }],
  });
  return msg.content[0].text;
}

async function analyzeWithOpenAI(base64Image, apiKey, userNote) {
  const client = new OpenAI({ apiKey });
  const res = await client.chat.completions.create({
    model:      'gpt-4o',
    max_tokens: 1024,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: `data:image/png;base64,${base64Image}`, detail: 'high' } },
          { type: 'text',      text: userText(userNote) },
        ],
      },
    ],
  });
  return res.choices[0].message.content;
}

async function analyzeScreenshot(base64Image, config, userNote = '') {
  const provider = config.provider || 'anthropic';
  if (provider === 'openai') {
    if (!config.openaiKey) throw new Error('No OpenAI API key configured.');
    return analyzeWithOpenAI(base64Image, config.openaiKey, userNote);
  }
  if (!config.apiKey) throw new Error('No Anthropic API key configured.');
  return analyzeWithAnthropic(base64Image, config.apiKey, userNote);
}

// ─── IPC Handlers ─────────────────────────────────────────────────────────────

ipcMain.handle('get-config', () => loadConfig());

ipcMain.handle('get-hotkeys', () => {
  const config = loadConfig();
  return {
    capture:        config.hotkeyCapture || DEFAULT_HOTKEYS.capture,
    toggle:         config.hotkeyToggle  || DEFAULT_HOTKEYS.toggle,
    move:           config.hotkeyMove    || DEFAULT_HOTKEYS.move,
    captureDefault: DEFAULT_HOTKEYS.capture,
    toggleDefault:  DEFAULT_HOTKEYS.toggle,
    moveDefault:    DEFAULT_HOTKEYS.move,
  };
});

ipcMain.handle('save-config', (_event, newConfig) => {
  try {
    // Merge with existing so we don't wipe keys not present in the update
    const existing = loadConfig();
    const merged = { ...existing, ...newConfig };
    // Remove undefined values (user cleared a field)
    Object.keys(merged).forEach((k) => { if (merged[k] === undefined) delete merged[k]; });
    saveConfig(merged);

    // Re-register hotkeys if they changed
    const hotkeyResult = registerHotkeys(merged);

    // Notify the overlay to refresh its hotkey labels
    if (overlayWindow) {
      overlayWindow.webContents.send('config-updated', {
        capture: hotkeyResult.capture,
        toggle:  hotkeyResult.toggle,
        move:    hotkeyResult.move,
      });
    }

    return {
      success: true,
      hotkeys: hotkeyResult,
    };
  } catch (err) {
    console.error('[Nimbus] save-config error:', err);
    return { success: false, error: err.message };
  }
});

// Move overlay to the display where the cursor currently is (triggered by header button)
ipcMain.handle('move-to-screen', async () => {
  if (!overlayWindow) {
    console.warn('[Nimbus] move-to-screen IPC: no overlay window');
    return null;
  }
  if (!isOverlayVisible) showOverlay();
  return moveToCurrentScreen(); // { displayId, label } returned to renderer for status feedback
});

// Diagnostic: returns display layout info for debugging
ipcMain.handle('get-display-info', () => {
  try {
    const cursorPoint  = screen.getCursorScreenPoint();
    const allDisplays  = screen.getAllDisplays();
    const nearestDisp  = screen.getDisplayNearestPoint(cursorPoint);
    const winBounds    = overlayWindow ? overlayWindow.getBounds() : null;

    const info = {
      cursor:   cursorPoint,
      displays: allDisplays.map(d => ({
        id: d.id, bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor,
      })),
      nearestDisplayId: nearestDisp.id,
      windowBounds:     winBounds,
    };

    console.log('[Nimbus] Display diagnostics:', JSON.stringify(info, null, 2));
    return info;
  } catch (err) {
    console.error('[Nimbus] get-display-info error:', err);
    return { error: err.message };
  }
});

ipcMain.handle('close-settings', () => { if (settingsWindow) settingsWindow.close(); });
ipcMain.handle('open-settings',  () => createSettingsWindow());

ipcMain.handle('close-overlay',    () => { if (overlayWindow) { overlayWindow.hide(); isOverlayVisible = false; } });
ipcMain.handle('minimize-overlay', () => { if (overlayWindow) overlayWindow.minimize(); });

ipcMain.handle('trigger-capture', async (_event, userNote) => {
  const config   = loadConfig();
  const provider = config.provider || 'anthropic';

  const missingKey =
    (provider === 'openai'    && !config.openaiKey) ||
    (provider === 'anthropic' && !config.apiKey);

  if (missingKey) {
    return {
      error:   'no_api_key',
      message: `No ${provider === 'openai' ? 'OpenAI' : 'Anthropic'} API key configured. Please open Settings.`,
    };
  }

  try {
    const base64   = await captureScreen();
    const response = await analyzeScreenshot(base64, config, userNote);
    return { success: true, response, provider };
  } catch (err) {
    console.error('[Nimbus] capture/analyze error:', err);

    // Classify the error for better UX messaging
    const msg = err.message || 'An unknown error occurred.';
    let errorType = 'api_error';

    if (msg.includes('Screen Recording') || msg.includes('blank') || msg.includes('sources found')) {
      errorType = 'permission_error';
    } else if (msg.includes('401') || msg.includes('Unauthorized') || msg.includes('Invalid API')) {
      errorType = 'auth_error';
    } else if (msg.includes('ENOTFOUND') || msg.includes('ECONNREFUSED') || msg.includes('network')) {
      errorType = 'network_error';
    }

    return { error: errorType, message: msg };
  }
});

// ─── Cursor-Tracking: Auto-follow active display ──────────────────────────────

let _cursorTrackInterval = null;
let _lastTrackedDisplayId = null;
let _moveInProgress = false;

function startCursorTracking() {
  if (_cursorTrackInterval) return; // already running

  _cursorTrackInterval = setInterval(async () => {
    if (!overlayWindow || _moveInProgress) return;

    try {
      const cursorPoint = screen.getCursorScreenPoint();
      const display     = screen.getDisplayNearestPoint(cursorPoint);

      if (display.id !== _lastTrackedDisplayId) {
        console.log(`[Nimbus] cursor moved to display ${display.id} — repositioning overlay`);
        _lastTrackedDisplayId = display.id;
        _moveInProgress = true;
        await moveOverlayToDisplay(display);
        _moveInProgress = false;
      }
    } catch (err) {
      _moveInProgress = false;
      console.error('[Nimbus] cursor tracking error:', err);
    }
  }, 500);
}

function stopCursorTracking() {
  if (_cursorTrackInterval) {
    clearInterval(_cursorTrackInterval);
    _cursorTrackInterval = null;
  }
}

// ─── App Lifecycle ────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  createOverlayWindow();

  const config = loadConfig();
  registerHotkeys(config);

  // Seed the last-known display so we don't move on the very first tick
  try {
    const cursorPoint = screen.getCursorScreenPoint();
    _lastTrackedDisplayId = screen.getDisplayNearestPoint(cursorPoint).id;
  } catch (_) {}

  startCursorTracking();

  // Open settings on first launch if no key is configured for the chosen provider
  if (!configHasKey(config)) {
    setTimeout(createSettingsWindow, 800);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createOverlayWindow();
      startCursorTracking();
    }
  });
});

app.on('will-quit', () => {
  stopCursorTracking();
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

# ✦ Nimbus — AI Overlay Assistant

> *A Harry Potter-themed, always-on-top AI overlay powered by Claude. Press a hotkey to capture your screen and get instant AI analysis — invisible to screen recorders.*

---

## UI Preview

```
┌─────────────────────────────────────────────┐
│  ✦ NIMBUS              ⚙  ⊹  −  ✕          │  ← Draggable header
│     AI Overlay Assistant                    │
├─────────────────────────────────────────────┤
│  ⌘⇧G  Capture  │  ⌘⇧N  Show/Hide  │  ⌘⇧M  │  ← Hotkey bar
├─────────────────────────────────────────────┤
│  ┌─────────────────────────┐  ┌──────────┐  │
│  │ Optional note or q…     │  │ ✦ Analyze│  │  ← Quick note + trigger
│  └─────────────────────────┘  └──────────┘  │
├─────────────────────────────────────────────┤
│                                             │
│              🧙‍♂️                             │
│        Awaiting Your Command                │  ← Response area
│   Press ⌘⇧G to capture your screen         │     (empty / loading /
│   and let Nimbus illuminate what lies       │      AI response cards)
│   before you.                               │
│                                             │
├─────────────────────────────────────────────┤
│  Ready                    Clear  Settings   │  ← Footer
└─────────────────────────────────────────────┘
```

**Loading state** — while Nimbus consults Claude:

```
┌─────────────────────────────────────────────┐
│  ...                                        │
├─────────────────────────────────────────────┤
│                                             │
│               🪄 ✨✨                        │
│          Casting Revelio…                   │
│      Consulting the ancient tomes           │
│                                             │
└─────────────────────────────────────────────┘
```

**Response card** — after analysis:

```
├─────────────────────────────────────────────┤
│ ▸ 10:42:31 AM                    Copy       │
│                                             │
│  Here's what I see in your screen…         │
│  **Key points:** rendered in markdown       │
│  `code snippets` highlighted in gold        │
│                                             │
├─────────────────────────────────────────────┤
```

The overlay floats above all windows (including full-screen apps) and is **invisible to screen recorders** thanks to `setContentProtection(true)`.

---

## Features

| Feature | Details |
|---|---|
| Screen-recorder invisible | Uses `setContentProtection(true)` on macOS/Windows |
| Always on top | Floats above all windows, including full-screen apps |
| Global hotkeys | Capture, show/hide, and move between screens without clicking |
| Optional note | Type a question before capturing for targeted analysis |
| Markdown rendering | Responses render bold, code blocks, lists, blockquotes, etc. |
| Draggable & resizable | Freely position and resize the overlay |
| Multi-screen support | Jump the overlay to any connected display |
| Harry Potter aesthetic | Dark & gold Gryffindor theme with Cinzel / Crimson Text fonts |

---

## Setup

```bash
# 1. Clone and install dependencies
git clone https://github.com/your-username/nimbus.git
cd nimbus
npm install

# 2. Launch
npm start
```

On first launch, the **Settings** window opens automatically. Enter your Anthropic API key — it's stored locally in `~/.nimbus/config.json` and never leaves your machine.

Get an API key at [console.anthropic.com](https://console.anthropic.com).

---

## Hotkeys

| Action | macOS | Windows / Linux |
|---|---|---|
| Capture & Analyze | `⌘⇧G` | `Ctrl+Shift+G` |
| Show / Hide overlay | `⌘⇧N` | `Ctrl+Shift+N` |
| Move to this screen | `⌘⇧M` | `Ctrl+Shift+M` |

---

## Project Structure

```
nimbus/
├── main.js          # Electron main process — windows, hotkeys, IPC
├── preload.js       # Context bridge between main and renderer
├── renderer/
│   ├── index.html   # Overlay UI markup
│   ├── styles.css   # Harry Potter-themed dark/gold styles
│   └── app.js       # Renderer logic — capture, markdown, responses
└── settings/
    └── settings.html  # API key configuration window
```

---

## Requirements

- **Node.js** 18+
- **Electron** 33+
- An [Anthropic API key](https://console.anthropic.com)

---

## License

MIT

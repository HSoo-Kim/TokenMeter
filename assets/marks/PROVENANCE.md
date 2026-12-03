# Product Mark Asset Provenance & Brand-Use Caveats

All files in `assets/marks/` are unmodified first-party product marks bundled locally for offline rendering in TokenMeter's Electron window (`index.html`). No live network requests are made to load these assets, and no community redraws, synthesized icons, generic OpenAI branding, or Google "G" icons are used.

## Asset Inventory

| File | Product(s) | Format / Dimensions | Bytes | SHA-256 | Exact First-Party Source |
| --- | --- | --- | ---: | --- | --- |
| `codex.png` | Codex (`codex`) | RGBA PNG, 104×104 | 9,974 | `8e82b26c98a10e45798ce48124515720657f7735fb8d0853b3f087eaa8a6b74e` | Official Microsoft Store desktop package `OpenAI.Codex` (`OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0`), extracted byte-for-byte from `app/resources/app.asar` entry `webview/assets/codex-app-ga-logo.dfddfb85d7.png` (blue-violet blossom silhouette with `>_` prompt; distinct from the generic OpenAI blossom mark). |
| `claude.svg` | Claude (`claude`) | SVG, `viewBox="0 0 248 248"` | 2,558 | `b150888bc7257af83e3b85d3c2be4294f88986026f8168f6c12fc1fde6697350` | Official Anthropic website `https://claude.com/icon.svg` (verified byte-for-byte identical to `https://assets-proxy.anthropic.com/claude-ai/v2/assets/v1/cd02a42d9-Vq_H3mgS.svg` served on `https://claude.ai/`). |
| `gemini.png` | Gemini CLI (`gemini`) & Gemini Web (`gemini-web`) | RGBA PNG, 128×128 | 9,531 | `f39c8b1c0dbdf1411a52b203cd7d2815ef1dc5f899f457499e7d5aa57f25b6c8` | Official Google Gemini product website `https://gemini.google/images/spark_4c.png` (referenced as `<link rel="icon">` on `https://gemini.google/overview/`; official four-color Gemini sparkle mark). |
| `antigravity.png` | Antigravity (`antigravity`) | RGBA PNG, 276×276 | 32,382 | `193ba1805de11c23cd0c7a1df92aa0a886708e57350f6f7766100afe5befed73` | Official Google Antigravity product website `https://antigravity.google/assets/image/antigravity-logo.png` (referenced as `<link rel="icon">` on `https://antigravity.google/`; chosen over `favicon.svg` because `antigravity-logo.png` has a transparent background rather than an OS `prefers-color-scheme` circle). |

## Packaging

- Included in `package.json` under `build.files` via `"assets/marks/*"`, placing all bundled marks inside the packaged `app.asar` alongside `index.html`.
- Rendered via relative local paths (`assets/marks/*.png|svg`) so offline and packaged Electron builds load them directly without external network calls.
- The Antigravity card displays Gemini quota only. Standalone Codex and Claude accounts retain their own marks.

## Brand-Use Caveats

- **Not MIT-licensed:** These product marks are proprietary trademarks and brand assets owned respectively by **OpenAI**, **Anthropic**, and **Google**. TokenMeter's MIT `LICENSE` applies only to TokenMeter's source code and does not grant rights to these marks.
- **Nominative identification only:** Marks are used strictly to identify the user's own connected accounts inside a local desktop monitoring utility. TokenMeter is not affiliated with, sponsored by, or endorsed by OpenAI, Anthropic, or Google.
- **Redistribution & modification:** Do not modify, recolor, or distort the bundled mark files. Before distributing public binaries or marketing materials containing third-party marks, verify compliance with OpenAI's Brand Guidelines, Anthropic's brand/trademark terms, and Google's Brand Permissions (or substitute neutral fallback labels if required).

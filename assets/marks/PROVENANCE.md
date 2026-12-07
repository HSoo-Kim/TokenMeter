# Product Mark Asset Provenance & Brand-Use Caveats

All files in `assets/marks/` are product marks bundled locally for offline rendering in TokenMeter's Electron window (`index.html`). No live network requests are made to load these assets. The path data of every vector mark is copied verbatim from the source listed below; the only edits are the ones named in the "Local change" column.

## Asset Inventory

| File | Product(s) | Format | Source | Local change |
| --- | --- | --- | --- | --- |
| `openai-black.svg` | Codex (`codex`), light theme | SVG, black OpenAI Blossom | `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_Black.svg` from OpenAI's official logo pack `https://cdn.openai.com/brand/openai-logos.zip` (linked from `https://openai.com/brand/`; source file SHA-256 `75c1e9fffa5e8c437bec1d67197a73992bca45d166c6ff23215185dea8fae92a`) | Root `width`/`height`/`viewBox` cropped from `0 0 716 716` to the Blossom's bounds `180 180 356 356` so the mark fills the 20 px slot; path and fill unchanged |
| `openai-white.svg` | Codex (`codex`), dark theme | SVG, white OpenAI Blossom | `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_White.svg` from the same pack (source SHA-256 `01d158767c4eec0e47bd617e67759c33da0accd1438be1a8d29dfdb99ce87285`) | Same viewBox crop as `openai-black.svg` |
| `claude.svg` | Claude (`claude`) | SVG, `viewBox="0 0 248 248"`, fill `#D97757` | Official Anthropic website `https://claude.com/icon.svg` (byte-identical to `https://assets-proxy.anthropic.com/claude-ai/v2/assets/v1/cd02a42d9-Vq_H3mgS.svg` served on `https://claude.ai/`; LF SHA-256 `b150888bc7257af83e3b85d3c2be4294f88986026f8168f6c12fc1fde6697350`) | None |
| `gemini.svg` | Gemini CLI (`gemini`) & Gemini Web (`gemini-web`) | SVG, `viewBox="0 0 24 24"`, fill `#8E75B2` | Gemini sparkle path from Simple Icons 16.40.0 `icons/googlegemini.svg` (source SHA-256 `a6228d8846040401e941a39ed17459785e8324dbb7b870ce84233c9b3e9863a0`; Simple Icons lists `https://gemini.google.com` as the source and `8E75B2` as the brand colour) | `fill="#8E75B2"` added on the root element (Simple Icons ships the path uncoloured and the brand colour as data) |
| `antigravity.png` | Antigravity (`antigravity`) | RGBA PNG, 276×276 | Official Google Antigravity product website `https://antigravity.google/assets/image/antigravity-logo.png` (referenced as `<link rel="icon">` on `https://antigravity.google/`; SHA-256 `193ba1805de11c23cd0c7a1df92aa0a886708e57350f6f7766100afe5befed73`) | None |

`index.html` picks `openai-white.svg` on the dark theme and `openai-black.svg` on the light theme, the two colour variants OpenAI publishes, so the Blossom is never recoloured in CSS.

## Packaging

- Included in `package.json` under `build.files` via `"assets/marks/*"`, placing all bundled marks inside the packaged `app.asar` alongside `index.html`.
- Rendered via relative local paths (`assets/marks/*.svg|png`) so offline and packaged Electron builds load them directly without external network calls.
- The Antigravity card displays Gemini quota only. Standalone Codex and Claude accounts retain their own marks.

## Brand-Use Caveats

- **Not MIT-licensed:** These product marks are proprietary trademarks and brand assets owned respectively by **OpenAI**, **Anthropic**, and **Google**. TokenMeter's MIT `LICENSE` applies only to TokenMeter's source code and does not grant rights to these marks. Simple Icons' CC0 dedication covers its SVG data only, not Google's trademark.
- **Nominative identification only:** Marks are used strictly to identify the user's own connected accounts inside a local desktop monitoring utility. TokenMeter is not affiliated with, sponsored by, or endorsed by OpenAI, Anthropic, or Google.
- **Redistribution & modification:** Do not modify, recolor, or distort the bundled mark files beyond the changes listed above. Before distributing public binaries or marketing materials containing third-party marks, verify compliance with OpenAI's Brand Guidelines, Anthropic's brand/trademark terms, and Google's Brand Permissions (or substitute neutral fallback labels if required).

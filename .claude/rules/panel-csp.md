---
paths:
  - "src/panel/**"
  - "preview-src/index.ts"
  - "preview-src/events.ts"
  - "preview-src/browserSearch*.ts"
  - "media/main.css"
---

# HoverDeck reference: The webview panel and its CSP

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Panel CSP — the main constraint when extending

The HTML is generated in `AIBrowserView.getHtml()`. Its Content-Security-Policy is strict:

```
default-src 'none';
font-src data:;
style-src ${webview.cspSource};
script-src 'nonce-${nonce}';
frame-src *;
```

What that implies for new functionality:

- **Every `<script>` must carry `nonce="${nonce}"`.** The nonce is regenerated on each
  `getHtml()` call. A script without it is silently blocked.
- **Fonts may only be `data:` URIs.** A separate font file next to the CSS will not load. This
  is exactly why `codicon.ttf` is inlined into `codicon.css` (see below).
- **`img-src` is not allowed at all** (`default-src 'none'`). Displaying images in the panel
  requires adding the directive.
- **No `fetch`/XHR from the panel** — `connect-src` is not allowed. Data has to travel through
  `postMessage` to the extension host.
- The iframe is created with `sandbox="allow-scripts allow-forms allow-same-origin allow-downloads"`.

`navigateTo()` in the webview appends a `vscodeBrowserReqId` query parameter to the URL. That
is a cache-busting hack — it was the only reliable way found to force the iframe to reload.
Upstream also appended the webview's own `id`, and that one is gone on purpose: it collides with
the page's parameter of the same name, so `/product?id=42` reached a last-value-wins server as
`id=<webview uuid>` (breaks-silently #198). Only a name of our own is safe to add.

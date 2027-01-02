# Docs sidebar — read, edit & ask

A Paseo plugin that turns the right explorer into a document workspace beside your agents: open a file from an agent's answer in the sidebar, edit Markdown, HTML, and text files in place, browse the workspace tree, keep documents open as tabs, and quote any selected passage into a side chat with a default model you choose.

![Docs sidebar demo](assets/demo-quote.gif)

37-second demo: [English](assets/demo.mp4) · [中文](assets/demo-zh.mp4)

## What it does

- Markdown rendered as a document, with a source toggle. Relative images load from the workspace.
- Edit Markdown, HTML, and text source views directly in the Docs panel: press the pencil button, change the text, then Save or Cancel. Saves are version-checked against outside edits, restricted to existing files in the workspace, atomic, and keep the file's CRLF or LF line endings.
- Each document remembers its reading position: refreshing, switching between rendered preview and source, entering or leaving edit mode, and returning to an open tab stay at the same place instead of jumping back to the top. Same-view refreshes keep the exact scroll offset; rendered and source views map by relative document progress.
- LaTeX math in Markdown (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`) rendered on the desktop client.
- Word documents (`.docx`, `.docm`) as a simplified reading view with headings, basic formatting, tables, and embedded images on desktop.
- HTML and PDF previews in an isolated document frame on desktop.
- Find in the current document from the toolbar search field: Markdown preview, Markdown source, and Word reading views.
- On the desktop client, open a local document from an agent message in the Docs panel: with the Docs panel closed, the link keeps Paseo's native file tab; with it open, the same link opens beside the chat instead of the center file tab. Ctrl/Cmd+click keeps Paseo's default behavior. Paths written relative to a subdirectory resolve to the unique matching file; ambiguous or missing paths show an error instead of guessing.
- Images inline; other text files as source.
- Relative document links in a Markdown preview open as new tabs in the same panel on the desktop client.
- Quote a passage on the desktop client: select text in a Markdown preview or a text source view, then choose **Quote & ask** in the small bar. A compact side window asks a child background agent in the same workspace, using a configured default quote model when set or otherwise inheriting the most recent agent's provider and model, and streams the answer. The child stays hidden from the workspace's default agent lists, tabs and subagent track unless you choose **Open** in the quote window. Continue the conversation there, copy the quote, or open the child agent as a regular tab. The quote card shows that model and also offers a provider-grouped, searchable model picker with thinking levels; a default or selected model can start a quote even when the workspace has no agent yet. The side chat renders pipe tables and LaTeX math, keeps the quoted passage and first question visible at the top, and it can be dragged by its header, resized from the bottom-right corner, or collapsed with **—**; the **×** in the window header or on the **Document chat** pill ends the side chat, while the pill restores it. The last quote chat is stored with the explorer tab and scoped to its workspace, so the pill survives a panel reload or app restart, hides in another workspace, and returns when you switch back. The pill is also hidden whenever its Docs panel is not visible.
- A default quote model can be set in **Settings → Plugins → Docs sidebar** (or Command Center → **Docs: quote settings** / **文档：引用提问设置**). New quote cards start with that model instead of following the most recent agent; the model picker can still override it for a quote, and choosing **Follow the most recent agent's model** restores the old fallback. The same screen selects the quote agent's **mode**, for example Codex's auto, auto-review, or full-access mode. The mode list combines the modes offered by enabled providers, and a saved mode applies to a quote chat whenever the selected provider supports it. Leaving it on **Auto** prefers `auto-review` when available, then `auto`, and otherwise uses the provider default; Codex quote chats therefore default to auto-review to reduce confirmation prompts. Choosing another provider in the quote card keeps the saved mode when that provider supports it and otherwise uses the Auto fallback.
- Local images referenced in a quote reply render inline, including Markdown image syntax and local image links, images in Paseo's attachment folders, and generated preview images in Antigravity's per-conversation scratch folders (`~/.gemini/antigravity/brain/<conversation>/scratch` and `~/.gemini/antigravity-cli/brain/<conversation>/scratch`). The daemon resolves each image inside the workspace, its own Paseo attachment folders, or those Antigravity scratch folders before reading it, checks real paths after resolving symlinks, and caps each image at 12 MB. Remote images are not loaded.
- Open documents, expanded folders, and tree visibility persist per explorer tab.
- The file tree divider can be dragged to resize it; the width persists per explorer tab.
- Right-click a file in the tree to copy its relative or absolute path. The menu follows the selected UI language.
- Right-click a document tab for the same path menu, or click the active tab again to copy its relative path directly.
- A searchable document drawer lists every open document with full file names, closes individual documents or all of them, and keeps the active tab in view.
- The explorer is workspace-scoped, so switching agent sessions keeps the document area.
- Switch the whole sidebar between Chinese and English from the toolbar. The choice is stored with the explorer tab.

## Screenshots

![File tree, document tabs, and interactive previews](assets/overview.png)

![Quote a passage and ask an agent in the side chat](assets/screenshot-quote.png)

![Provider-grouped model picker with search and thinking levels](assets/screenshot-quote-model.png)

![Tables and LaTeX math rendered in the quote side chat](assets/screenshot-quote-table.png)

![In-document find](assets/screenshot-search.png)

![Open documents drawer](assets/screenshot-documents.png)

![Right-click a file to copy its relative or absolute path](assets/screenshot-copy-path.png)

## Requirements

- Paseo 0.19.0 or later.
- Desktop client for Word, HTML, PDF, and math previews. Markdown text and images work on other clients.

## Install

From the plugin marketplace (after approval):

```bash
paseo plugin add syfu96/docs-sidebar
```

Directly from GitHub, which works before the listing is approved:

```bash
paseo plugin add git:SyFu96/paseo-docs-sidebar
```

From a local checkout:

```bash
paseo plugin install /absolute/path/to/docs-sidebar
```

Then open Paseo's command center and choose **Docs: open on the right**, or pick **Docs** from the explorer's new-tab menu.

Git and marketplace installs run the manifest's preparation command once, which installs the local KaTeX math renderer. A local checkout needs `npm install`.

## Demo workspace

The `examples/` folder is a small Paseo workspace with Markdown, HTML, and Word samples, including math, tables, images, a reference image whose URL is on the next line, and a long file name. Open the folder as a workspace to try the previews and drag the file tree divider.

## Development

```bash
npm install
npm run typecheck
paseo plugin install "$PWD"
paseo plugin reload docs-sidebar
```

The plugin has no separate build step. Paseo compiles the TypeScript entries and supplies the host modules (`react`, `react-native`, `zod`, `@tanstack/react-query`, `@getpaseo/plugin`) at runtime. Math rendering uses KaTeX on the daemon; `paseo-plugin.json` declares `npm ci --omit=dev --ignore-scripts` as the preparation command for Git and marketplace installs. For a local checkout, `npm install` keeps KaTeX available.

## How it works

- `index.client.tsx` registers a workspace panel in the explorer, the quote settings screen, and the command-center entries for opening Docs and quote settings.
- `client/docs-panel.tsx` renders the document tabs, toolbar (including the search field and match navigation), tree, and preview split.
- `client/file-tree.tsx` lazy-loads directories and searches file names.
- `client/preview.tsx` renders Markdown with Paseo's `Markdown` component, and HTML/PDF with `DocumentFrame`. It also runs the search for the toolbar field.
- `client/web.ts` implements Markdown text finding with the CSS Custom Highlight API, and the document selection bar with its small side-chat window.
- `client/doc-quote.ts` formats the quote, starts a child agent with the configured default quote model and mode (or otherwise the most recent agent's provider, model, and mode; a per-quote model picker overrides the model and uses the configured mode when the provider matches), and reads the child's timeline.
- `client/docx-find.ts` and `server/docx-find.ts` find matches in the converted Word HTML and wrap them in anchor targets, so the sandboxed preview frame can highlight and scroll to each match.
- `client/doc-reveal.ts` and `client/doc-reveal-path.ts` route desktop document links from agent messages into the Docs panel. `client/web.ts` installs the listener only inside Paseo's agent chat, reads only the clicked link target, and leaves external links, line-specific links, paths outside the workspace, and modified clicks to Paseo.
- `server/quote-images.ts` serves quote-reply images: it resolves the path inside the workspace root, inside the daemon's own `paseo-attachments` and `desktop-attachments` folders under its Paseo home, or inside Antigravity's `brain/<conversation>/scratch` folders under `~/.gemini/antigravity` or `~/.gemini/antigravity-cli` (after realpath checks), and rejects anything else. `shared/quote-image-source.ts` parses local image sources for both runtimes.
- `server/math.ts` converts TeX math to MathML with KaTeX; `client/markdown-math.ts` and `client/web.ts` inject it after rendering.
- `index.server.ts` handles daemon-side RPCs for listing, reading, writing, searching, converting Word files, finding text in Word files, and rendering math. `server/workspace.ts` confirms every document RPC's workspace root is an active workspace registered on the daemon before a file is read or written.
- `shared/docs.ts` defines the RPC contracts and file-kind helpers.

## Limits

- Word previews are a reading view: page layout, headers and footers, footnotes, equations, fields, and complex merged cells are not reproduced. Legacy `.doc` files are not supported, and macros in `.docm` files are not executed.
- The plugin has its own file tree. Files opened from Paseo's built-in Files tab still open in the center area.
- HTML previews run inline scripts in a sandboxed frame; network access stays blocked. Use Stop scripts to switch to a static preview.
- Markdown relative image paths and document links resolve against the open file; paths outside the workspace are refused. The daemon only serves document requests whose root is an active registered workspace, and editing is limited to existing Markdown, HTML, and plain text files inside that workspace.
- Remote images in Markdown are replaced with a local placeholder. HTML previews block network resources with a content security policy; http(s) links open externally only when clicked.
- Math rendering needs the desktop client; other clients show the raw TeX. Unsupported TeX stays as text.
- Word, HTML, PDF, and math previews need the desktop client.
- Document find is available on the desktop client for Markdown and Word previews through the toolbar search field. It does not search HTML or PDF previews; use the PDF viewer's own find. Ctrl/Cmd+F stays with Paseo's workspace search, so the plugin does not override it.
- Quote & ask is available on the desktop client for Markdown previews and text source views, including Markdown/HTML source and plain text. Rendered HTML, PDF, and Word previews run in isolated frames, so text selected inside them is not available to the plugin. The child agent uses the configured default quote model and mode when set, or otherwise copies the provider, model, and mode of the most recent agent in the workspace; the quote card can also use a specific provider/model/thinking choice, including when the workspace has no agent yet. The settings mode defaults to Auto (prefer `auto-review`, then `auto`, otherwise the provider default), and an explicit mode such as `auto-review` or `full-access` applies to any quote chat whose selected provider supports that mode. The selected passage and document path are sent to that agent's provider only when you use Quote & ask; ordinary previews stay local.
- Chat document links are routed on the desktop client only, for Markdown, HTML, Word, PDF, and text files inside the workspace. External links, paths outside the workspace, and Ctrl/Cmd+click keep Paseo's normal behavior. Line numbers are not carried into the Docs preview; line-specific links to source files keep Paseo's behavior. The integration reads only the clicked link's target and does not read chat content or send network requests.

## License

MIT. See [LICENSE](LICENSE). Math rendering uses [KaTeX](https://katex.org/), also MIT.

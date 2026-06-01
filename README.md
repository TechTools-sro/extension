# Magic Extension — Browser Analytics

A lightweight browser extension that tracks your browsing habits (page visits, time spent,
top sites) and shows them on your **TechTools** dashboard. Your data is private and linked to
your TechTools account.

➡️ **Dashboard:** https://techtools.cz/tools/magic-extension/

## Install (Chrome, Edge, Brave, Opera)

The extension isn't on the Web Store — it installs in about a minute as an unpacked extension.

1. **Download & unzip.** Grab the ZIP
   ([Download](https://github.com/TechTools-sro/extension/archive/refs/heads/main.zip)) and unzip it
   to a folder you'll keep — the browser loads the extension from that folder, so don't delete it
   afterwards.
2. **Open the Extensions page.** Paste `chrome://extensions` into the address bar and press Enter.
   - On Edge use `edge://extensions`, on Brave `brave://extensions`.
3. **Enable Developer mode.** Turn on the **Developer mode** toggle in the top-right corner.
4. **Load unpacked.** Click **Load unpacked** and select the folder you unzipped in step 1.
5. **Pin it & open it.** Click the puzzle-piece icon in the toolbar, pin **Magic Extension**, then
   open the popup.

That's it — the extension auto-links to the dashboard, so your stats show up there automatically
(no User ID to copy). To update later: re-download, then press **Reload** on the extension's card.

## What it does

- Tracks page visits & time spent, per tab.
- Records tab switches and in-page navigation.
- Idle-aware — pauses after a couple of minutes idle/locked.
- Works offline — queues events and auto-syncs every few minutes.
- Auto-connects your anonymous ID to the dashboard.

## Privacy

Analytics are tied to your TechTools account and only visible to you. The popup shows your User ID
and lets you pause tracking or force a sync at any time.

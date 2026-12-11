# TechTools for Chrome

The [TechTools](https://techtools.cz/) toolbar button: search and open every tool, see your latest TechTools Mail, browse and
share your TechTools Cloud files and, only if you turn it on, see where your browsing time goes on your own dashboard.
Works in Chrome, Edge, Brave and other Chromium browsers (version 110 or newer). The source is public so that you can check
every claim below.

## Install

The extension is not in the Chrome Web Store. It installs as an unpacked extension.

1. Download the ZIP from the [extension page](https://techtools.cz/tools/magic-extension/) and unzip it to a folder you keep.
   The browser loads the extension from that folder.
2. Open `chrome://extensions` (`edge://extensions`, `brave://extensions`) and turn on **Developer mode**.
3. Press **Load unpacked** and pick the unzipped `magic-extension-chrome` folder.
4. Nothing opens and nothing is recorded. At install Chrome asks only to "Read and change your data on techtools.cz". Activity
   (browsing time on your dashboard) is off until you turn it on in the popup. Chrome then asks to read your browsing history,
   and the extension gives that access back when you turn Activity off.

To update, extract the new ZIP into the folder that holds `magic-extension-chrome`, so that its files are replaced, and press
**Reload** on the extension's card. If you renamed the folder, replace its contents with the contents of the ZIP's
`magic-extension-chrome` folder. Extracting into the extension's own folder only adds a folder inside it, and Reload then loads the
old version. A new folder is a second install, with a new id. An update from Magic Extension 2.x keeps your id, your settings and
the access Chrome already granted, so Activity goes on where it was. An update from 1.x keeps your id and keeps tracking without
asking again, and leaves the private-network setting off so that your stats do not silently change.

## Permissions

| Permission | When | Why |
|---|---|---|
| `https://techtools.cz/*` | Install | Read your account, mail list, files and the tool catalog from techtools.cz with your sign-in |
| `storage`, `alarms`, `scripting`, `offscreen` | Install, no prompt | Settings, the Activity queue, the cached catalog, the unread badge refresh, Pass page scripts (they run only on sites you allowed), the page that wipes a copied password |
| `https://*/*`, `clipboardWrite` | When you click Allow on websites in Pass | Fill passwords and save and use passkeys on websites, wipe a copied password after 30 seconds. Remove them in Chrome's extension details to stop that |
| `tabs`, `idle`, `webNavigation` | When you turn Activity on | Activity time per page. Given back when you turn it off |
| `downloads` | When you turn on download counts | Count and bytes per day. Given back when you turn Activity off |

## Tools

The Tools tab is a quick launcher. The search box has focus when the popup opens: type, move with the arrow keys and press
Enter to open the tool in a new tab (Ctrl or Cmd keeps the popup open). The list is the public catalog from
`/tool-stats-api/catalog`, fetched without cookies and cached in `chrome.storage.local` for 6 hours, with the last good copy
used when the site cannot be reached. Every entry is checked before it is shown: only `https://techtools.cz/tools/...` pages
are kept, so tools on other TechTools subdomains are not listed. No code comes from the catalog.

## Mail

The Mail tab shows the ten newest messages of your TechTools Mail inbox: sender, subject, date and an unread mark, never a
message body. A row opens that message in TechTools Mail. If you are signed in to TechTools but not to Mail, the tab runs the
same single sign-on as the Mail page. Senders and subjects stay in the popup's memory and are gone when it closes. Once the tab
has seen your inbox, the toolbar badge shows the unread count, refreshed every 5 minutes from `/mail-api/unseen`. Only that
number and a flag are stored. The first answer that says you are signed out clears the badge and stops the refresh.

## TechTools Cloud

The popup shows the account signed in on techtools.cz in this browser profile. If your account needs Premium, **Get Premium** opens TechTools Mail to activate your free lifetime 5 GB with your name and phone number. With Premium, open the **Cloud** tab to browse your files the way TechTools Mail shows them: switch between the **Fast** and the **Slow** storage (each shows how much of it is used), open folders, go back through the path above the list, download a file, or a whole folder as a ZIP, including additional pages. Each file shows its type, size and upload date, and an incomplete upload shows its progress. **Share** creates a one-year Paste Share link to a copy of a completed file from 1 byte to 250 MiB. Copy the link in the popup. Folders and file management are in **Open in Mail**.

**Upload** right in the popup, into the storage and folder that is open: drag files or whole folders onto it (a folder keeps its subfolders: they are made in Cloud, and a folder that is already there is reused; at most 5000 files per drop), use Choose a folder, or press **Choose files** in the Cloud tab. The popup switches to
the Cloud tab and an upload card shows "Uploading 1 of 3", the bytes sent, the speed, the time left and the total percent,
with each file's own bar below. The upload runs in the extension's background worker, so it goes on when the popup closes,
and the popup shows where it got the next time you open it. A finished file leaves the card, a short note says it was
uploaded and the file lights up in the list with a **New** mark. A file that failed stays with its reason, **Try again** and
**Remove**; a waiting file can be removed too. Folders are skipped with a note.
Chrome closes a popup when another window takes focus. If yours closes before you can drop, use **Choose files**.

TechTools Cloud works when Activity is off. The popup reads your account and file list straight from techtools.cz with your
browser's TechTools sign-in, rechecks the account when it gets focus, and keeps names and files in memory only. Only the chosen
tab is saved. A download opens the file address in a background tab, which Chrome turns into a download and closes. **Share** and
uploads are the writes: the server accepts them only from a techtools.cz page, so the extension opens a script-free helper page
on techtools.cz in the background and closes it again when the share or the upload batch is done. The worker reads each file
in 2 MiB pieces and the helper page sends them, the same chunked upload TechTools Mail uses. Files waiting for upload stay in
the extension's own storage (IndexedDB) and are removed when their upload ends. A worker that stopped resumes them on the same
reservation. File names and progress are kept in the worker's memory only.

## TechTools Pass

Passwords and passkeys, kept in your TechTools account and encrypted on your device first.

- **Create Pass** with a master password (at least 10 characters). It derives a key on this device (PBKDF2-SHA256, 600 000 rounds;
  a vault with fewer than 100 000 or more than 10 million rounds is refused) that unwraps a random vault key. Every item is sealed
  with that key (AES-256-GCM, bound to your account and the item kind). TechTools stores only ciphertext and never sees the master
  password, so **nobody can recover a forgotten master password**. The way out is to erase Pass and start again, which needs your
  TechTools account password (five wrong tries lock erasing for 15 minutes).
- **Unlocked** Pass keeps the vault key in the browser's session memory. It locks after 30 minutes without use, after 12 hours in
  any case, when the screen locks (if Chrome lets the extension see that), when you click Lock, when the browser closes, and as
  soon as the browser signs in to another TechTools account. Before a password or passkey leaves the vault, the worker checks
  that the same account is still signed in.
- **Passwords:** add, edit, search, copy the username or password, generate a strong password, and **Fill in** on the open page.
  A login fills on its own host, and on subdomains only when it was saved for the whole site (bank.cz, never a shared domain like
  github.io); a saved port must match and an https login never fills into http. The worker reads the tab's address itself and
  sends the fill to that one document, which checks its origin again. A copied password is wiped from the clipboard after 30
  seconds when you allowed it.
- **Passkeys:** after **Allow on websites**, a site that creates or asks for a passkey opens a small **TechTools window** (an
  extension page that no website can see, cover or click): save it, pick the account to sign in with, or use another device. A
  site you turned down cannot ask again for 30 seconds. Locked Pass, a site with nothing in Pass, a security key request, an
  answer after 3 minutes or "use another device" all fall through to Chrome's own passkey dialog. A site may only name its own
  domain as the relying party, never a public suffix (the bundled Public Suffix List). Pass claims user verification only when
  the site requires it and you typed the master password in that window. Passkeys are ES256, synced, without attestation; the
  private key never leaves the service worker and the popup never sees it. Autofill passkey prompts (conditional mediation) and
  passkeys inside frames go to Chrome.

## Activity

### What is collected

| Data | Detail |
|---|---|
| Page address | Origin and path of the page in the focused tab. By setting, the domain alone |
| Page title | Can be turned off. Off in domain-only mode. A title that is only the address is dropped, because it would hold the query |
| Active time | Seconds per page while the window has focus, the computer is not idle or locked, tracking is not paused and the page is trackable |
| How you got there | `typed`, `link`, `reload`, `bookmark`, `form`, `generated` or `other`, and whether a page sent you on by script |
| In-page navigation | Single-page app route changes, as the stripped address, debounced 2 s per tab. A fragment change is not recorded |
| Referring site | Domain only. Only for a followed link or form, from the previous page in the tab or the tab that opened it. Never an excluded site, and never a private one while **Skip private network pages** is on |
| Audible seconds | Per domain and day. Never titles. A muted tab does not count, and this is kept apart from active time |
| Tab and window counters | Opened, closed, switched, highest count per day. Numbers only |
| Idle and locked seconds | Totals per day, measured only while the browser runs |
| Downloads | Off by default. Only if you turn it on in the settings and Chrome grants the permission. Count and bytes per day |
| Client | Extension version, browser name and major version, operating system, architecture, time zone |
| Id | `user_` plus 32 random hex characters, made on your computer |

### What is never collected

Query strings, fragments, user names and passwords in addresses. Path parts that look like secrets or personal ids (document
keys, reset tokens, meeting numbers, UUIDs, long hex) are replaced with `:token`, `:id` or `:n` before a row is stored. Anything from Incognito. `file:` and other non-web pages.
Private network addresses (localhost, 10.x, 172.16-31.x, 192.168.x, 100.64-127.x, link-local, IPv6 local, `.local`,
`.internal`, `.lan`, `.home`, `.corp`, names without a dot), while the **Skip private network pages** setting is on, which it is
on a fresh install. Sites you exclude. Page content,
keystrokes, form values, cookies. Browser history from before the install. Download file names and addresses, which the worker
throws away when the event arrives. The extension runs no script on any site. On techtools.cz it runs only on the dashboard page and on the Share helper page.

### What you should know

- A path can still say something, for example `/orders/1042`. If that bothers you, use domain-only mode or exclude the site.
- A title can name a product, a person, a video or a search term. Turn titles off if that matters.
- Time stops 2 minutes after your last input, so a quiet read longer than that stops counting and the last 2 minutes of a
  break can count as active. Audio with no input is not active time.
- A page in a background tab is sent only when you first look at it. A page you close without looking at it is never sent, with one
  exception: if it played sound, its domain and audible seconds are in the daily sound figures.
- A page opened during a pause is not sent, even after you resume, until you leave it by a full page load. A route change inside a single-page app is not leaving.
- While paused, nothing is recorded and nothing is uploaded by itself. Rows recorded before the pause wait for the resume.
  **Sync now** sends them right away.
- If the account your id is linked to gets closed, the server refuses that id for good. The extension then stops tracking, drops
  what is queued and says so, and offers a new id.
- Your id works as a key, so treat it like a password. Whoever has it can read its totals for the last 7 days (visits, time, number
  of sites), can add rows under it and, while no account has linked it, can link it to their own account and open its data. Once
  it is linked, the full data is visible only to the TechTools account it is linked to.
- The bridge goes by the document the browser loaded, so a script on another techtools.cz page cannot get your id by rewriting its
  address. That removes the route without a click: a script already running on techtools.cz can still open the real dashboard page
  on a click and be offered the id there. Version 1.4.0 has no such check and cannot be fixed from here.
- The data lives on the TechTools server and has no automatic expiry today. You can export it or delete it on the dashboard
  while the id is linked to your account.
- If you uninstall without linking the id to an account, the id is gone with the browser's storage and its data stays on the
  server where you cannot reach it. Link first if you may want to delete it later.

## How it works

`background.js` starts `lib/tracker.js`, an MV3 service worker that may die at any moment. So every event runs through one
serialised queue, changes state first (in memory and `storage.session`, with the open time segment mirrored to `storage.local`
for a browser crash) and never waits for the network. Rows go to an outbox in `storage.local`. A separate flush sends batches of
at most 200 rows and removes only what the server answered. A 1-minute alarm caps a time segment at the last tick when more than
2 minutes passed, which is how laptop sleep is kept out of the numbers.

| File | Role |
|---|---|
| `lib/sanitize.js` | The one gate: URL stripping, private hosts, exclusions, titles, the last check on every row |
| `lib/tracker.js` | The state machine, the one predicate for "time counts", all event listeners |
| `lib/outbox.js` | Queue, per-row acknowledgement, retry, backoff, envelope |
| `lib/stats.js` | Daily counters and audible seconds as absolute totals |
| `lib/settings.js` | Settings, consent, id |
| `lib/messages.js` | Sender checks: popup and settings actions only from extension pages, the id only to the dashboard content script |
| `content.js` | Dashboard pairing bridge on `/tools/magic-extension/app`. Nothing else |
| `cloud-bridge.js` | Share on the script-free helper page `/tools/magic-extension/session.html`, for the worker only |
| `lib/links.js` | Every address the popup opens, built from constants and checked ids |
| `lib/catalog.js` | Tool catalog parsing, search and the cache |
| `lib/mail.js`, `lib/mail-watch.js`, `lib/badge.js` | Mail list shaping, the unread badge refresh, the badge text |
| `lib/pass-crypto.js` | Pass key derivation, vault key wrapping, item sealing, the password generator |
| `lib/pass-passkeys.js` | Pass as a passkey authenticator: authenticator data, CBOR, ES256 signatures, the relying party check |
| `lib/pass-domains.js`, `lib/public-suffixes.js` | The registrable domain of a host from the bundled Public Suffix List (MPL 2.0, rebuilt with `node tools/build-psl.mjs`) |
| `pass-confirm.*`, `pass-offscreen.*` | The TechTools window that confirms a passkey, and the hidden page that wipes the clipboard |
| `lib/pass-worker.js` | Pass in the worker: the session key, `/pass-api`, filling a login, answering confirmed passkey requests |
| `pass-content.js`, `pass-webauthn.js` | Only on sites you allowed: the fill target (checks its own origin) and the page-world hook of `navigator.credentials`, which hands requests to the worker |
| `popup*.js` | The popup: one module per tab |

There is no build step and the extension has no dependencies. `package.json` exists only for the tests.

## Tests

```sh
node --test test/
```

They run the real worker code against a fake browser whose tabs, storage and clock outlive any worker instance, so a worker death
is a real restart from storage.

## License

See [LICENSE](LICENSE).

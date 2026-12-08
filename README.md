# Gar Seller Assistant

A portable Windows app that helps you auction items in **Monsters & Memories**. Recipients unzip the release (about 1 MB) and double-click **`GarSellerAssistant.exe`**. There's nothing to install and no AI or account is needed.

## Download

**[Download the latest version](https://github.com/Garful/GarSellerAssistant/releases/latest)**: get the zip under **Assets**, unzip it anywhere and run `GarSellerAssistant.exe`. Windows 10 or 11.

The app isn't code-signed yet, so Windows may show "Windows protected your PC". Click **More info**, then **Run anyway**.

## Screenshots

**Auction House:** your sell list with market prices and undercut warnings, and the /auction message builder.

![Auction House tab](docs/screenshots/1-sell-list.png)

**Sales History:** income totals, merchant rank and average prices per item.

![Sales History tab](docs/screenshots/2-sales-history.png)

**Game Log:** what the tool reads from your game's ledger files: detected sales, recent loot and the item link database.

![Game Log tab](docs/screenshots/4-log.png)

**Settings:** server, characters, message format and game folder.

![Settings tab](docs/screenshots/3-settings.png)

## Questions

This tool was created by Gar Baenre on Trem. Feel free to contact in game if you have any questions.

![Info box](docs/screenshots/5-info.png)

## What it does

- **First-time setup:** reads the game's ledger files for all characters, imports past sales, then lets you tick items to auction right away. You can run it again from Settings.
- **WTS Item Manager:** your sell list. Each item has **Modify**, **Remove** and **Sold**, plus an **Add Item** button under the last item.
  - Modify covers price (with quick prices: market, undercut, your last sale, vendor ×2), OBO or firm, open to trades ("or WTT for …"), which character holds it, a private note, and whether it goes in messages.
  - Add Item searches every known item, or picks from what your characters carry (estimated from the logs).
- **WTB Item Manager:** a buy list that works the same way. It is folded away behind **Switch to WTB**.
- **Message Builder:** works on whichever list is active.
  - Styles: all in one (`WTS [A] [B] [C]`, split when too long) or one per item (`WTS [A] x5 30s ea OBO`).
  - Options: prices, quantities, PST and macro blocks.
  - Lines preview as they look in game. Each has a Copy button and a length meter, and there's an optional repost reminder with a chime and a Windows notification.
- **Sales History:** search with character and date filters, average prices per item, and edit, relist or delete individual sales.
- **Sales Report Summary:**
  - Charts: weekly income, where your coin came from, top earners, best days to sell, an hour-of-day heat strip, and income by character.
  - Fun facts: merchant rank, sales streaks, biggest sale, time to sell and best customers.
- **Game Log:** detected sales, recent loot (+ Sell), recent trades, link database stats and pasting links.
- **Advanced AI Features (WIP):** an optional Anthropic API key unlocks the message polisher and price advice.

## Where the data comes from

| What | Source |
|---|---|
| Item game links | A link list ships in `seed/item-links.json`. More links come from your ledgers, mnm-db open data and pasted links. When someone clicks **Item Link Lookup**, the app checks the wiki for that one item only. All are saved in `data/links.json` |
| Market prices | mnm-db.com `auctions.json` (/auction chat it collects), refreshed every 10 minutes |
| What you carry | Your ledgers: picked up minus sold, traded, dropped or destroyed (a best guess). Trade logs record a bogus quantity for single items (a traded Whalebone Spear shows as 20), so a traded item counts as 1 when it's gear or the number is over 20, the biggest stack. If your logs show the item really stacking, the logged number is kept (see `tradeItemQty` in `lib/ledger.js`) |
| Vendor prices | Your own vendor sales in the ledgers |
| Your lists and sales | `data/db.json` next to the .exe. Use **Settings → Save a backup** |

## How it's built

- `host/GarSellerAssistant.cs`: the Windows program.
  - A small C# window on .NET Framework 4.8, which is part of Windows.
  - It shows `ui/` in Microsoft Edge WebView2, the browser engine built into Windows 10 and 11, so no browser engine is bundled.
  - It handles copy, notifications, file and folder dialogs, and allows only one copy to run at a time.
  - For the app logic it provides file access (`HostFs`, a WebView2 host object; writes only inside the data folder) and internet requests (only `mnm-db.com`, the wiki for single-item lookups, and `api.anthropic.com`).
- `lib/core.js`: all app logic and routes, called through `core.call(method, url, body)`.
- `lib/*.js`: the ledger reader, link database, prices, message builder, coin maths and optional AI.
- `web/`: small stand-ins for Node's `fs`, `path` and `os` that call the exe, and the entry point for the bundle.
- `tools/build-core.mjs`: bundles `lib/` (and the Anthropic SDK) with esbuild into `ui/core.js`, which runs in the window. It's a build file: edit `lib/`, not `ui/core.js`.
- `ui/bridge.js`: starts the app logic, routes `fetch` through the exe, and holds the fixed list of calls the window can make (`window.gsa`). The page itself has no network access.
- `ui/`: the window (HTML/CSS/JS), artwork (`ui/art`, original SVGs) and the Cinzel font.

There is no web server, no open port and no Node.js at run time. Node.js is only used to build.

**Release layout:**
- At the top: `GarSellerAssistant.exe` and `READ ME FIRST.txt`.
- In `app/`: everything else (`ui` with the bundled `core.js`, `seed`, `package.json`, the WebView2 SDK DLLs and `licenses`).
- `data/` is created next to the .exe. The WebView2 cache goes to `%LOCALAPPDATA%\Gar Seller Assistant`.

To develop, run `npm install`, then `npm start`. This bundles `ui/core.js`, compiles the .exe into `build/dev` and runs it on the project folder with test data in `build/dev-data`. Set `GSA_DEVTOOLS=1` for F12 developer tools.

## Building a release zip

1. Bump `version` in `package.json`. This branch uses letters: `0.4.0-a` shows as v0.4a, then `0.4.0-b` (v0.4b), and so on.
2. Run `node tools/package.js`. In order, it:
   1. Refreshes the price snapshot and the extra item links.
   2. Bundles the app logic into `ui/core.js`.
   3. Compiles the .exe with the C# compiler that ships with Windows, including the icon, version details and manifest.
   4. Copies the app files plus the licences of everything bundled into `ui/core.js`.
   5. Writes `dist/GarSellerAssistant-v<version>.zip`. It never includes your `data` folder.
3. The WebView2 SDK DLLs (Microsoft-signed, BSD licence) are in `host/vendor`.
5. If you change the emblem, regenerate the icons with `npx electron tools/make-icons.mjs`. Electron is only a development dependency, used for this.

Item Link Lookup checks one item at a time. There is no bulk lookup.

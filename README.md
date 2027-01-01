# BeltStock - V-belt inventory and counter sales

**Choose one shop host:** the Windows PC setup below, or the new Android phone-host option. The selected device keeps the authoritative stock, shared order, automatic backups and action log. Do not run two separate hosts for one shop.

**Already have stock in the HTML file?** [Move existing stock](#move-existing-stock) before entering transactions on the PC. Installing the app does not import another browser's inventory.

| Where | What to use |
| --- | --- |
| Shop PC, Windows x64 | **BeltStock-Setup.msi** installs for the current Windows user. The separate [BeltStock.exe](./BeltStock.exe) runs the same host without installation. Choose one, not both. |
| Android 10 or newer | [BeltStock.apk](./BeltStock.apk) is the signed Android app. Choose **Host on this phone** to make it the shop server, or **Connect to a shop** to use an existing host. Use an up-to-date Android System WebView. |
| Second PC, Android or web browser | Open the host's private Tailscale HTTPS link (Windows host) or `http://100.x.x.x:4891/` link (phone host) in Chrome or Edge. No second server. |
| One device only, no server | [V-Belt Inventory.html](<./V-Belt Inventory.html>) is a separate, local-only inventory. It does **not** sync. |

**New in 3.1:** an Android phone can host the SQLite shop database and sync other devices over Tailscale. The 3.0 features include editable minimums, shelf counts and uploads, multi-size sales, a shared supplier order and QR pairing. Sharing stays on your private Tailscale network; there is no public website or cloud database.

## Start on Windows

1. Use the Windows account that will run the shop. Double-click **BeltStock-Setup.msi** and open the **BeltStock** desktop or Start shortcut. Alternatively double-click the portable EXE. Neither requires Node.js or Excel. The Windows packages are unsigned; follow your Windows or workplace approval process.
2. If the browser does not open automatically, open the address printed in the console, normally [http://127.0.0.1:4891](http://127.0.0.1:4891), in current Chrome or Edge. Wait for **Synced**. You can use this PC without Tailscale.
3. Keep the PC awake and the console open for live sharing. Closing the browser does not stop the host. Once all devices finish syncing, press **Ctrl+C** in the console to stop it. Reopen the shortcut after restarting Windows.

**Updating or uninstalling:** finish syncing, save a separate backup, close the clients and stop the host first. Install the newer MSI under the same Windows account, or replace the portable EXE. The installer puts the program in `%LOCALAPPDATA%\Programs\BeltStock`, not the stock folder `%LOCALAPPDATA%\BeltStock`. Windows **Settings > Apps** removes the installed app, not the stock folder. The portable EXE and installed app use the same data by default under the same account. Do not run two hosts against one folder. Reopen web clients online and reload if they still show the old layout. Update the APK separately.

For one browser without a host, double-click [V-Belt Inventory.html](<./V-Belt Inventory.html>). **Local file** means browser-only storage, **no shared sync and no automatic external files**. Use **Backup > Download backup** regularly. Keep the same file path, browser and profile. Do not use private browsing or clear site data.

### Move existing stock

1. In the original browser and profile, open the HTML inventory that shows your stock. Choose **Backup > Download backup** and keep the JSON file. Note the total and a few belt balances.
2. Start BeltStock and open the local PC address above. If it already shows stock, download a separate backup of that stock first.
3. On the shop PC choose **Backup > Restore from backup**, select the old JSON, check the proposed quantities and confirm **Replace inventory**. This **replaces**, rather than merges, stock, minimums, the order draft and active history.
4. Check the total and sample balances. Use the hosted shop from now on. Changes in the old file will not transfer automatically.

## At the counter

The app opens on **A** with large squares. The 402 standard sizes are **A20-A108**, **B24-B200** and **C35-C170**. Select a series for larger squares, **All** for the three color-coded groups, **Fit screen** for smaller squares or **Larger tiles** to switch back. Small screens can scroll.

| To do this | Use |
| --- | --- |
| Check availability | Type `A50` or tap its number. The large number is pieces available, not the minimum. Type `50` to compare A50, B50 and C50. Press `/` to search and Enter on one match to select Quantity. |
| Receive one belt | Tap **+** on the square. |
| Sell one belt | Tap **-** on the square. It is disabled at zero. |
| Receive or sell several | Tap the belt number, enter a positive whole **Quantity**, then **Add stock** or **Sell**. A sale cannot exceed available stock. |
| Sell different sizes together | Select **New sale** or press **F2**. Add each size and quantity, then select **Record sale** once. |
| Change one minimum | Tap **Min** on its square (`m` in compact view). Type a whole number and press Enter or tap outside. Escape cancels. In the large detail editor, use **Save**. |
| Change many sizes | Choose **Bulk edit** to enter physical counts and minimums or import a sheet. |
| Find available sizes only | Turn on **In stock only**. Select a series to leave a search. |

Green quantities indicate stock. Amber means the belt is below its minimum. Previously saved A/B/C sizes outside the listed ranges remain sellable until stock reaches zero; new receipts for those sizes are blocked. Other codes, such as `D15`, can be entered by exact search.

### Multi-size sale

In **New sale**, type `A50`, enter `2` and press Enter or **Add item**. Repeat for `B24` and `1`. Repeating a belt adds to its line. Edit quantities or **Remove** lines before checkout. Closing without **Record sale** cancels the ticket. The temporary ticket is not shared or kept after a reload.

**Record sale** deducts the whole ticket together. If one line is unavailable, the sale cannot be partially applied. If another device sold the stock while you were offline, check **Review** before entering anything again. This is a stock checkout, not payment processing, pricing or tax invoicing.

### Bulk edit and file upload

**Available means the exact amount on the shelf.** If the app shows 6 and you enter 3, stock becomes 3, not 9. Use **Add stock** instead for a delivery. **Minimum** is the desired stock level, not a supplier's minimum purchase size.

1. Choose **Bulk edit**. Filter by series or belt number. The faint values are the current quantities. Type into individual cells; Enter goes to the next row.
2. To assign a common value, tick belts or use the header checkbox for all visible rows. Enter **Stock**, **Min** or both above the table and click **Fill selected**. Selections persist across filters, so check the selected count. A checkbox is not required for individual edits.
3. Choose **Preview changes**. Review every old and new value. A dash means no change. Use **Edit** to go back, close to cancel, or **Confirm changes** to apply the batch.

For a file, choose **Bulk edit > Download template**. Fill the first sheet, **Counts**, which lists the 402 standard belts plus any other eligible sizes. The **Reference** sheet is a snapshot of current stock and targets; it is not imported. Save as `.xlsx`, or use a comma-separated `.csv` like this:

```csv
Belt,Available,Minimum
A50,3,5
B24,10,8
C35,,7
A51,0,
```

**Blank leaves a field alone. Zero sets it to zero.** Here C35 only gets a new target and A51 only gets its stock cleared. Use **Upload Excel / CSV** to open the same preview, then confirm. Uploading replaces unsaved edits in the editor after confirmation. Nothing is saved to stock until **Confirm changes**.

- Use `Belt` and at least one of `Available` or `Minimum`. The stock CSV's `Belt number` header also works. Use whole, nonnegative values and a file no larger than 2 MB. Do not upload the order workbook as a count sheet.
- Unknown or duplicate sizes, invalid headers or bad quantities reject the file as a whole. Correct the indicated row and retry.
- Check older files against today's counts before confirming. The app compares edited fields against the snapshot taken **when Bulk edit opened**, not when a file was created. If another device changed one of those values, the batch is rejected or held together. Check **Review**, reconcile the stock and reopen **Bulk edit** for a fresh snapshot.

### Minimums and shared purchase orders

Each belt's suggestion is `max(0, minimum - available)`. With A50's minimum at 5, having 6 or 5 suggests nothing, 3 suggests 2, and 0 suggests 5. Minimums start at zero. Setting a minimum to `0` stops automatic suggestions for that size.

1. Choose **Generate order** (**Order** on small screens). **My order** starts with all suggested sizes, regardless of your current series or search. It is **one shared draft** across the shop's synced devices.
2. Type a belt and quantity and press **Add item**. This adds to an existing line or creates a new one, including for a fully stocked size. Edit the order quantity directly to set an exact quantity. Press Enter or leave the field to save. Use **Remove** or enter `0` to omit a line.
3. **Below minimum** shows actual shortages before edits. **Out of stock** shows every zero-stock size, including those without a target. Use **+ Add** to put a missing line back.
4. Manually edited or removed lines stay that way, even as stock changes. Untouched lines follow live shortages. **Reset to suggested** clears **everyone's** manual edits after confirmation. Order edits never change shelf quantities or minimums.
5. Wait for **Synced**. **Copy order** prepares text to paste into a supplier message. **Download Excel** saves an `.xlsx` with the edited **Order** and all **Out of stock** sizes, including their order quantities. Neither option sends an order. Record arrivals with **Add stock**, then reset manual edits when ready for the next order.

The number on **Generate order** and the **Place an order** banner use the **actual shortage**, not the manual order total. The banner appears in the open app only when the sum of shortages **exceeds 100**. At 100 there is no banner; at 101 it appears. This is not a background phone notification.

### Correct mistakes

**History** shows active receipts, sales and stock-count adjustments, newest first. Multi-size changes have one row per stock movement. Select individual rows or **Select shown**. **Show more** adds another 30 rows.

- **Undo last entry** reverses the newest active transaction.
- **Undo selected** reverses several movements together. Undoing a count reverses the stock difference, not the minimum. Edit the minimum separately if needed.
- **Delete additions** is enabled only for receipts, not sales or count adjustments.

Check the confirmation. Reversed entries disappear from History but stay in the log. A batch that would leave a sale without enough stock is rejected in full. Check the related sales rather than entering a second correction.

## Backups, audit and recovery

On the shop PC press **Win+R**, paste `%LOCALAPPDATA%\BeltStock` and press Enter. The EXE also prints the actual folder on startup.

| File | Purpose |
| --- | --- |
| `inventory.sqlite` | Primary database. Keep this with the shop; do not edit it manually. |
| `BeltStock-backup.json` | Automatic, restorable copy of the transaction ledger. |
| `actions.jsonl` | One line per accepted action, with sequence, time received, source and event details. |

After each accepted batch the PC refreshes both readable files. They include receipts, counter sales, count adjustments, minimum changes, undo/delete decisions, restores, order edits and resets, export actions and discarded changes. Undo never erases earlier audit entries. The PC cannot back up an offline device's changes until they sync.

**Keep dated copies off the shop PC.** After all devices show **Synced**, use **Backup > Download backup** and **Download log**, or copy the two readable files to a trusted separate drive. **Export stock CSV** is a current quantity list, not a backup. A device download reflects that device's view, including queued entries but not changes held for review.

To recover, pause sales, sync devices and keep a copy of the current data first. Restore the JSON on the shop PC as described above. Old and current backup formats are supported. Restore records a new action and keeps the destination's previous audit; retain the source log separately for its full history. If the database is missing or empty but copies remain, startup stops to protect them. Keep the old folder intact, use a new empty data folder and unused port as shown below, then restore the saved JSON.

## Host the shop on an Android phone

This is an alternative to the Windows shop PC, not an additional host. The Android app keeps the authoritative SQLite database in its private app storage and serves BeltStock to trusted devices over Tailscale. It does not use a cloud service or require Windows Tailscale Serve.

1. Install the current signed [BeltStock.apk](./BeltStock.apk) on the phone and open it. Choose **Host on this phone** and allow notifications when prompted. Keep the app's ongoing **BeltStock shop** notification visible. If notifications are denied, Android may hide this status even if you choose to host anyway.
2. If the shop already has stock on Windows, first wait for all devices to sync. On the Windows shop, use **Backup > Download backup** and transfer that JSON file to the phone. In the phone app, use **Backup > Restore from backup** to import it before connecting other devices. Confirm the total and sample quantities. This creates a separate phone shop; do not keep entering transactions in the old Windows shop.
3. Install and connect [Tailscale for Android](https://tailscale.com/download/android) on the phone. In BeltStock choose **Install > Set up private devices**, then **Check again**. If automatic detection does not find the address, enter the phone's private `http://100.x.x.x:4891/` address shown in Tailscale and choose **Show QR**.
4. On each other device, connect Tailscale to the same tailnet and scan the QR or open that `http://100.x.x.x:4891/` link. The Android APK can connect directly; a current Chrome or Edge browser can also use the link. Verify **Synced** and compare a belt quantity with the phone.
5. Keep the phone charging, Tailscale connected, and BeltStock allowed to run in the background (set battery use to **Unrestricted** if Android offers that option). Do not force-stop the app. The persistent notification shows whether the host is ready. **Stop phone host** in the device dialog intentionally disconnects other devices.

The phone writes its transaction backup and audit log automatically in its private app storage; use **Backup > Download backup** and **Download log** to save copies elsewhere regularly. The phone must stay powered on and reachable for live sync. Android battery management, a stopped Tailscale VPN or the phone being offline will interrupt service; a foreground service reduces, but cannot eliminate, those risks.

Phone-host links use plain HTTP **inside the encrypted Tailscale connection**. The host rejects connections from outside Tailscale, but anyone with tailnet access to the phone's port can use the shop; there is no separate app sign-in or staff permission system. Restrict tailnet access to trusted shop users and do not use router forwarding or a public link. Because an HTTP IP address is not a secure browser origin, browser installation/offline caching and cross-tab locking may be limited. For the most reliable phone-host client, use the Android APK. The Windows-hosted HTTPS option below retains the usual PWA behavior.

## Android and other computers on different Wi-Fi (Windows host)

The shop PC is the shared source of stock. Use **private Tailscale Serve**, not public Funnel or router port forwarding. The app has no separate staff password: only grant access to trusted inventory users. Anyone with access to the shop can record sales and reverse entries.

### Once on the shop PC

1. Start BeltStock and check the local address. Install [Tailscale for Windows](https://tailscale.com/download/windows) and sign in to the shop's private network (tailnet). Limit access to the shop PC's TCP port 8443 to approved staff in your Tailscale access rules.
2. In BeltStock choose **Install > Set up private sharing**. The PC checks for an existing matching rule. If the QR is already shown, verify the address and skip to the phone steps.
3. In PowerShell run `tailscale serve status` first. If port 8443 is in use, choose a different unused HTTPS port and adjust the access rules too. Use **Copy command** in the app for your current local port. With the defaults, run:

   ```powershell
   tailscale serve --bg --https=8443 http://127.0.0.1:4891
   tailscale serve status
   ```

4. Follow Tailscale's prompt to enable HTTPS certificates if required. Choose **Check again** in BeltStock. If detection is unavailable, paste the **Available within your tailnet** HTTPS address including its port, for example `https://shop.example.ts.net:8443/`, and choose **Show QR**. Use the real printed address, not this example. Use only the root address, with no extra path or query.
5. **Copy shop link** or scan the QR on the other device. The QR is generated locally. The link is not a password or a grant of access. You still need Tailscale on each remote device.

`--bg` keeps the private forwarding rule after a restart. It does not start BeltStock. To stop only this rule, run `tailscale serve --bg --https=8443 off` with the port you used. See [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) and its [command reference](https://tailscale.com/docs/reference/tailscale-cli/serve).

### Browser or installed web app (PWA)

1. Install [Tailscale for Android](https://tailscale.com/download/android) or [Tailscale for your computer](https://tailscale.com/download). Connect as an approved user on the same tailnet. Use an untagged user-owned device so Serve supplies its user identity.
2. Scan the QR using the phone camera or open the private **HTTPS** link in a current Chrome or Edge browser. Do not use `127.0.0.1` there; it refers to that device. Wait for **Synced** and compare a belt with the shop PC.
3. The web version works straight away. For a home-screen or desktop icon choose **Install > Install app** when offered. Otherwise use Chrome's **Add to Home screen > Install** on Android, or **Install** in the Chrome or Edge menu on desktop. No APK is required for this option.

### Android APK

1. Connect Tailscale as above. On Android 10 or newer, update Android System WebView and Chrome. In the phone browser open the private shop link, then **Install > Download Android APK**. Alternatively transfer the signed **BeltStock.apk** from the installation ZIP.
2. Open the APK and follow Android's installation prompts only if permitted by device policy. Use only the shop's trusted package. If installation from that source is blocked, use the web app instead.
3. Return to the private shop in Chrome and choose **Install > Open in APK**, or launch **BeltStock** and paste the shop link. Verify the address and choose **Connect**. Wait for **Synced**. The app remembers the shop. To change it, finish syncing and use **Install > Change shop** in the APK.
4. Use Android's document picker to open count sheets or choose where to save exports. For an update, finish syncing, download the newer APK in the browser and install it over the existing app. It must have the same signing key. Do not uninstall with pending changes.

The APK bundles the interface; the PWA caches it in the browser. They have separate local queues, so pick one per counter and never enter a sale twice. Both require a first successful connection to the shop. Before relying on offline use, open online once, disconnect, reopen the same app to check the grid, then reconnect and verify **Synced**. For a live check, compare the next normal receipt or sale across devices on different networks.

Remote live updates require network access, Tailscale and a running shop PC. The local tests simulate remote clients. They do not replace checking a physical phone and your own tailnet.

### Offline work and conflicts

- **Synced:** the device is caught up as of the last successful check. The app checks after changes, on reconnect/focus and about every five seconds while visible. Tap the status and **Sync now** to check immediately.
- **Offline / queued:** saved actions are held in this app or browser's local database and reflected on this device. The queue counts actions, not pieces. Reopen the same app/profile when connected. Do not clear storage, uninstall the app or re-enter pending sales. Other devices may have sold stock meanwhile.
- **Review:** a held change is excluded from the shared result. Open **Review** on the device that made the change. If two devices sold the last A50, the later sale waits here rather than making stock negative. For a count or ticket, expand **Review all sizes**. Check actual stock, correct it if necessary, **Sync now**, then **Retry**. Use **Discard** only if the change should not count; confirmation is logged.
- Conflicting edits to a minimum, a count or the same order line are not automatically overwritten. Check the latest shared value. If the old value no longer applies, discard the stale edit and enter a fresh one. A reset also checks that the shared order has not changed.
- Only the local shop PC address permits a shared restore. Inventory changes queued against a previous state are held for review after a restore, not applied silently.

### Troubleshooting

- **No browser or port busy:** check the EXE console and open the printed address. Do not launch a second host for the same shop.
- **Cannot sync:** verify the PC is awake, the EXE is open, Tailscale is connected on both devices, and the private HTTPS address and access rules are correct. Check `tailscale serve status`.
- **No QR automatically:** detection looks for the standard Windows Tailscale installation and an HTTPS root forwarded to this host. Copy the private link from Tailscale manually if necessary. Never use a public Funnel address.
- **Still seeing the old UI:** after completing all queued work, close and reopen the web app online, then reload. Update the APK from the shop link. Do not clear app data to force an update.
- **PC file backup failed:** leave queued items alone. Check disk space, folder permissions and whether another program has locked the files. The app retries without recording the same transaction twice.
- **Different shop or history:** do not clear the device. Save a backup, note any held changes and reconnect to the original shop. A different database is a different shop.

## Make small changes yourself

These commands and source links are for the full development workspace, not normal shop use. The installation ZIP contains the Windows installer, APK, standalone HTML and this guide, not source code, development tools, signing files or inventory. Start PowerShell in the parent folder. Download a backup, finish syncing and stop the EXE before rebuilding.

```powershell
Set-Location 'C:\Arpit\INV APP'
$node = '.\.tools\node-v24.24.0-win-x64\node.exe'
Select-String -LiteralPath '.\V-Belts\ledger.mjs' -Pattern 'const ranges','orderThreshold'
notepad.exe '.\V-Belts\ledger.mjs'
```

`Select-String` prints matching lines and their numbers. Open the appropriate source in your editor and use **Ctrl+F** for the text below. Do not edit generated files: a rebuild replaces them.

| Change | Source and search text |
| --- | --- |
| Size ranges | [ledger.mjs](./ledger.mjs), `const ranges`. Both endpoints are included. For example, `A: [20, 110]` would add A109 and A110. |
| Alert threshold | [ledger.mjs](./ledger.mjs), `orderThreshold = 100`. Set it to `50` to warn at 51. `shortageAlert` uses strictly greater than. |
| Order calculation | [ledger.mjs](./ledger.mjs), `Math.max(0, minimum - available)` in `replay`. Change individual minimums in the UI, not here. |
| Default series and view | [app.html](./app.html), `let series = 'A', large = true` and the corresponding tab's `aria-pressed` setting. |
| Square size and spacing | [app.html](./app.html), `.large .group`. Fewer desktop columns than `repeat(10,...)` make squares larger. The `90px` and `78px` minimums apply at smaller widths. `fitTiles()` controls compact mode. |
| Fonts and colors | [app.html](./app.html), `:root`, `[data-series=A]`, `.large .code` and `.large .balance`. |
| Square minimum field | [app.html](./app.html), `.tileMin` for layout and `updateTile` for saving on blur. |
| Purchase order and checkout | [orders.mjs](./orders.mjs), `setLine`, `showOrder`, `#completeSale`, `#copyOrder` and `#excel`. [ledger.mjs](./ledger.mjs) keeps manual order quantities separate from shortages. |
| Count editor and template | [bulk.mjs](./bulk.mjs), `showRows`, `review`, `#template` and `readSheet`. [counts.mjs](./counts.mjs) checks headers and numbers, then creates old/new pairs for the preview. Change template headers and parser together. |
| Export formatting | [ui.mjs](./ui.mjs), `workbook` for column widths and colors, `download` for browser and Android saves. |
| Device pairing | [devices.mjs](./devices.mjs), `installOptions`, `showQR` and `serveCommand`. [link.mjs](./link.mjs) validates private links. Keep the Android address rules in [MainActivity.java](./android/MainActivity.java) and the tailnet HTTP checks in [AndroidShopService.java](./android/AndroidShopService.java) consistent. |
| Sync interval | [store.mjs](./store.mjs), `setInterval` (`5000` milliseconds = 5 seconds). [sw.js](./sw.js) caches the app, not stock responses. |
| Storage and startup | [host.mjs](./host.mjs), `openShop` and `publish` manage the Windows database and files. [AndroidShopStore.java](./android/AndroidShopStore.java) owns the phone database and backups. Do not rename storage keys or change saved events. |
| Release versions | [packages.mjs](./packages.mjs), raise `version` and the Android integer `versionCode` for a distributed update. Keep the Android package ID, signing key and the installer upgrade GUID in [setup.wxs](./setup.wxs) stable. |

### Build and test

Run in the same PowerShell window. `& $node` runs the local Node executable. For quick UI changes use the first command and reopen the standalone HTML. For a release use the full build, then run the tests against those exact outputs.

```powershell
# Fast preview only. Does not sign or update the installers.
& $node .\V-Belts\build.mjs --html-only

# Full release: standalone HTML, signed APK, Windows EXE, then MSI.
& $node .\V-Belts\build.mjs

# Run all seven test files after a successful build.
& $node --test .\V-Belts\ledger.test.mjs .\V-Belts\counts.test.mjs `
  .\V-Belts\engine.test.mjs .\V-Belts\host.test.mjs .\V-Belts\inventory.test.mjs `
  .\V-Belts\sync.test.mjs .\V-Belts\package.test.mjs
```

[build.mjs](./build.mjs) bundles the interface and its libraries into one page. [packages.mjs](./packages.mjs) compiles the Java activity, phone HTTP service and SQLite store, packages the same page and icon into Android, aligns the APK and calls [sign.ps1](./android/sign.ps1) to sign and verify it. The Windows build embeds the page, service worker, icons and signed APK in one EXE. WiX wraps the EXE in a per-user installer with desktop and Start shortcuts.

For just the A50 and Excel check use `& $node --test --test-name-pattern="A opens" .\V-Belts\inventory.test.mjs`. If you intentionally change ranges or thresholds, update their expected results too. Restart the rebuilt EXE and reload web clients online. A rebuilt APK must be installed on the phone to change its bundled UI.

- [ledger.test.mjs](./ledger.test.mjs): calculations, purchases, sales, count corrections, reversals and old backups.
- [counts.test.mjs](./counts.test.mjs): headers, invalid and duplicate rows, blanks and zeros.
- [host.test.mjs](./host.test.mjs): isolated database, backup failures, duplicate requests and simulated Tailscale Serve headers.
- [inventory.test.mjs](./inventory.test.mjs): isolated browser profiles, squares, rapid taps, minimums, checkout, imports, order exports, alert, History and a simulated Android bridge.
- [sync.test.mjs](./sync.test.mjs): temporary Windows shops, two browsers, offline reload, shared order and count conflicts, lost confirmations, restore, EXE restart, QR decoding and the served APK. No live shop records are used.
- [package.test.mjs](./package.test.mjs): reads the Android activity, phone service, SQLite store and page; validates and extracts the MSI; checks shortcut targets and compares the installed binary to the built EXE. No installation on the test PC. WiX can report ICE91 because this package intentionally installs for one user, not every Windows account.

**Build prerequisites (not needed at the counter):**

- Node 24 for tests. The Windows x64 Node 26 builder is in `.\.tools\beltstock-build\node_modules\node-win-x64\bin\node.exe`; `BELTSTOCK_NODE` can point to another compatible `node.exe` with `--build-sea`.
- Libraries from the parent `node_modules`: `esbuild`, `@resvg/resvg-js`, `zod`, `write-excel-file`, `read-excel-file`, `papaparse`, `@zxing/library`, `jszip` and `playwright-core`. If tests report a missing Chromium shell, run `& $node .\node_modules\playwright-core\cli.js install --only-shell chromium`.
- JDK 21, Android SDK platform 36 and build-tools 36.0.0, Windows PowerShell and WiX 4 with a compatible .NET runtime. This workspace uses local tools under `.\.tools\beltstock-build`. For standard installations set `JAVA_HOME` to the JDK folder, `ANDROID_HOME` to the SDK root and `BELTSTOCK_WIX` to the full path of `wix.exe`.

**Keep the Android signing identity safe.** The first full build creates a private PKCS12 keystore and a Windows-user-protected password in `%LOCALAPPDATA%\BeltStock-Build\android`. Later builds reuse them. Preserve the original signing environment and a secure, recoverable backup; the protected password file alone is not portable to another Windows profile or PC. Losing access to the key prevents in-place APK updates. Never send the signing folder with the app or store it in source control.

To recreate the installation ZIP after tests pass, list only the four public files. The MSI already contains the EXE, so the ZIP does not need a second copy:

```powershell
$files = '.\V-Belts\BeltStock-Setup.msi', '.\V-Belts\BeltStock.apk',
         '.\V-Belts\V-Belt Inventory.html', '.\V-Belts\README.md'
Compress-Archive -LiteralPath $files -DestinationPath '.\V-Belts\BeltStock-Install.zip' -Force
```

### Practice without touching live stock

Use a separate PowerShell window in the parent folder, an unused port and a new data folder. The port separates the browser's local data; the folder separates the PC's database and backups.

```powershell
$env:BELTSTOCK_DATA = Join-Path $env:LOCALAPPDATA 'BeltStock-Practice'
$env:BELTSTOCK_PORT = '4892'
.\V-Belts\BeltStock.exe --no-open
```

Open `http://127.0.0.1:4892` manually. Try adding 6 A50, setting its minimum to 5, then selling 3. The order should show 2. **Ctrl+C** stops the practice host. Close that PowerShell window to drop the overrides. Reusing the practice folder reopens its previous records. Do not point two running hosts at the same folder.

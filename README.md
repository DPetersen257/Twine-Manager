# Twine Manager

A browser extension (Manifest V3, Chrome and Firefox) for viewing and editing variables and saves in Twine games that run in the browser.

| Story format | Variables | Saves |
| --- | --- | --- |
| SugarCube 2 | Live: edit `State.variables` and `_temporary` variables while you play | Export the current game to a `.save` file, import a `.save` file, load or delete browser save slots |
| Harlowe 3 | Through save data: edit the current game's saved session (then reload), or any save slot | Export all slots plus the current session to JSON, restore slots from that file, delete slots |
| Chapbook, Snowman | Not yet | Not yet |

Tested with SugarCube 2.37.3, SugarCube 2.36.1 and Harlowe 3.3.9.

## Install (developer mode)

> **Load the `src` folder, not the repository root.** The extension's `manifest.json` lives in `src/`.

**Chrome / Edge**
1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `src` folder.
3. For games saved as local `.html` files, click **Details** on Twine Manager and turn on **Allow access to file URLs**.

**Firefox (140+)**
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and pick `src/manifest.json`.
3. In `about:addons`, open Twine Manager → **Permissions** and allow access to all websites (and local files if needed).

## Using it

Open a Twine game, then click the Twine Manager toolbar button.

- **Variables tab.** Click a value to edit it; press Enter or click away to save. Booleans are checkboxes. Click ▸ to open objects, arrays, maps and sets. `{ }` edits a value as JSON (`{"$map": [[k, v]]}`, `{"$set": [...]}` and `{"$date": "…"}` stand for maps, sets and dates). `✕` deletes (click twice).
- **SugarCube:** edits apply immediately. The page text doesn't change until the next passage, or until you press **Re-render now**. Re-rendering runs the passage's code again, so a passage that adds gold on load adds it again.
- **Harlowe:** Harlowe keeps its variables private, so Twine Manager edits its save data instead. Pick **Current game**, make your edits, then press **Reload game**. Harlowe replays the current passage when it reloads, so code in that passage runs again. Don't take a turn between editing and reloading, or the game overwrites your edit. To edit a save slot, pick it from the list, edit, and then load it from inside the game. Values are Harlowe code: text needs quotes, arrays look like `(a: 1, 2)`.
- **Saves tab.** Download or copy the current game, import a save from a file or pasted text, and manage the saves the game stored in the browser.
- **Pop out** opens the editor in its own tab so it stays open while you play. Use it in Firefox for file imports, since Firefox closes the popup when a file picker opens.
- Games inside a frame (like on itch.io) work too; if a page has more than one game frame, pick it from the menu in the header.

## How it works

The popup runs `src/page-api.js` inside the game page's own JavaScript world with `chrome.scripting.executeScript({ world: "MAIN" })`, only when you open the popup. Nothing runs on pages until then.

- SugarCube exposes `window.SugarCube`. Edits go to `State.variables` and to the current history moment, so a save made right away includes them.
- Harlowe saves are a JSON array of turns whose variable values are Harlowe source strings. The newest turn that sets a variable wins, so edits are written to the newest turn. The live session is `sessionStorage["Saved Session"]`; slots are `localStorage["(Saved Game <IFID>) <slot>"]`.

## Privacy

Twine Manager has no servers and sends nothing over the network. It reads and changes the game page and its browser storage only when you open the popup, and files you export are saved only where you choose.

## Development

```
node test/build-games.mjs        # downloads the story formats and builds two test games in test/www
npx http-server test/www -p 8765 # or any static server
# open http://localhost:8765/harness.html?game=sugarcube.html  (or harlowe.html)
```

The harness shows a game and the popup side by side, with `test/mock.js` standing in for the extension APIs.

To build a zip for the stores: `cd src && zip -r ../dist/twine-manager.zip .`

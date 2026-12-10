// Downloads the SugarCube and Harlowe story formats that ship with Twine and
// builds two small test games in test/www/. Usage: node test/build-games.mjs
import { mkdir, writeFile, readFile, symlink, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const www = join(here, 'www');
const BASE = 'https://raw.githubusercontent.com/klembot/twinejs/develop/public/story-formats';

async function formatSource(name) {
  const js = await (await fetch(`${BASE}/${name}/format.js`)).text();
  // format.js is `window.storyFormat({... "source": "<html>", ...})`. Read the
  // "source" string as JSON instead of running the file.
  const i = js.indexOf('"source":') + '"source":'.length;
  let j = i + 1;
  while (js[j] !== '"' || js[j - 1] === '\\' && js.slice(i, j).match(/\\+$/)[0].length % 2) j++;
  return JSON.parse(js.slice(i, j + 1));
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function story(format, version, ifid, passages) {
  const start = passages.findIndex((p) => p[0] === 'Start') + 1;
  const ps = passages.map(([n, b], i) => `<tw-passagedata pid="${i + 1}" name="${esc(n)}" tags="" position="0,0" size="100,100">${esc(b)}</tw-passagedata>`).join('');
  return `<tw-storydata name="Test Game" startnode="${start}" creator="Twine" creator-version="2.10.0" format="${format}" format-version="${version}" ifid="${ifid}" options="" hidden>${ps}</tw-storydata>`;
}

await mkdir(www, { recursive: true });
const sc = await formatSource('sugarcube-2.37.3');
await writeFile(join(www, 'sugarcube.html'), sc.replaceAll('{{STORY_NAME}}', 'Test Game').replace('{{STORY_DATA}}', story('SugarCube', '2.37.3', 'D674C58C-DEFA-4F70-B7A2-27742230C0FC', [
  ['StoryInit', '<<set $gold to 10>><<set $name to "Ada">><<set $alive to true>><<set $inv to ["sword", "rope"]>><<set $stats to {hp: 5, mp: {cur: 2, max: 3}}>><<set $bag to new Map([["coins", 3]])>><<set $seen to new Set(["intro"])>>'],
  ['Start', '<<set _tmp to 42>>Gold: $gold Name: $name [[Next]]'],
  ['Next', 'Gold now: $gold, hp $stats.hp, name $name'],
])));
const hl = await formatSource('harlowe-3.3.9');
await writeFile(join(www, 'harlowe.html'), hl.replaceAll('{{STORY_NAME}}', 'Test Game').replace('{{STORY_DATA}}', story('Harlowe', '3.3.9', 'A1B2C3D4-0000-4000-8000-123456789ABC', [
  ['Start', '(set: $gold to 10)(set: $name to "Ada")(set: $inv to (a: "sword", "rope"))(set: $alive to true)Gold: $gold [[Next]]'],
  ['Next', '(set: $gold to it + 1)Gold now: $gold Name: $name [[Third]]'],
  ['Third', 'Gold: $gold Name: $name'],
])));

// The harness page loads the popup from /ext/ with a stand-in for the extension APIs.
for (const f of ['harness.html', 'mock.js']) await writeFile(join(www, f), await readFile(join(here, f)));
const popup = await readFile(join(here, '..', 'src', 'popup.html'), 'utf8');
await writeFile(join(www, 'popup-test.html'), popup
  .replace('<link rel="stylesheet" href="popup.css">', '<base href="/ext/"><link rel="stylesheet" href="popup.css">')
  .replace('<script src="page-api.js"></script>', '<script src="/mock.js"></script><script src="page-api.js"></script>'));
await rm(join(www, 'ext'), { force: true, recursive: true });
await symlink(join(here, '..', 'src'), join(www, 'ext'), 'junction');
console.log('Built test/www. Serve it (e.g. `npx http-server test/www -p 8765`) and open http://localhost:8765/harness.html?game=sugarcube.html');

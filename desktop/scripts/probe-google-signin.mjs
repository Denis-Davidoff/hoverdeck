// Manual probe of Google's sign-in check, against live Google (not part of `npm run check`).
// Types an address into accounts.google.com and reports where Google sends the browser:
// `/v3/signin/rejected` is the "browser or app may not be secure" refusal; the next step of the
// flow ("account not found", a password or passkey prompt) means the browser check passed.
// No password is ever typed. The address is invented unless EMAIL is set.
//
//   npm run build && node scripts/probe-google-signin.mjs [label]
import { writeFileSync } from 'node:fs';
import { connect, launch, sleep } from './cdp.mjs';
const variant = process.argv[2] ?? 'shipped';
const email = process.env.EMAIL || `hoverdeck.check.${Date.now().toString(36)}.nobody@gmail.com`;
const app = await launch();
try {
  const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'window'));
  await sleep(800);
  const E = `process.mainModule.require('electron')`;
  await app.mainEval(`${E}.BrowserWindow.getAllWindows()[0].webContents.send('app:command', 'newBrowserTab')`);
  await sleep(1200);
  await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !document.activeElement?.classList.contains('browser-address'); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = 'https://accounts.google.com/signin'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const tab = await connect(await app.waitFor((t) => t.type === 'page' && t.url.includes('accounts.google.com'), 'Google', 30000), { quiet: true });
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) { await sleep(250); ready = await tab.evaluate(`!!document.querySelector('#identifierId')`).catch(() => false); }
  console.log('form ready', ready, await tab.evaluate('navigator.userAgent'));
  await tab.evaluate(`document.querySelector('#identifierId').focus()`);
  await sleep(300);
  await tab.send('Input.insertText', { text: email });
  await sleep(400);
  for (const type of ['keyDown', 'keyUp']) await tab.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
  let text = '';
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    text = await tab.evaluate(`location.href + ' ||| ' + document.body.innerText.slice(0, 400)`).catch(() => text);
    if (/secure|безопас|find your|найти|Couldn.t|Не удалось|captcha|robot|Enter the characters|пароль|password|Добро пожаловать|Welcome/i.test(text.split('|||')[1] ?? '')) break;
  }
  console.log(variant, '=>', text.replace(/\s+/g, ' ').slice(0, 500));
  writeFileSync(`google-signin-${variant}.png`, Buffer.from((await tab.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
} finally { await app.close(); }

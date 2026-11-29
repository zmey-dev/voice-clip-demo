// Runs the whole flow in real Safari (macOS, or iOS Simulator with
// "ios <udid>"), recording the test tone, and saves the merged video and
// screenshots in the output folder.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Builder, By, until } = require('selenium-webdriver');

// A real finger tap in the iOS Simulator through idb, found by the
// element's accessibility label (what VoiceOver reads).
function idbTap(label) {
  const raw = execFileSync('idb', ['ui', 'describe-all', '--json']).toString();
  let items = [];
  try { items = JSON.parse(raw); } catch { items = raw.split(String.fromCharCode(10)).filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)].flat(); } catch { return []; } }); }
  const hit = items.find((e) => (e.AXLabel || '').includes(label));
  if (!hit) throw new Error(`no element labelled "${label}" (saw: ${items.map((e) => e.AXLabel).filter(Boolean).slice(0, 25).join(', ')})`);
  const f = hit.frame;
  const x = Math.round(f.x + f.width / 2), y = Math.round(f.y + f.height / 2);
  execFileSync('idb', ['ui', 'tap', String(x), String(y)]);
  console.log(`  idb tap "${label}" at ${x},${y}`);
}

const [target, outDir, udid] = process.argv.slice(2);
const URL = 'http://localhost:8080/?testtone';
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const caps = { browserName: 'safari' };
  if (target === 'ios') {
    Object.assign(caps, { platformName: 'iOS', 'safari:useSimulator': true });
    if (udid) caps['safari:deviceUDID'] = udid;
  }
  let driver;
  for (let attempt = 1; !driver; attempt++) {
    try {
      driver = await new Builder().withCapabilities(caps).build();
    } catch (e) {
      console.log(`  session attempt ${attempt} failed: ${e.message.split('.')[0]}`);
      if (attempt === 3) throw e;
      await sleep(15000);
    }
  }
  const shot = async (name) => fs.writeFileSync(path.join(outDir, `${target}-${name}.png`), await driver.takeScreenshot(), 'base64');
  const logText = () => driver.executeScript("return document.getElementById('log').textContent");
  // iOS Safari needs a real touch; a WebDriver click is not always taken as one.
  const tap = async (css, expect, label) => {
    const el = await driver.findElement(By.css(css));
    const tries = target === 'ios'
      ? [async () => idbTap(label),
         async () => driver.actions({ async: true }).move({ origin: el }).press().release().perform(),
         async () => el.click(),
         async () => { console.log('  falling back to a script click (no user gesture)'); await driver.executeScript('arguments[0].click()', el); }]
      : [async () => el.click()];
    for (const t of tries) {
      try { await t(); } catch (e) { console.log('  tap error', css, e.name, e.message.slice(0, 600)); continue; }
      if (!expect) return;
      try { await driver.wait(until.elementLocated(By.css(expect)), 8000); return; } catch { console.log('  retrying tap', css, '| log:', (await logText()).split(String.fromCharCode(10)).slice(1).join(' | ')); }
    }
    throw new Error(`tap on ${css} did not lead to ${expect}`);
  };
  try {
    await driver.get(URL);
    console.log('UA', await driver.executeScript('return navigator.userAgent'));
    await sleep(1500);
    await shot('1-pick');
    await tap('.tile:nth-child(2)', '#s-choose.on', 'Character 2');
    await sleep(1000);
    await shot('2-choose');
    await tap('#b-rec', '#s-record.on', 'Record your own voice');
    await tap('#b-start', '#rec-stage.recording', 'Start recording');
    await sleep(3000);
    await shot('3-record');
    console.log('during recording:', (await logText()).replace(/\n/g, ' | '));
    await sleep(3500);
    await tap('#b-stop', '#s-preview.on', 'Stop');
    await driver.wait(until.elementLocated(By.css('#s-preview.on')), 30000);
    await sleep(1500);
    await shot('4-preview');
    console.log('log:', (await logText()).replace(/\n/g, ' | '));
    const b64 = await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      window.__lastResult.arrayBuffer().then((ab) => {
        const buf = new Uint8Array(ab); let s = '';
        for (let i = 0; i < buf.length; i++) s += String.fromCharCode(buf[i]);
        done(btoa(s));
      });`);
    fs.writeFileSync(path.join(outDir, `merged-${target}.mp4`), Buffer.from(b64, 'base64'));
    const play = await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      const v = document.getElementById('v-out');
      v.muted = true; v.currentTime = 0;
      v.play().then(() => setTimeout(() => done({ t: v.currentTime, d: v.duration, w: v.videoWidth, err: v.error && v.error.code }), 1500),
        (e) => done({ err: String(e), d: v.duration, ready: v.readyState }));`);
    console.log('plays in Safari:', JSON.stringify(play));
    await shot('5-playing');
    if (!(play.t > 0.5) || !(play.d > 3)) throw new Error('merged video did not play');
    console.log('RESULT OK', target);
  } catch (e) {
    console.log('RESULT FAIL', target, e.message);
    try { console.log('log:', await logText()); await shot('fail'); } catch {}
    try {
      const v = await driver.executeAsyncScript(`
        const done = arguments[arguments.length - 1];
        if (!window.__lastVoice) return done('');
        window.__lastVoice.arrayBuffer().then((ab) => {
          const buf = new Uint8Array(ab); let s = '';
          for (let i = 0; i < buf.length; i++) s += String.fromCharCode(buf[i]);
          done(btoa(s));
        });`);
      if (v) fs.writeFileSync(path.join(outDir, `voice-${target}.mp4`), Buffer.from(v, 'base64'));
    } catch (e2) { console.log('could not save the voice file', e2.message); }
    process.exitCode = 1;
  } finally {
    await driver.quit();
  }
})();

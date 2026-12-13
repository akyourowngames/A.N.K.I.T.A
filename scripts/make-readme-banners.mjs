import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Builds both README banners from the fresh screenshots. Run from either repo:
//   node scripts/make-readme-banners.mjs [mobile-repo-dir]
const here = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(here, '..');
const mobileRoot = path.resolve(process.argv[2] || path.join(desktopRoot, '..', 'chief-mobile'));
const desktopImages = path.join(desktopRoot, 'docs', 'images');
const mobileImages = path.join(mobileRoot, 'docs', 'images');
const fontDir = name => path.join(mobileRoot, 'node_modules', '@expo-google-fonts', name);

const b64 = file => fs.readFileSync(file).toString('base64');
const font = (name, weight, file) => `@font-face{font-family:'${name}';font-weight:${weight};src:url(data:font/ttf;base64,${b64(file)}) format('truetype')}`;
const image = file => `data:image/png;base64,${b64(file)}`;

const fonts = [
  font('Sora', 600, path.join(fontDir('sora'), '600SemiBold', 'Sora_600SemiBold.ttf')),
  font('Manrope', 400, path.join(fontDir('manrope'), '400Regular', 'Manrope_400Regular.ttf')),
  font('Manrope', 600, path.join(fontDir('manrope'), '600SemiBold', 'Manrope_600SemiBold.ttf')),
].join('\n');

const css = `
  * { box-sizing: border-box; margin: 0; }
  body { width: 1600px; height: 560px; overflow: hidden; font-family: 'Manrope', sans-serif;
    background: radial-gradient(1200px 600px at 78% 20%, #171b21 0%, #0c0e11 60%), #0c0e11; color: #e8ebef; }
  .banner { display: flex; align-items: center; gap: 48px; height: 100%; padding: 0 72px; }
  .copy { width: 520px; flex: none; }
  .eyebrow { font-size: 13px; letter-spacing: 3.5px; color: #c3aee6; font-weight: 600; margin-bottom: 22px; }
  h1 { font-family: 'Sora', sans-serif; font-weight: 600; font-size: 92px; line-height: 1; letter-spacing: -2.5px; color: #f4f6f8; }
  .lead { font-family: 'Sora', sans-serif; font-weight: 600; font-size: 25px; color: #d7dde4; margin-top: 18px; }
  .tagline { font-size: 20px; line-height: 1.55; color: #98a1ac; margin-top: 14px; max-width: 480px; }
  .pills { display: flex; gap: 10px; margin-top: 30px; flex-wrap: wrap; }
  .pill { border: 1px solid #2a3038; background: #14181d; color: #b9c2cc; font-size: 14px; font-weight: 600; padding: 9px 16px; border-radius: 999px; }
  .stage { position: relative; flex: 1; height: 100%; display: flex; align-items: center; justify-content: flex-end; }
  .window { border-radius: 16px; border: 1px solid #262c35; overflow: hidden; box-shadow: 0 34px 90px rgba(0, 0, 0, .6); }
  .window img { display: block; width: 100%; }
  .phone { position: absolute; border-radius: 26px; border: 3px solid #1e242c; overflow: hidden; box-shadow: 0 30px 70px rgba(0, 0, 0, .65); background: #0e1013; }
  .phone img { display: block; width: 100%; }
`;

fs.copyFileSync(path.join(mobileImages, 'mobile-home.png'), path.join(desktopImages, 'phone-home.png'));
fs.copyFileSync(path.join(mobileImages, 'mobile-chat.png'), path.join(desktopImages, 'phone-chat.png'));
fs.copyFileSync(path.join(mobileImages, 'mobile-reasons.png'), path.join(desktopImages, 'phone-reasons.png'));

const desktopBanner = `<!doctype html><style>${fonts}${css}
  .stage { justify-content: flex-start; }
  .window { width: 738px; transform: rotate(-1.2deg); }
  .phone { right: 0; bottom: 26px; width: 172px; transform: rotate(-4deg); }
</style>
<div class="banner">
  <div class="copy">
    <div class="eyebrow">DESKTOP COMPANION &middot; WINDOWS 10/11</div>
    <h1>Ankita</h1>
    <div class="lead">Your desk, calmer.</div>
    <p class="tagline">A local-first AI companion that does the work — and rings your phone with the reason when something needs you.</p>
    <div class="pills"><span class="pill">Live calls</span><span class="pill">Reason cards</span><span class="pill">Projects</span><span class="pill">Local-first</span><span class="pill">MIT</span></div>
  </div>
  <div class="stage">
    <div class="window"><img src="${image(path.join(desktopImages, 'desktop-chat.png'))}"></div>
    <div class="phone"><img src="${image(path.join(desktopImages, 'phone-reasons.png'))}"></div>
  </div>
</div>`;

const mobileBanner = `<!doctype html><style>${fonts}${css}
  .phones { display: flex; align-items: center; gap: 26px; padding-right: 8px; }
  .phones .phone { position: static; transform: none; }
  .phones .one { width: 186px; transform: rotate(-2.5deg) translateY(10px); }
  .phones .two { width: 200px; }
  .phones .three { width: 186px; transform: rotate(2.5deg) translateY(10px); }
</style>
<div class="banner">
  <div class="copy">
    <div class="eyebrow">ANDROID &middot; EXPO + REACT NATIVE</div>
    <h1>Ankita</h1>
    <div class="lead">In your pocket.</div>
    <p class="tagline">Calls with reason cards, live laptop video and a calm workspace — over a pinned link to your computer.</p>
    <div class="pills"><span class="pill">Android 7+</span><span class="pill">Live video</span><span class="pill">Reason cards</span><span class="pill">Pinned TLS</span></div>
  </div>
  <div class="stage"><div class="phones">
    <div class="phone one"><img src="${image(path.join(mobileImages, 'mobile-home.png'))}"></div>
    <div class="phone two"><img src="${image(path.join(mobileImages, 'mobile-chat.png'))}"></div>
    <div class="phone three"><img src="${image(path.join(mobileImages, 'mobile-reasons.png'))}"></div>
  </div></div>
</div>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 560 }, deviceScaleFactor: 1.5 });
await page.setContent(desktopBanner, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(desktopImages, 'banner-desktop.jpg'), type: 'jpeg', quality: 90 });
console.log('BANNER', path.join(desktopImages, 'banner-desktop.jpg'));
await page.setContent(mobileBanner, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(mobileImages, 'banner-mobile.jpg'), type: 'jpeg', quality: 90 });
console.log('BANNER', path.join(mobileImages, 'banner-mobile.jpg'));
await browser.close();

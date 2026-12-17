/**
 * Render the accuracy set to whiteboard PNGs, the same size and colours the app's
 * whiteboard exports (722x420 CSS px at 2x, white background, its four pens).
 *
 *   node scripts/accuracy/render.mjs            # all 240
 *   node scripts/accuracy/render.mjs p01-full   # one, for eyeballing
 *
 * Handwriting is imitated with the handwriting-style fonts macOS ships, drawn a
 * glyph at a time with per-item seeded jitter in size, angle, baseline and
 * spacing, so no two items look alike and re-rendering is deterministic. It is
 * still neater than a ten-year-old with a trackpad; see dataset.mjs on what that
 * does and does not let these results claim.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { items } from "./dataset.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, "images");
fs.mkdirSync(outDir, { recursive: true });

const only = process.argv[2];
const list = items().filter((i) => !only || i.id === only);

const FONTS = ["Chalkboard SE", "Bradley Hand", "Marker Felt", "Noteworthy", "Comic Sans MS"];
const PENS = ["#1d2321", "#1d2321", "#1d2321", "#1d4ed8", "#1f7a4d", "#b45309"];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 722, height: 420 }, deviceScaleFactor: 2 });
await page.setContent(`<html><body style="margin:0"><canvas id="c" width="1444" height="840" style="width:722px;height:420px"></canvas>
<script>
// mulberry32: small, seedable, good enough for jitter.
function rng(seed){return function(){seed|=0;seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
function hash(s){let h=2166136261;for(const ch of s){h^=ch.charCodeAt(0);h=Math.imul(h,16777619)}return h>>>0}
window.draw = async function(item, FONTS, PENS){
  const r = rng(hash(item.id));
  const pick = (a) => a[Math.floor(r()*a.length)];
  const c = document.getElementById('c'), ctx = c.getContext('2d');
  ctx.setTransform(2,0,0,2,0,0);
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0,0,722,420);
  const font = item.messy ? pick(['Bradley Hand','Chalkduster','Noteworthy']) : pick(FONTS);
  const pen = pick(PENS);
  const size = item.messy ? 30 + r()*8 : 32 + r()*10;
  const jit = item.messy ? 2.0 : 1;            // jitter multiplier
  await document.fonts.load('40px "'+font+'"');
  let y = 60 + r()*30;
  const x0 = 30 + r()*60;
  const lineGap = size * (1.45 + r()*0.35);
  const lines = item.lines;
  for (let li = 0; li < lines.length; li++) {
    const ln = typeof lines[li] === 'string' ? { text: lines[li] } : lines[li];
    let x = x0 + (r()-0.5) * 24 * jit;
    const drift = (r()-0.5) * 0.04 * jit;        // the line slopes a little
    const start = x;
    for (const ch of ln.text) {
      const s = size * (1 + (r()-0.5) * 0.12 * jit);
      ctx.font = s + 'px "' + font + '"';
      ctx.fillStyle = pen;
      ctx.save();
      ctx.translate(x, y + (x - start) * drift + (r()-0.5) * 4 * jit);
      ctx.rotate((r()-0.5) * 0.12 * jit);
      ctx.fillText(ch, 0, 0);
      ctx.restore();
      x += ctx.measureText(ch).width * (0.98 + (r()-0.3) * 0.12 * jit);
    }
    ctx.strokeStyle = pen; ctx.lineCap = 'round';
    if (ln.strike) {
      // A child's scribble-through: two wobbly passes.
      for (let k = 0; k < 2; k++) {
        ctx.lineWidth = 3.5; ctx.beginPath();
        const yy = y - size*0.3 + k*7;
        ctx.moveTo(start - 6, yy + (r()-0.5)*6);
        for (let xx = start; xx <= x + 6; xx += 30) ctx.lineTo(xx, yy + (r()-0.5)*8 + (xx-start)*drift);
        ctx.stroke();
      }
    }
    // Final line sometimes underlined, as children often do.
    if (li === lines.length - 1 && lines.length > 1 && r() < 0.4) {
      ctx.lineWidth = 3; ctx.beginPath();
      ctx.moveTo(start - 4, y + 10); ctx.lineTo(x + 4, y + 10 + (r()-0.5)*6); ctx.stroke();
    }
    y += lineGap;
  }
  return c.toDataURL('image/png');
}
</script></body></html>`);

for (const item of list) {
  const url = await page.evaluate(([it, F, P]) => window.draw(it, F, P), [item, FONTS, PENS]);
  fs.writeFileSync(path.join(outDir, `${item.id}.png`), Buffer.from(url.split(",")[1], "base64"));
}
await browser.close();
console.log(`rendered ${list.length} image(s) to ${path.relative(process.cwd(), outDir)}`);

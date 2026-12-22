/**
 * The desktop menu, carried into the headset.
 *
 * The menu pages are DOM and a headset cannot show DOM, and Chrome will not rasterize DOM into a canvas either: a
 * foreignObject taints the canvas and neither getImageData nor WebGPU will touch a tainted canvas (a bare foreignObject
 * is enough — it is a security rule, not something that can be inlined away). So the picture is drawn instead. Every
 * element of the open page is replayed onto a 2D canvas: its computed colour, its computed font, the box the browser
 * has laid it out in, and any inline svg — the yellow road sign of the cursor, the arrow of a key cap — is replayed as
 * the very paths it is, in the game's own Trollvei letters. The canvas stays clean, so the pixels reach the GPU and
 * src/app/xr.ts hangs the texture before the eyes while a page is open. A few frames late, and the engraved flourishes
 * simplified, but the same list, the same cursor, the same hints, and it follows the cursor as it moves.
 */
import type { Gpu } from '../core/gpu';

const DARK = '#0b0e0d';                                              // --dark of the interface: the panel is this dark, the menu stands on it

export class MenuPanel {
  readonly canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D | null = null;
  private texture: GPUTexture | null = null; private view: GPUTextureView | null = null; private w = 0; private h = 0;
  private busy = false; private painted = false;

  constructor(private gpu: Gpu) { this.ctx = this.canvas.getContext('2d'); }

  /** The picture of the menu, or null until the first rasterization has arrived. */
  get picture(): GPUTextureView | null { return this.painted ? this.view : null; }

  /** One rasterization; while one runs this does nothing, so a slow raster never piles up. */
  async rasterize() {
    if (this.busy || !this.ctx) return; this.busy = true;
    try {
      // the letters must be there before the canvas is asked for them; they are, once the menu has been seen on the desk
      try { await Promise.all([document.fonts.load('500 32px Trollvei'), document.fonts.load('700 32px Trollvei')]); } catch { /* the fallbacks will do */ }
      this.paint();
    } catch (e) { console.warn('menu panel:', String(e)); } finally { this.busy = false; }
  }

  private paint() {
    const ctx = this.ctx; if (!ctx) return;
    const pages = document.querySelectorAll<HTMLElement>('.ui > .page');
    const page = pages[pages.length - 1];
    if (!page) return;   // no open page: keep the last good picture, never present a bare dark canvas
    const iw = Math.max(1, window.innerWidth), ih = Math.max(1, window.innerHeight);
    const W = 1600, k = W / iw, H = Math.max(1, Math.round(ih * k));
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = DARK; ctx.fillRect(0, 0, W, H);
    replay(ctx, page, k);
    this.upload(W, H);
  }

  private upload(w: number, h: number) {
    const d = this.gpu.device;
    if (!this.texture || this.w !== w || this.h !== h) {
      this.texture?.destroy();
      this.texture = d.createTexture({ size: [w, h], format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING, label: 'menu panel' });
      this.view = this.texture.createView(); this.w = w; this.h = h;
    }
    this.gpu.queue.copyExternalImageToTexture({ source: this.canvas }, { texture: this.texture }, [w, h]);
    this.painted = true;
  }
}

// ------------------------------------------------------------------ the replay of one element and its children

function replay(ctx: CanvasRenderingContext2D, el: HTMLElement, k: number) {
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
  const r = el.getBoundingClientRect();
  if (r.width < .5 || r.height < .5) return;
  const x = r.left * k, y = r.top * k, w = r.width * k, h = r.height * k;
  const rad = Math.min((parseFloat(cs.borderTopLeftRadius) || 0) * k, w / 2, h / 2);
  const bg = cs.backgroundColor;
  if (bg && bg !== 'transparent') { ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(x, y, w, h, rad); ctx.fill(); }
  const bw = (parseFloat(cs.borderTopWidth) || 0) * k;
  if (bw > 0 && cs.borderTopStyle !== 'none') { ctx.strokeStyle = cs.borderTopColor; ctx.lineWidth = bw; ctx.beginPath(); ctx.roundRect(x, y, w, h, rad); ctx.stroke(); }
  const text = ownText(el);
  if (text) drawText(ctx, text, cs, x, y, w, h, k);
  for (const child of Array.from(el.children)) {
    if (child instanceof HTMLElement) replay(ctx, child, k);
    else if (typeof SVGElement !== 'undefined' && child instanceof SVGElement) drawSvg(ctx, child, k);
  }
}

/** The element's own words: its direct text nodes, nothing belonging to a child element. */
function ownText(el: Element): string {
  let t = '';
  for (const n of Array.from(el.childNodes)) if (n.nodeType === 3) t += n.nodeValue ?? '';
  return t.trim();
}

function drawText(ctx: CanvasRenderingContext2D, text: string, cs: CSSStyleDeclaration, x: number, y: number, w: number, h: number, k: number) {
  const size = (parseFloat(cs.fontSize) || 16) * k;
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${size}px ${cs.fontFamily}`;
  ctx.fillStyle = cs.color;
  ctx.textBaseline = 'middle';
  const pad = (parseFloat(cs.paddingLeft) || 0) * k;
  if (cs.textAlign === 'center') { ctx.textAlign = 'center'; ctx.fillText(text, x + w / 2, y + h / 2); }
  else if (cs.textAlign === 'right' || cs.textAlign === 'end') { ctx.textAlign = 'right'; ctx.fillText(text, x + w - pad, y + h / 2); }
  else { ctx.textAlign = 'left'; ctx.fillText(text, x + pad, y + h / 2); }
}

// ------------------------------------------------------------------ the replay of an inline svg: the road sign, the arrows of a key cap

function drawSvg(ctx: CanvasRenderingContext2D, svg: SVGElement, k: number) {
  const cs = getComputedStyle(svg);
  if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
  const r = svg.getBoundingClientRect();
  if (r.width < .5 || r.height < .5) return;
  let vx = 0, vy = 0, vw = r.width, vh = r.height;
  const box = svg.getAttribute('viewBox');
  if (box) { const p = box.split(/[\s,]+/).map(Number); if (p.length === 4 && p[2] > 0 && p[3] > 0) { vx = p[0]; vy = p[1]; vw = p[2]; vh = p[3]; } }
  ctx.save();
  ctx.translate(r.left * k - vx * (r.width * k / vw), r.top * k - vy * (r.height * k / vh));
  ctx.scale(r.width * k / vw, r.height * k / vh);
  svgNode(ctx, svg);
  ctx.restore();
}

function svgNode(ctx: CanvasRenderingContext2D, el: Element) {
  for (const c of Array.from(el.children)) {
    const cs = getComputedStyle(c);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
    const tag = c.tagName.toLowerCase();
    if (tag === 'path') {
      const d = c.getAttribute('d'); if (!d) continue;
      const p = new Path2D(d);
      const f = paint(cs.fill, c); if (f) { ctx.fillStyle = f; ctx.fill(p); }
      const s = paint(cs.stroke, c); if (s) { ctx.strokeStyle = s; ctx.lineWidth = parseFloat(cs.strokeWidth) || 1; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke(p); }
    } else if (tag === 'circle') {
      ctx.beginPath(); ctx.arc(+(c.getAttribute('cx') || 0), +(c.getAttribute('cy') || 0), +(c.getAttribute('r') || 0), 0, Math.PI * 2);
      const f = paint(cs.fill, c); if (f) { ctx.fillStyle = f; ctx.fill(); }
      const s = paint(cs.stroke, c); if (s) { ctx.strokeStyle = s; ctx.lineWidth = parseFloat(cs.strokeWidth) || 1; ctx.stroke(); }
    } else if (tag === 'g' || tag === 'svg') svgNode(ctx, c);
  }
}

/** A fill or a stroke of an svg: nothing, or a colour (currentColor resolved against the element). */
function paint(v: string, el: Element): string | null {
  if (!v || v === 'none') return null;
  return v === 'currentColor' ? getComputedStyle(el).color : v;
}
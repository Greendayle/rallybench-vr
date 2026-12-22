/**
 * WebXR: the stage in a headset. You sit in the driver's seat, eyes level with the horizon, the driver's helmet sunk
 * into its neck so the road is clear — and your head carries the seat a little (±15 cm per axis), so you can look
 * around the cabin while the car throws you about; squeeze a grip to sit straight again. The whole frame graph runs once per eye into the eye of a
 * projection layer: no film, no history, no motion blur. The keyboard and the gamepad drive as they do on the desk;
 * the trigger of a controller begins the stage or lifts the pause, a squeeze sits you straight again. Nothing is
 * started for you when the headset goes on — the stage waits where it was.
 *
 *   The device has to come from an adapter asked for with xrCompatible (src/core/gpu.ts does that), and the session has
 *   to carry the webgpu feature. Chrome on a desk needs the #webxr-webgpu-binding flag and a headset it knows; a Quest
 *   browser needs no flag, but there the page asks for ?pc=1 and the drive itself still wants a keyboard or a gamepad.
 */
import { mat4, type Mat4 } from '../core/math';
import type { Phase } from '../types';
import type { Game } from '../game/game';
import type { EyeInput } from '../render/renderer';
import type { App } from './app';
import { MenuPanel } from './panel';

/** How far the head may carry the seat, m per axis. */
const MOVE = .15;
/** Where the seat sits in the frame of the camera (x right, y up, z behind, m): the driver's eyes. */
const SEAT: [number, number, number] = [-.615, .06, -.70];
  /** The hero camera looks 8.8° down; pitch the seat up by this much so the horizon is level. */
  const LEVEL = .153;
  /** The hero camera also looks 14° left of the car's nose; yaw the seat right by this much to face forward. */
  const YAW = .244;
/** The eyes relative to the native displays: 1 = every pixel of them, .75 = a softer, faster picture. */
const RESOLUTION = 1;

export class VR {
  active = false;
  private session: XRSession | null = null; private binding: XRGPUBinding | null = null; private layer: XRProjectionLayer | null = null; private space: XRReferenceSpace | null = null;
  private button: HTMLButtonElement | null = null; private label = 'Enter VR'; private told = 0;
  /** the head when the session began (or at the last squeeze) and each eye beside it, so the seat does not jitter with tracking */
  private invV0 = mat4.create(); private eyes = new Map<number, Mat4>(); private seated = false; private pose: XRViewerPose | null = null;
  /** the phase of the last picture, so a new run can wipe the glass like on the desk */
  private seen: Phase | '' = '';
  /** the trigger of the last picture, so a press is a press and not a hold */
  private trig = false;
  // scratch: nothing is made while driving
  private head = mat4.create(); private k = mat4.create(); private g = mat4.create(); private t1 = mat4.create(); private t2 = mat4.create(); private inv = mat4.create(); private q = mat4.create(); private rot = mat4.create();
  private eye: EyeInput = { camera: mat4.create(), vp: mat4.create(), tanX: 1, tanY: 1, near: .08, ox: 0, oy: 0 };
  private time = 0; private last = 0;
  /** the desktop menu, rasterized while a page of it is open */
  readonly panel: MenuPanel; private panelPage = ''; private panelAt = 0;

  constructor(private app: App) { this.panel = new MenuPanel(app.gpu); }

  /** The button, when the browser has a headset for immersive-vr. */
  async init() {
    const xr = navigator.xr; if (!xr) return;
    let ok = false; try { ok = await xr.isSessionSupported('immersive-vr'); } catch { return; }
    if (!ok) return;
    const b = this.button = document.createElement('button'); b.type = 'button'; b.textContent = this.label;
    // above the interface (its root is z-index 10 and its pages catch clicks) and in the one corner the drive leaves empty
    b.style.cssText = 'position:fixed;left:18px;bottom:18px;z-index:999;padding:11px 18px;font:600 14px/1 system-ui,sans-serif;color:#e9e4d8;background:#161d1a;border:1px solid #4a564e;border-radius:9px;cursor:pointer';
    b.onclick = () => { const s = this.session; if (s) s.end().catch(() => {}); else void this.enter(); };
    document.body.append(b);
  }

  private say(t: string, ms = 6000) {
    const b = this.button; if (!b) return; clearTimeout(this.told); b.textContent = t;
    this.told = window.setTimeout(() => { b.textContent = this.label; }, ms);
  }

  private async enter() {
    const xr = navigator.xr, app = this.app; if (!xr) return;
    if (this.button) this.button.textContent = 'Starting…';   // the headset may take a moment before it answers
    let session: XRSession;
    try { session = await xr.requestSession('immersive-vr', { optionalFeatures: ['webgpu', 'layers'] }); }
    catch (e) { this.say('The headset said no: ' + (e instanceof Error ? e.message : String(e))); return; }
    try {
      if (!session.enabledFeatures.includes('webgpu')) throw new Error('this browser has WebXR but no WebGPU binding for it — Chrome wants the #webxr-webgpu-binding flag, a Quest browser needs none');
      const binding = this.binding = new XRGPUBinding(session, app.gpu.device);
      const format = binding.getPreferredColorFormat();
      const layer = this.layer = binding.createProjectionLayer({ colorFormat: format, scaleFactor: RESOLUTION });
      app.scene.R.showPipe(format);                       // the pipeline for the eyes is ready before the first frame
      this.space = await session.requestReferenceSpace('local');
      session.updateRenderState({ layers: [layer] });
      session.addEventListener('squeezestart', () => this.reseat());
      session.addEventListener('end', () => this.quit());
      this.session = session; this.active = true; this.time = 0; this.last = 0; this.pose = null; this.seated = false; this.eyes.clear();
      this.label = 'Exit VR'; if (this.button) this.button.textContent = this.label;
      // nothing is started for you: the stage waits where it was, the trigger begins it
      const G = app.game;
      if (G) this.seen = G.hud.phase;
      app.canvas.focus?.();
      session.requestAnimationFrame(this.frame);
    } catch (e) { this.say(e instanceof Error ? e.message : String(e), 9000); void session.end().catch(() => {}); }
  }

  private frame = (now: number, frame: XRFrame) => {
    const s = this.session; if (!s) return;
    s.requestAnimationFrame(this.frame);
    const app = this.app, G = app.game, S = app.scene; if (!G || !S || !this.binding || !this.layer || !this.space) return;
    const dt = this.last ? Math.min(Math.max((now - this.last) / 1000, 0), .1) : 1 / 90; this.last = now;
    // the game runs as on the desk, only the cockpit camera is kept; the pages are updated too, so a menu opened in the headset has something to hang (and the keys are gated while one is open, as on the desk)
    G.input.enabled = !app.ui?.modal; G.update(dt);
    if (G.camera !== 'cockpit') G.camera = 'cockpit';
    const h = G.hud; app.ui?.update(h, G.playRate);
    // a new run begins: the glass is wiped and the air behind the car is clear, as on the desk
    if (h.phase !== this.seen) { this.seen = h.phase; if (h.phase === 'countdown' || h.phase === 'replay' || h.phase === 'menu') S.restart(G); }
    // the trigger of a controller confirms what the menu would have you press: start, resume, once more
    let trig = false; const srcs = s.inputSources;
    for (let k = 0; k < srcs.length; k++) { const gp = srcs[k].gamepad; if (gp?.buttons?.[0]?.pressed) trig = true; }
    if (trig && !this.trig) { const ph = h.phase; if (ph === 'menu') G.start(); else if (ph === 'pause') G.resume(); else if (ph === 'finish') G.restart(); }
    this.trig = trig;
    // the menu pages are DOM: while one is open its picture is rasterized a few times a second and hangs before the eyes
    const open = !!app.ui?.modal, tNow = performance.now();
    if (open) { if (this.panelPage === '' || tNow - this.panelAt > 220) { this.panelPage = document.querySelector('.ui')?.getAttribute('data-page') ?? '?'; this.panelAt = tNow; void this.panel.rasterize(); } } else this.panelPage = '';
    const picture = open ? this.panel.picture : null, pan = window.innerWidth / Math.max(1, window.innerHeight);
    if (app.p.audio) app.sound.update(G, h, dt, G.flow === 0, S.wiperPhase);
    const paused = h.phase === 'pause', step = paused ? 0 : dt * G.flow;
    this.time += step; S.frame.flow = G.flow;
    const pose = frame.getViewerPose(this.space); this.pose = pose;
    if (!pose || !pose.views.length) return;
    if (!this.seated) { mat4.invert(this.invV0, pose.transform.matrix); this.seated = true; this.eyes.clear(); }
    // the layer decides the size of the pictures; the renderer follows once
    const first = this.binding.getViewSubImage(this.layer, pose.views[0]);
    const w = Math.max(16, first.viewport.width | 0), hh = Math.max(16, first.viewport.height | 0);
    if (S.R.opt.width !== w || S.R.opt.height !== hh || S.R.opt.scale !== 1) S.R.resize({ width: w, height: hh, scale: 1 });
    const i = S.vrInput(G, h, app.settings, this.time, step, w / hh);
    G.open = i.tanY;
    const near = i.near ?? .08;
    for (const view of pose.views) {
      const sub = this.binding.getViewSubImage(this.layer, view);
      const e = this.eyeOf(G, view, near);
      // the textures of a sub-image die after this callback: the view is made here and used at once
      S.R.renderEye(i, e, sub.colorTexture.createView(sub.getViewDescriptor()), sub.colorTexture.format, sub.viewport, picture, pan);
    }
  };

  /** The camera of one eye: the camera of the film, your head moved it a little, each eye beside the other. The projection is the one of the eye with the reversed depth of the game: near = 1, far = 0, the off-centre frustum kept. */
  private eyeOf(G: Game, view: XRView, near: number): EyeInput {
    const e = this.eye, pose = this.pose!;
    // the head since the seat was taken, in the frame of the head then; the translation is clamped, the turn is free
    mat4.mul(this.head, this.invV0, pose.transform.matrix);
    for (let j = 12; j < 15; j++) this.head[j] = Math.max(-MOVE, Math.min(MOVE, this.head[j]));
    // the eye beside the head, as it was when the seat was taken
    let off = this.eyes.get(view.index);
    if (!off) { off = mat4.create(); this.eyes.set(view.index, off); mat4.mul(off, this.invV0, view.transform.matrix); }
    // K · seat · head · eye
    mat4.copy(this.k, G.view.matrix);
    // seat at the driver's eyes, pitched up to the horizon and turned to face forward
    mat4.axisAngle(this.rot, 1, 0, 0, LEVEL); mat4.axisAngle(this.inv, 0, 1, 0, -YAW); mat4.mul(this.t1, this.inv, this.rot); mat4.mul(this.g, mat4.translation(this.t2, SEAT[0], SEAT[1], SEAT[2]), this.t1);
    mat4.mul(this.t1, this.k, this.g); mat4.mul(this.t2, this.t1, this.head); mat4.mul(e.camera, this.t2, off);
    // rotation only: the shaders already take `world − cam`, so the view must not carry the camera's place again (with it, close geometry shifts by the camera's own position)
    mat4.copy(this.rot, e.camera); this.rot[12] = this.rot[13] = this.rot[14] = 0; mat4.invert(this.inv, this.rot);
    // the projection of the eye, depth reversed like mat4.perspective: z = near / distance; x and y keep the frustum of the eye as it is (q[8], q[9] are its shift off the axis)
    const p = view.projectionMatrix, q = this.q; q.fill(0);
    const sx = Math.abs(p[0]) < 1e-6 ? 1e-6 : p[0], sy = Math.abs(p[5]) < 1e-6 ? 1e-6 : p[5];
    q[0] = sx; q[5] = sy; q[8] = p[8]; q[9] = p[9]; q[11] = -1; q[14] = near;
    mat4.mul(e.vp, q, this.inv);
    e.tanX = 1 / Math.abs(sx); e.tanY = 1 / Math.abs(sy); e.near = near; e.ox = p[8]; e.oy = p[9];   // the shift off the axis, for the layers that rebuild their lens from tanX/tanY
    return e;
  }

  /** Squeeze a grip: sit straight again — where the head is now becomes the seat. */
  private reseat() { const p = this.pose; if (!p) return; mat4.invert(this.invV0, p.transform.matrix); this.eyes.clear(); }

  private quit() {
    this.active = false; this.session = null; this.binding = null; this.layer = null; this.space = null; this.pose = null; this.seated = false; this.eyes.clear();
    this.label = 'Enter VR'; if (this.button) this.button.textContent = this.label;
    this.app.afterVR();
  }
}
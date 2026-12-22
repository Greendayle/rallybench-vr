/** Rain on the windscreen and the wiper in the picture: connects the simulation in src/rain with the layer of the car (cabin.ts). */
import { shader } from '../core/gpu';
import type { Loader } from '../core/loader';
import type { Vec3 } from '../core/math';
import { GLASS_WGSL } from '../rain/glass';
import { Rain, type GlassView, type RainInput } from '../rain/rain';
import { WiperView } from '../rain/wiper_view';
import { HDR, MOVE, depthState } from './layouts';
import type { FrameInput } from './parts';
import type { Renderer } from './renderer';
import { SHARED } from './shared';
import common from './wgsl/car_common.wgsl?raw';
import code from './wgsl/windscreen.wgsl?raw';

const list = (v: number[]) => v.map(x => x.toFixed(7)).join(', ');

export class Windscreen {
  rain!: Rain; wiper!: WiperView; private pipe!: GPURenderPipeline; private shellPipe!: GPURenderPipeline; private view: GlassView & { sunColor: Vec3 } = { pos: [0, 0, 0], right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0], tanX: 1, tanY: 1, width: 1, height: 1, envX: [1, 0, 0], envY: [0, 1, 0], envZ: [0, 0, 1], sunDir: [0, 1, 0], sunColor: [0, 0, 0] };
  private step: RainInput = { dt: 0, rain: 0, speed: 0, ax: 0, ay: 0, az: 0, splash: 0, splashSide: 0 };
  constructor(private R: Renderer) {}

  async load(loader: Loader) {
    const R = this.R, d = R.gpu.device; [this.rain, this.wiper] = await Promise.all([Rain.create(d, loader.base), WiperView.create(d, loader.base)]); const pane = this.wiper.pane;
    const m = shader(d, `${SHARED}\n${common}\nconst PANE_LO = vec3f(${list(pane.lo)}); const PANE_SIZE = vec3f(${list(pane.size)});\n${GLASS_WGSL}\n${code}`, 'windscreen');
    const layout = d.createPipelineLayout({ bindGroupLayouts: [R.frameLayout, R.car.car.layout, this.rain.layout] }), blend: GPUBlendState = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } };
    const pipe = (entry: 'pane' | 'shell') => d.createRenderPipelineAsync({ label: `windscreen ${entry}`, layout, vertex: { module: m, entryPoint: `${entry}_vertex`, buffers: [{ arrayStride: 20, attributes: [{ shaderLocation: 0, offset: 0, format: 'unorm16x4' }, { shaderLocation: 3, offset: 16, format: 'unorm16x2' }] }] }, fragment: { module: m, entryPoint: `${entry}_fragment`, targets: entry === 'shell' ? [{ format: HDR, blend }] : [{ format: HDR }, { format: MOVE, writeMask: 0 }] }, primitive: { cullMode: 'none' }, depthStencil: depthState(false) });
    [this.pipe, this.shellPipe] = await Promise.all([pipe('pane'), pipe('shell')]);
    R.before.push((enc, i) => this.update(enc, i)); R.car.wet = this;
  }

  /** New run: the glass is wet as if the car had stood or driven in this rain for a while. */
  restart(rain: number, speed = 0) { this.rain.reset(); if (rain > .01) this.rain.warm(7, { rain, speed, ax: 0, ay: 0, az: 0 }); }
  /** 0 … 1, see src/rain/wiper.ts: for the sound */
  get wiperPhase() { return this.rain.wiper.phase; }

  /** Once per picture, before anything is drawn. Seen from outside the glass is not visible, so its water rests. */
  private update(enc: GPUCommandEncoder, i: FrameInput) {
    if (!i.cockpit) return; const s = i.state, q = this.step; q.dt = i.dt; q.rain = i.rain; q.speed = i.speed; q.ax = s?.ax ?? 0; q.ay = s?.ay ?? 0; q.az = s?.az ?? 0; q.splash = q.splashSide = 0;
    for (const e of i.events ?? []) if (e.type === 'splash' && e.strength > q.splash!) { q.splash = e.strength; q.splashSide = e.side; }
    const t = this.R.timer; this.rain.update(enc, q, 0, { sim: t.pass('rain sim') as GPUComputePassTimestampWrites | undefined, splat: t.pass('rain drops'), mips: t.pass('rain levels') as GPUComputePassTimestampWrites | undefined });
  }
  /** Camera and light in car space; the wiper into its small layer. Outside of passes. */
  prepare(enc: GPUCommandEncoder, i: FrameInput, width: number, height: number, cube: GPUTextureView) {
    const m = i.car, c = i.camera, v = this.view, turn = (x: number, y: number, z: number): Vec3 => [x * m[0] + y * m[1] + z * m[2], x * m[4] + y * m[5] + z * m[6], x * m[8] + y * m[9] + z * m[10]];
    v.pos = this.R.car.eye; v.right = turn(c[0], c[1], c[2]); v.up = turn(c[4], c[5], c[6]); v.forward = turn(-c[8], -c[9], -c[10]); v.tanX = i.tanX; v.tanY = i.tanY; v.ox = i.ox; v.oy = i.oy; v.width = width; v.height = height; v.envX = [m[0], m[1], m[2]]; v.envY = [m[4], m[5], m[6]]; v.envZ = [m[8], m[9], m[10]];
    v.sunDir = turn(i.sunDir[0], i.sunDir[1], i.sunDir[2]); for (let k = 0; k < 3; k++) v.sunColor[k] = i.sunColor[k] * i.sun; this.rain.view(v); this.wiper.prepare(enc, this.rain.wiper, v, cube, i.shutter, true, this.R.timer.pass('wiper'));
  }
  /** Into the picture behind the glass. */
  outside(p: GPURenderPassEncoder) { this.wiper.draw(p); }
  /** Blurred levels of what lies behind the glass, for the light in the drops. */
  behind(enc: GPUCommandEncoder, picture: GPUTextureView, world: GPUTextureView, width: number, height: number) { this.rain.prepare(enc, picture, width, height, world, this.R.timer.pass('behind') as GPUComputePassTimestampWrites | undefined); }
  /** From outside: what the glass mirrors, over the cabin behind it. */
  shell(p: GPURenderPassEncoder | GPURenderBundleEncoder, offsets: number[], car: GPUBindGroup, picture: GPUTextureView, cube: GPUTextureView) { this.pane(p, this.shellPipe, offsets, car, picture, cube); }
  /** From inside: over the picture, before the cabin panes. */
  glass(p: GPURenderPassEncoder, offsets: number[], car: GPUBindGroup, picture: GPUTextureView, cube: GPUTextureView) {
    this.pane(p, this.pipe, offsets, car, picture, cube);
  }
  private pane(p: GPURenderPassEncoder | GPURenderBundleEncoder, pipe: GPURenderPipeline, offsets: number[], car: GPUBindGroup, picture: GPUTextureView, cube: GPUTextureView) {
    p.setPipeline(pipe); p.setBindGroup(0, this.R.group, offsets); p.setBindGroup(1, car); p.setBindGroup(2, this.rain.bind(picture, cube)); p.setVertexBuffer(0, this.wiper.vb); p.setIndexBuffer(this.wiper.ib, 'uint32'); p.drawIndexed(this.wiper.pane.count, 1, this.wiper.pane.first);
  }
}

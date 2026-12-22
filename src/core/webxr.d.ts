/**
 * The little part of WebXR and of the WebXR/WebGPU binding that src/app/xr.ts touches, typed just enough to be honest.
 * The browser knows more than this file says; nothing here may contradict it. The repo has no @types/webxr, and the
 * binding is still a proposal, so these are ours.
 */

/** Position and orientation of something in a reference space: a 4 × 4 column-major camera-to-world matrix. */
interface XRRigidTransform {
  readonly matrix: Float32Array;
  readonly inverse: XRRigidTransform;
  readonly position: DOMPointReadOnly;
  readonly orientation: DOMPointReadOnly;
}

type XREye = 'none' | 'left' | 'right';

/** One eye: where the eye is and how it sees. `transform` and `projectionMatrix` come from the XRViewGeometry mixin. */
interface XRView {
  readonly eye: XREye;
  readonly index: number;
  readonly transform: XRRigidTransform;
  /** the projection of the eye, as the device gives it; use it, the spec strongly recommends it */
  readonly projectionMatrix: Float32Array;
}

interface XRPose { readonly transform: XRRigidTransform }

interface XRViewerPose extends XRPose { readonly views: XRView[] }

interface XRReferenceSpace {}
interface XRSpace {}

interface XRFrame {
  readonly session: XRSession;
  readonly predictedDisplayTime: number;
  getViewerPose(referenceSpace: XRReferenceSpace): XRViewerPose | null;
  getPose(space: XRSpace, baseSpace: XRSpace): XRPose | null;
}

interface XRInputSourceGamepadButton { readonly pressed: boolean; readonly value: number; readonly touched: boolean }
interface XRInputSourceGamepad { readonly buttons: XRInputSourceGamepadButton[] }
interface XRInputSource { readonly handedness: string; readonly targetRayMode: string; readonly gamepad?: XRInputSourceGamepad | null }

type XRFrameRequestCallback = (time: number, frame: XRFrame) => void;

interface XRCompositionLayer {}
interface XRProjectionLayer extends XRCompositionLayer {}

interface XRRenderStateInit {
  depthNear?: number;
  depthFar?: number;
  baseLayer?: unknown;
  layers?: XRCompositionLayer[] | null;
}

interface XRSession extends EventTarget {
  readonly visibilityState: string;
  /** the feature descriptors that were granted, `webgpu` among them when the binding is there */
  readonly enabledFeatures: FrozenArray<string>;
  /** the controllers and hands of this frame, array-like */
  readonly inputSources: { readonly length: number; [index: number]: XRInputSource };
  updateRenderState(state?: XRRenderStateInit): void;
  requestReferenceSpace(type: string): Promise<XRReferenceSpace>;
  requestAnimationFrame(callback: XRFrameRequestCallback): number;
  cancelAnimationFrame(handle: number): void;
  end(): Promise<void>;
}

interface XRSessionInit {
  requiredFeatures?: string[];
  optionalFeatures?: string[];
}

interface XRSystem {
  isSessionSupported(mode: string): Promise<boolean>;
  requestSession(mode: string, options?: XRSessionInit): Promise<XRSession>;
}

// ---------------------------------------------------------------- the WebXR/WebGPU binding (a proposal)

interface XRSubImage {
  /** the region of the layer's textures this sub-image covers */
  readonly viewport: { x: number; y: number; width: number; height: number };
}

/** The textures of one eye of one layer. They die after the animation frame that handed them out: never keep the views. */
interface XRGPUSubImage extends XRSubImage {
  readonly colorTexture: GPUTexture;
  readonly depthStencilTexture: GPUTexture | null;
  readonly motionVectorTexture: GPUTexture | null;
  getViewDescriptor(): GPUTextureViewDescriptor;
}

interface XRGPUProjectionLayerInit {
  colorFormat: GPUTextureFormat;
  depthStencilFormat?: GPUTextureFormat | null;
  textureUsage?: number;
  /** the size of the eye pictures relative to the native ones */
  scaleFactor?: number;
}

interface XRGPUBinding {
  readonly nativeProjectionScaleFactor: number;
  createProjectionLayer(init?: XRGPUProjectionLayerInit): XRProjectionLayer;
  getViewSubImage(layer: XRProjectionLayer, view: XRView): XRGPUSubImage;
  getPreferredColorFormat(): GPUTextureFormat;
}

declare var XRGPUBinding: {
  prototype: XRGPUBinding;
  new(session: XRSession, device: GPUDevice): XRGPUBinding;
};

interface Navigator {
  readonly xr?: XRSystem;
}
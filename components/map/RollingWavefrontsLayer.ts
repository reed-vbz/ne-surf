/**
 * Rolling Wavefronts — Layer 1 custom deck.gl layer (subclass of BitmapLayer: quad, projection and MapLibre interleaving
 * come for free; the fragment shader, a second texture binding, one uniform block and the blend state are ours).
 *
 * Textures
 *   bitmapTexture  per WW3 step: R,G = swell travel time t(x) (16-bit, s × tScale) from the eikonal solution over the CRM
 *                  bathymetry (metric fast marching on a Gaussian-smoothed depth field), B = H_s (m / hMax), t = 0 = land
 *   geomTexture    static: R,G = signed distance to the shoreline (m + 8192, 16-bit), B = depth (m / 2)
 * Both are 8-bit PNGs carrying 16-bit data in two channels, so hardware LINEAR filtering would corrupt the values; the
 * shader decodes before filtering: phase/height use a water-weighted 16-texel cubic B-spline;
 * geometry uses four decoded texels. Land never drags the phase.
 *
 * Crests follow phase travel time and encode modeled local Hs with pixel width/color.
 * 16 samples reconstruct travel time; 4 decoded geometry samples control the shore fade.
 * This is a representative primary-swell visualization, not individual surf face height.
 * The ocean mask clips land. Premultiplied blending keeps the height palette readable.
 */
import { BitmapLayer, type BitmapLayerProps } from "@deck.gl/layers";
import type { Texture } from "@luma.gl/core";
import { VS, FS, FS_LOCAL } from "./shaders/generated";

export interface RollingProps { tint: [number, number, number, number]; mode: "eikonal" | "local"; periodImage: ImageBitmap | null; coastalPeriodImage: ImageBitmap | null; coastalImage: ImageBitmap | null; coastalGeometry: ImageBitmap | null; coastalBounds: [number,number,number,number]; coastalScale: number; coastalHeight: number; coastalOffset: number; time: number; omega: number; speed: number; tScale: number; hMax: number; crestEvery: number; detailBlend: number; coastalDepth16: boolean; crestWidth: number; geometry: ImageBitmap | null; hideBounds: [number,number,number,number]; hideStrength: number }
export type RollingExtra = Partial<RollingProps> & { beforeId?: string };
export type RollingWavefrontsLayerProps = BitmapLayerProps & RollingExtra;

const rollingBlock = `\
layout(std140) uniform rollingUniforms {
  float time;
  float omega;
  float speed;
  float tScale;
  float hMax;
  float crestEvery;
  float detailBlend;
  float coastalDepth16;
  float crestWidth;
  float hasGeom;
  vec4 hideBounds;
  float hideStrength;
  vec4 coastalBounds;
  float coastalScale;
  float coastalHeight;
  float coastalOffset;
  float hasCoast;
  vec4 tint;
} rolling;
`;
const rollingUniforms = {
  name: "rolling", vs: rollingBlock, fs: rollingBlock,
  uniformTypes: { time: "f32", omega: "f32", speed: "f32", tScale: "f32", hMax: "f32", crestEvery: "f32", detailBlend: "f32", coastalDepth16: "f32", crestWidth: "f32", hasGeom: "f32", hideBounds:"vec4<f32>", hideStrength:"f32", coastalBounds:"vec4<f32>",coastalScale:"f32",coastalHeight:"f32",coastalOffset:"f32",hasCoast:"f32", tint:"vec4<f32>" },
} as const;

export default class RollingWavefrontsLayer extends BitmapLayer<RollingExtra> {
  static layerName = "RollingWavefrontsLayer";
  static defaultProps = { ...BitmapLayer.defaultProps, tint: [0, 0, 0, 0], mode: "eikonal", periodImage: null, coastalPeriodImage: null, time: 0, omega: 0.7, speed: 1, tScale: 0.25, hMax: 10, crestEvery: 1, detailBlend: 0, coastalDepth16: false, crestWidth: 0.025, geometry: null, coastalImage:null,coastalGeometry:null,coastalBounds:[0,0,0,0],coastalScale:1,coastalHeight:10,coastalOffset:0, hideBounds:[0,0,0,0],hideStrength:0,
    // Premultiplied alpha preserves the height palette and leaves troughs transparent.
    parameters: { blend: true, blendColorOperation: "add", blendColorSrcFactor: "one", blendColorDstFactor: "one-minus-src-alpha", blendAlphaOperation: "add", blendAlphaSrcFactor: "one", blendAlphaDstFactor: "one-minus-src-alpha", depthCompare: "always" } as const };

  getShaders() {
    const s = super.getShaders();
    return { ...s, vs: VS, fs: (this.props as RollingProps).mode === "local" ? FS_LOCAL : FS, modules: [...s.modules, rollingUniforms] };
  }
  updateState(params: Parameters<BitmapLayer<RollingExtra>["updateState"]>[0]) {
    super.updateState(params as never);
    const { props, oldProps } = params as unknown as { props: RollingExtra; oldProps: RollingExtra };
    for(const [prop,key] of [["coastalImage","coastalTexture"],["coastalGeometry","coastalGeomTexture"],["periodImage","periodTexture"],["coastalPeriodImage","coastalPeriodTexture"]] as const) {
      const state=this.state as unknown as Record<string,Texture|undefined>;
      if(props[prop]!==oldProps[prop]||!state[key]) {
        state[key]?.destroy();const img=props[prop];
        state[key]=this.context.device.createTexture({data:img??new Uint8Array([0,0,0,255]),width:img?.width??1,height:img?.height??1,format:"rgba8unorm",sampler:{minFilter:"nearest",magFilter:"nearest"}});
      }
    }
    if (props.geometry !== oldProps.geometry || !(this.state as {geomTexture?:Texture}).geomTexture) {
      const st = this.state as { geomTexture?: Texture };
      st.geomTexture?.destroy();
      st.geomTexture = props.geometry ? this.context.device.createTexture({ data: props.geometry, width: props.geometry.width, height: props.geometry.height, format: "rgba8unorm", sampler: { minFilter: "nearest", magFilter: "nearest" } }) : this.context.device.createTexture({data:new Uint8Array([0,0,0,255]),width:1,height:1,format:"rgba8unorm"});
    }
  }
  finalizeState(context: Parameters<BitmapLayer["finalizeState"]>[0]) {
    (this.state as { geomTexture?: Texture }).geomTexture?.destroy();
    (this.state as {coastalTexture?:Texture}).coastalTexture?.destroy();
    (this.state as {coastalGeomTexture?:Texture}).coastalGeomTexture?.destroy();
    (this.state as {periodTexture?:Texture}).periodTexture?.destroy();
    (this.state as {coastalPeriodTexture?:Texture}).coastalPeriodTexture?.destroy();
    super.finalizeState(context);
  }
  draw(opts: Parameters<BitmapLayer["draw"]>[0]) {
    const st = this.state as { model?: { shaderInputs: { setProps: (p: Record<string, unknown>) => void }; setBindings: (b: Record<string, unknown>) => void }; geomTexture?: Texture; coastalTexture?:Texture;coastalGeomTexture?:Texture;periodTexture?:Texture;coastalPeriodTexture?:Texture };
    const { time, omega, speed, tScale, hMax, crestEvery, detailBlend, coastalDepth16, crestWidth, hideBounds, hideStrength, coastalBounds,coastalScale,coastalHeight,coastalOffset, tint } = this.props as RollingProps;
    st.model?.shaderInputs.setProps({ rolling: { time, omega, speed, tScale, hMax, crestEvery, detailBlend, coastalDepth16: coastalDepth16 ? 1 : 0, crestWidth, hideBounds, hideStrength, coastalBounds,coastalScale,coastalHeight,coastalOffset,hasCoast:this.props.coastalImage&&this.props.coastalGeometry&&(this.props.mode!=="local"||this.props.coastalPeriodImage)?1:0, hasGeom: this.props.geometry ? 1 : 0, tint } });
    if (st.geomTexture) st.model?.setBindings({ geomTexture: st.geomTexture });
    if(st.coastalTexture&&st.coastalGeomTexture)st.model?.setBindings({coastalTexture:st.coastalTexture,coastalGeomTexture:st.coastalGeomTexture});
    if(st.periodTexture)st.model?.setBindings({periodTexture:st.periodTexture});
    // only the local-mode shader samples coastal periods; binding it to the eikonal one makes luma.gl warn
    if(st.coastalPeriodTexture&&(this.props as RollingProps).mode==="local")st.model?.setBindings({coastalPeriodTexture:st.coastalPeriodTexture});
    super.draw(opts);
  }
}

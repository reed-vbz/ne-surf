/** A BitmapLayer whose edges fade to transparent over `feather` of its width/height, so a regional raster (the CRM
 * depth shading) blends into the wide one underneath instead of ending on a rectangle. */
import { BitmapLayer, type BitmapLayerProps } from "@deck.gl/layers";

const featherUniforms = { name: "feather", fs: "layout(std140) uniform featherUniforms { float amount; } feather;", uniformTypes: { amount: "f32" } } as const;

export default class FeatheredBitmapLayer extends BitmapLayer<{ feather?: number }> {
  static layerName = "FeatheredBitmapLayer";
  static defaultProps = { ...BitmapLayer.defaultProps, feather: 0.1 } as unknown as typeof BitmapLayer.defaultProps;
  getShaders() {
    const s = super.getShaders();
    return { ...s, modules: [...s.modules, featherUniforms], inject: { ...(s.inject ?? {}), "fs:DECKGL_FILTER_COLOR": `{
  float edge = min(min(geometry.uv.x, 1.0 - geometry.uv.x), min(geometry.uv.y, 1.0 - geometry.uv.y));
  color.a *= smoothstep(0.0, feather.amount, edge);
}` } };
  }
  draw(opts: Parameters<BitmapLayer["draw"]>[0]) {
    const st = this.state as { model?: { shaderInputs: { setProps: (p: Record<string, unknown>) => void } } };
    st.model?.shaderInputs.setProps({ feather: { amount: (this.props as BitmapLayerProps & { feather?: number }).feather ?? 0.1 } });
    super.draw(opts);
  }
}

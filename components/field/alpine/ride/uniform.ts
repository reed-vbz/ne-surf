import { color } from "./gl";
import type { Outfit } from "@/lib/crew/rider";

export const fabrics = {
  shell: [
    ["Ember", "#ff622a"],
    ["Lichen", "#bce23e"],
    ["Glacier", "#21aff2"],
    ["Lilac", "#ac92ff"],
    ["Birch", "#f1eee5"],
    ["Cardinal", "#e62e4b"],
    ["Pine", "#00ad90"],
    ["Ink", "#23364b"],
  ],
  pants: [
    ["Graphite", "#1e2b3b"],
    ["Dune", "#b09069"],
    ["Indigo", "#394d93"],
    ["Frost", "#e6edf2"],
    ["Brick", "#c64024"],
    ["Moss", "#718269"],
  ],
  helmet: [
    ["Bone", "#f3f1e6"],
    ["Onyx", "#162634"],
    ["Tangerine", "#ff6636"],
    ["Bluebird", "#329de9"],
    ["Orchid", "#ce89d5"],
    ["Acid", "#c3e83d"],
  ],
  lens: [
    ["Copper", "#ff8b29"],
    ["Ice", "#35caff"],
    ["Rose", "#ff4e98"],
    ["Smoke", "#acbbcc"],
    ["Jade", "#14deba"],
  ],
};
export function scheme(o: Outfit) {
  const p = color(fabrics.shell[o.shell][1]);
  return new Float32Array([
    ...p,
    ...color(fabrics.pants[o.pants][1]),
    ...color(fabrics.helmet[o.helmet][1]),
    ...color(fabrics.lens[o.lens][1]),
    ...p.map((v, i) => v * 0.67 + 0.038 * i),
    ...p.map((v) => v * 0.67 + 0.33),
    ...color(o.shell === 4 || o.shell === 1 ? "#213341" : "#fdf8e8"),
    ...color(o.helmet === 1 ? "#fbf7e5" : "#25323b"),
  ]);
}

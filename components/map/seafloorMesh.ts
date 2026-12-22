type Bounds = [number, number, number, number];

const rows = new Map<number, { indices: Uint32Array<ArrayBuffer>; texCoords: Float32Array<ArrayBuffer> }>();

// A regular grid in tile space, not latitude. Shared indices and UVs keep the
// mobile cost bounded. Only the tilted seafloor uses a mesh. The height
// texture is already resident for contours and shading.
export function seafloorMesh([west,south,east,north]:Bounds, n:number) {
  let topology = rows.get(n);
  if (!topology) {
    const indices = new Uint32Array(n*n*6), texCoords = new Float32Array((n+1)**2*2);
    let q=0;
    for (let y=0;y<=n;y++) for (let x=0;x<=n;x++) {
      const i=y*(n+1)+x;
      texCoords[2*i]=x/n; texCoords[2*i+1]=y/n;
      if (y===n || x===n) continue;
      indices[q++]=i;indices[q++]=i+n+1;indices[q++]=i+1;
      indices[q++]=i+1;indices[q++]=i+n+1;indices[q++]=i+n+2;
    }
    topology={indices,texCoords};rows.set(n,topology);
  }
  const positions = new Float64Array((n+1)**2*3), rad = Math.PI/180;
  const top=Math.asinh(Math.tan(north*rad)), bottom=Math.asinh(Math.tan(south*rad));
  for (let y=0;y<=n;y++) {
    const lat = Math.atan(Math.sinh(top+(bottom-top)*y/n))/rad;
    for (let x=0;x<=n;x++) {
      const i=(y*(n+1)+x)*3;
      positions[i]=west+(east-west)*x/n;
      positions[i+1]=lat;
    }
  }
  return { ...topology, positions, vertexCount:topology.indices.length };
}

export function depthLift(zoom:number, pitch:number) {
  // Keep offshore depths within the camera far plane at very close zoom.
  // All vertices in a view use the same vertical scale.
  return Math.max(0,Math.min(pitch/44,1)) * Math.min(5,2**(14.6-zoom));
}

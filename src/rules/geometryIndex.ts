import type { MeshData } from '@ifc-lite/geometry';
import type { BBox, GeometryProvider } from './types.js';

/** Per-element geometry from the viewer's cached meshes. Meshes can be merged
 *  batches (one mesh, many entities, `entityIds` per vertex), so everything is
 *  resolved per vertex/triangle, never per mesh. All ids are GLOBAL expressIds. */
export class GeometryIndex implements GeometryProvider {
  readonly bboxes = new Map<number, BBox>();
  private meshesOf = new Map<number, Set<number>>();
  private triCache = new Map<number, Float32Array>();
  private volCache = new Map<number, number>();

  constructor(private meshes: MeshData[]) {
    meshes.forEach((mesh, mi) => {
      const p = mesh.positions;
      for (let v = 0; v * 3 < p.length; v++) {
        const id = mesh.entityIds ? mesh.entityIds[v] : mesh.expressId;
        let b = this.bboxes.get(id);
        if (!b) {
          b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
          this.bboxes.set(id, b);
        }
        for (let k = 0; k < 3; k++) {
          const x = p[v * 3 + k];
          if (x < b.min[k]) b.min[k] = x;
          if (x > b.max[k]) b.max[k] = x;
        }
        let s = this.meshesOf.get(id);
        if (!s) {
          s = new Set();
          this.meshesOf.set(id, s);
        }
        s.add(mi);
      }
    });
  }

  prefetch(ids: number[]): void {
    const wanted = new Set(ids.filter((i) => !this.triCache.has(i)));
    if (wanted.size === 0) return;
    const meshIdx = new Set<number>();
    for (const id of wanted) for (const mi of this.meshesOf.get(id) ?? []) meshIdx.add(mi);
    const tris = new Map<number, number[]>();
    const vol = new Map<number, number>();
    for (const mi of meshIdx) {
      const mesh = this.meshes[mi];
      const p = mesh.positions, ix = mesh.indices;
      for (let t = 0; t + 2 < ix.length; t += 3) {
        const a = ix[t], b = ix[t + 1], c = ix[t + 2];
        const id = mesh.entityIds ? mesh.entityIds[a] : mesh.expressId;
        if (!wanted.has(id)) continue;
        let arr = tris.get(id);
        if (!arr) {
          arr = [];
          tris.set(id, arr);
        }
        arr.push(p[a * 3], p[a * 3 + 2], p[b * 3], p[b * 3 + 2], p[c * 3], p[c * 3 + 2]);
        const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
        const bx = p[b * 3], by = p[b * 3 + 1], bz = p[b * 3 + 2];
        const cx = p[c * 3], cy = p[c * 3 + 1], cz = p[c * 3 + 2];
        const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
        vol.set(id, (vol.get(id) ?? 0) + det / 6);
      }
    }
    for (const id of wanted) {
      this.triCache.set(id, Float32Array.from(tris.get(id) ?? []));
      if (vol.has(id)) this.volCache.set(id, Math.abs(vol.get(id) as number));
    }
  }

  tris(id: number): Float32Array {
    if (!this.triCache.has(id)) this.prefetch([id]);
    return this.triCache.get(id) ?? new Float32Array(0);
  }

  volume(id: number): number | null {
    if (!this.triCache.has(id)) this.prefetch([id]);
    return this.volCache.get(id) ?? null;
  }
}

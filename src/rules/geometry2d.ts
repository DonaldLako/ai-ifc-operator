/* 2D (plan view) helpers on flat triangle arrays [x1,z1,x2,z2,x3,z3,...]. */

type Tris = Float32Array;

export function trisBBox(t: Tris): [number, number, number, number] | null {
  if (t.length < 6) return null;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < t.length; i += 2) {
    const x = t[i], z = t[i + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return [x0, z0, x1, z1];
}

export function circleTris(cx: number, cz: number, r: number, n = 24): Tris {
  const out = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    out.set([cx, cz, cx + r * Math.cos(a0), cz + r * Math.sin(a0), cx + r * Math.cos(a1), cz + r * Math.sin(a1)], i * 6);
  }
  return out;
}

export function concatTris(list: Tris[]): Tris {
  let n = 0;
  for (const t of list) n += t.length;
  const out = new Float32Array(n);
  let o = 0;
  for (const t of list) {
    out.set(t, o);
    o += t.length;
  }
  return out;
}

function sign(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  return (px - bx) * (az - bz) - (ax - bx) * (pz - bz);
}

export function pointInTri(px: number, pz: number, t: Tris, o: number): boolean {
  const d1 = sign(px, pz, t[o], t[o + 1], t[o + 2], t[o + 3]);
  const d2 = sign(px, pz, t[o + 2], t[o + 3], t[o + 4], t[o + 5]);
  const d3 = sign(px, pz, t[o + 4], t[o + 5], t[o], t[o + 1]);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

export function pointInTris(px: number, pz: number, t: Tris): boolean {
  for (let o = 0; o + 5 < t.length; o += 6) if (pointInTri(px, pz, t, o)) return true;
  return false;
}

function segDist2(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let u = len2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  const qx = ax + u * dx - px, qz = az + u * dz - pz;
  return qx * qx + qz * qz;
}

function segsIntersect(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): boolean {
  const d1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const d2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  const d3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
  const d4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Squared distance between two triangles in 2D (0 when they touch/overlap). */
function triTriDist2(a: Tris, i: number, b: Tris, j: number): number {
  if (pointInTri(a[i], a[i + 1], b, j) || pointInTri(b[j], b[j + 1], a, i)) return 0;
  for (let p = 0; p < 3; p++) {
    const pa = i + p * 2, pb = i + ((p + 1) % 3) * 2;
    for (let q = 0; q < 3; q++) {
      const qa = j + q * 2, qb = j + ((q + 1) % 3) * 2;
      if (segsIntersect(a[pa], a[pa + 1], a[pb], a[pb + 1], b[qa], b[qa + 1], b[qb], b[qb + 1])) return 0;
    }
  }
  let best = Infinity;
  for (let p = 0; p < 3; p++) {
    const pa = i + p * 2;
    const qp = j + p * 2;
    for (let q = 0; q < 3; q++) {
      const qa = j + q * 2, qb = j + ((q + 1) % 3) * 2;
      const ra = i + q * 2, rb = i + ((q + 1) % 3) * 2;
      best = Math.min(
        best,
        segDist2(a[pa], a[pa + 1], b[qa], b[qa + 1], b[qb], b[qb + 1]),
        segDist2(b[qp], b[qp + 1], a[ra], a[ra + 1], a[rb], a[rb + 1]),
      );
    }
  }
  return best;
}

/** Minimum 2D distance between two triangle sets; stops early once <= `stopAt`. */
export function trisDistance(a: Tris, b: Tris, stopAt = 0): number {
  let best2 = Infinity;
  const stop2 = stopAt * stopAt;
  for (let i = 0; i + 5 < a.length; i += 6) {
    const aMinX = Math.min(a[i], a[i + 2], a[i + 4]), aMaxX = Math.max(a[i], a[i + 2], a[i + 4]);
    const aMinZ = Math.min(a[i + 1], a[i + 3], a[i + 5]), aMaxZ = Math.max(a[i + 1], a[i + 3], a[i + 5]);
    const bound = Number.isFinite(best2) ? Math.sqrt(best2) : Infinity;
    for (let j = 0; j + 5 < b.length; j += 6) {
      const bMinX = Math.min(b[j], b[j + 2], b[j + 4]), bMaxX = Math.max(b[j], b[j + 2], b[j + 4]);
      const bMinZ = Math.min(b[j + 1], b[j + 3], b[j + 5]), bMaxZ = Math.max(b[j + 1], b[j + 3], b[j + 5]);
      const gx = Math.max(0, bMinX - aMaxX, aMinX - bMaxX);
      const gz = Math.max(0, bMinZ - aMaxZ, aMinZ - bMaxZ);
      if (Math.hypot(gx, gz) > bound) continue;
      const d2 = triTriDist2(a, i, b, j);
      if (d2 < best2) {
        best2 = d2;
        if (best2 <= stop2) return Math.sqrt(best2);
      }
    }
  }
  return Math.sqrt(best2);
}

function rasterize(t: Tris, x0: number, z0: number, cell: number, nx: number, nz: number): Uint8Array {
  const grid = new Uint8Array(nx * nz);
  for (let o = 0; o + 5 < t.length; o += 6) {
    const minX = Math.min(t[o], t[o + 2], t[o + 4]), maxX = Math.max(t[o], t[o + 2], t[o + 4]);
    const minZ = Math.min(t[o + 1], t[o + 3], t[o + 5]), maxZ = Math.max(t[o + 1], t[o + 3], t[o + 5]);
    const ix0 = Math.max(0, Math.floor((minX - x0) / cell)), ix1 = Math.min(nx - 1, Math.floor((maxX - x0) / cell));
    const iz0 = Math.max(0, Math.floor((minZ - z0) / cell)), iz1 = Math.min(nz - 1, Math.floor((maxZ - z0) / cell));
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        if (pointInTri(x0 + (ix + 0.5) * cell, z0 + (iz + 0.5) * cell, t, o)) grid[iz * nx + ix] = 1;
      }
    }
  }
  return grid;
}

/** Approximate overlap area (m²) of two triangle sets by rasterising the shared region. */
export function overlapArea(a: Tris, b: Tris, maxCells = 1_000_000): number {
  const ba = trisBBox(a), bb = trisBBox(b);
  if (!ba || !bb) return 0;
  const x0 = Math.max(ba[0], bb[0]), z0 = Math.max(ba[1], bb[1]);
  const x1 = Math.min(ba[2], bb[2]), z1 = Math.min(ba[3], bb[3]);
  if (x1 <= x0 || z1 <= z0) return 0;
  const cell = Math.max(0.1, Math.sqrt(((x1 - x0) * (z1 - z0)) / maxCells));
  const nx = Math.max(1, Math.ceil((x1 - x0) / cell)), nz = Math.max(1, Math.ceil((z1 - z0) / cell));
  const ga = rasterize(a, x0, z0, cell, nx, nz);
  const gb = rasterize(b, x0, z0, cell, nx, nz);
  let n = 0;
  for (let i = 0; i < ga.length; i++) if (ga[i] && gb[i]) n++;
  return n * cell * cell;
}

// The pour brush and square completion, as plain math on the soil / water masks. Shared by the
// client (src/mars/plot.js paints with it) and the game server (backend src/brush.js decides
// with it): the two copies must stay byte-identical, so both sides paint the same strokes the
// same way. No imports, no three.js.
//
// A square is SQUARE m wide with MASK x MASK texels per mask; texel (x, z) covers Mars-local
// x = corner + (x + 0.5) / MASK * SQUARE (rows run +Z / south). Painting only ever adds, capped
// at 1, so strokes give the same masks whatever order they arrive in (water also needs the soil
// under it, so a water stroke before the soil it lands on adds nothing).

export const MASK = 128
export const SQUARE = 16
export const COVER = 0.5 // a texel this full counts as covered
export const DONE_AT = 0.9 // a square this covered is done (the rest pours in)

export function mulberry32(seed) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Value noise on a periodic lattice, octaves at doubling frequency (as textures.js fbm).
function periodicNoise(size, cells, rand) {
  const lattice = new Float32Array(cells * cells)
  for (let i = 0; i < lattice.length; i++) lattice[i] = rand()
  const out = new Float32Array(size * size)
  const s = (t) => t * t * (3 - 2 * t)
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells
    const y0 = Math.floor(fy)
    const ty = s(fy - y0)
    const y1 = (y0 + 1) % cells
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells
      const x0 = Math.floor(fx)
      const tx = s(fx - x0)
      const x1 = (x0 + 1) % cells
      const a = lattice[y0 * cells + x0]
      const b = lattice[y0 * cells + x1]
      const c = lattice[y1 * cells + x0]
      const d = lattice[y1 * cells + x1]
      out[y * size + x] = a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty
    }
  }
  return out
}
function fbm(size, baseCells, octaves, seed) {
  const rand = mulberry32(seed)
  const out = new Float32Array(size * size)
  let amp = 0.5
  let total = 0
  for (let o = 0; o < octaves; o++) {
    const layer = periodicNoise(size, baseCells << o, rand)
    for (let i = 0; i < out.length; i++) out[i] += layer[i] * amp
    total += amp
    amp *= 0.5
  }
  for (let i = 0; i < out.length; i++) out[i] /= total
  return out
}

// Per texel noise: the ragged brush edge (and the order the auto-fill sweeps in).
let edge = null
export const edgeField = () => (edge ??= fbm(MASK, 8, 3, 211))

// One stroke on square (i, j): `kind` 'soil' | 'water' at Mars-local (lx, lz), brush `radius` m,
// `amount` fill per second at the centre, for `dt` s. Returns how much it added (0 = untouched).
export function paintSquare(soil, wet, i, j, kind, lx, lz, radius, amount, dt) {
  const N = MASK
  const x0 = i * SQUARE - SQUARE / 2
  const z0 = j * SQUARE - SQUARE / 2
  const rpx = (radius / SQUARE) * N
  const px = ((lx - x0) / SQUARE) * N
  const pz = ((lz - z0) / SQUARE) * N
  const xa = Math.max(0, Math.floor(px - rpx))
  const xb = Math.min(N - 1, Math.ceil(px + rpx))
  const za = Math.max(0, Math.floor(pz - rpx))
  const zb = Math.min(N - 1, Math.ceil(pz + rpx))
  if (xa > xb || za > zb) return 0
  const e = edgeField()
  const add = amount * dt
  let added = 0
  for (let z = za; z <= zb; z++) {
    for (let x = xa; x <= xb; x++) {
      const d = Math.hypot(x + 0.5 - px, z + 0.5 - pz) / rpx
      if (d >= 1.15) continue
      const k = z * N + x
      const f = Math.min(1, Math.max(0, (1 - d) * 2.4 + (e[k] - 0.5) * 1.4))
      if (f <= 0) continue
      if (kind === 'soil') {
        if (soil[k] >= 1) continue
        const v = Math.min(1, soil[k] + add * f)
        added += v - soil[k]
        soil[k] = v
      } else {
        if (soil[k] < COVER || wet[k] >= 1) continue
        const v = Math.min(1, wet[k] + add * f)
        added += v - wet[k]
        wet[k] = v
      }
    }
  }
  return added
}

// Share of the square covered: soil, and water on covered soil (the grass).
export function coverage(soil, wet) {
  const n = MASK * MASK
  let s = 0
  let w = 0
  for (let k = 0; k < n; k++) {
    if (soil[k] >= COVER) {
      s++
      if (wet[k] >= COVER) w++
    }
  }
  return { soil: s / n, wet: w / n }
}

// The square a Mars-local point is on.
export const squareOf = (lx, lz) => [Math.round(lx / SQUARE), Math.round(lz / SQUARE)]

// Where one stroke lands. Its points: the aim (x, z), or `line` m of points along `angle` (rad,
// 0 = +Z) through it, one a metre. For each point, every square its brush (`radius` m) reaches that
// `inArea(i, j)` allows (both sides allow the aimed square's own area only): [{ i, j, x, z }].
export function strokeTargets(x, z, radius, line, angle, inArea) {
  const pts = []
  if (line > 0) {
    const n = Math.max(2, Math.ceil(line) + 1)
    const dx = Math.sin(angle)
    const dz = Math.cos(angle)
    for (let k = 0; k < n; k++) {
      const f = (k / (n - 1) - 0.5) * line
      pts.push(x + dx * f, z + dz * f)
    }
  } else pts.push(x, z)
  const out = []
  const reach = radius * 1.15
  for (let p = 0; p < pts.length; p += 2) {
    const px = pts[p]
    const pz = pts[p + 1]
    const [i0, j0] = squareOf(px - reach, pz - reach)
    const [i1, j1] = squareOf(px + reach, pz + reach)
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) if (inArea(i, j)) out.push({ i, j, x: px, z: pz })
  }
  return out
}

// Rubik's Cube solver — Kociemba two-phase algorithm.
// One TypeScript program, Node standard library only, no network.
//
// I/O contract (make.fun rubiks-cube-solver-01):
//   Input : /input/<id>/cube.txt per instance — a 54-letter facelet
//           string in Kociemba order (faces U, R, F, D, L, B).
//           MAKEFUN_INPUT_DIR stands in for /input outside the grader.
//   Output: /output/<id>/solution.txt — space-separated moves in the
//           half-turn metric (MAKEFUN_OUTPUT_DIR stands in for /output).
// Local test mode (no input dir): scrambles in Singmaster notation,
// one per line, from argv[2] or stdin (a JSON array also works), one
// solution per line on stdout.
//
// Run: node main.ts [scrambles.txt]   (Node >= 22.6 type stripping;
//      on older Node use: node --experimental-strip-types main.ts)
//
// How it works:
//   * The cube is modelled as cubies in 3D. All move tables (corner/edge
//     permutations and orientation deltas) are DERIVED at startup from
//     3D rotations, so there are no hand-copied permutation tables.
//   * Phase 1 (IDA*): orient all corners/edges and move the 4 slice
//     edges into the slice, using twist/flip/slice coordinates with
//     BFS pruning tables.
//   * Phase 2 (IDA*): solve the permutation with U/D quarter turns and
//     R2/L2/F2/B2 half turns only, using corner/UD-edge/slice-edge
//     permutation coordinates with BFS pruning tables.
//   Typical solution length is ~20-26 moves (half-turn metric).

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// 3D geometry
// ---------------------------------------------------------------------------

type Vec = [number, number, number];

function rotQuarter(v: Vec, axis: number, quarters: number): Vec {
  // Rotate v by `quarters` * +90 degrees about the +axis (right-hand rule).
  let [x, y, z] = v;
  const q = ((quarters % 4) + 4) % 4;
  for (let i = 0; i < q; i++) {
    if (axis === 0) {
      const t = y; y = -z; z = t; // about +x: y -> z -> -y -> -z
    } else if (axis === 1) {
      const t = z; z = -x; x = t; // about +y: z -> x -> -z -> -x
    } else {
      const t = x; x = -y; y = t; // about +z: x -> y -> -x -> -y
    }
  }
  return [x, y, z];
}

function eqVec(a: Vec, b: Vec): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function scaleVec(v: Vec, s: number): Vec {
  return [v[0] * s, v[1] * s, v[2] * s];
}

// Corner positions: URF UFL ULB UBR DFR DLF DBL DRB
const CORNER_POS: Vec[] = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
// Edge positions: UR UF UL UB DR DF DL DB FR FL BL BR
const EDGE_POS: Vec[] = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];

function posIndex(list: Vec[], p: Vec): number {
  for (let i = 0; i < list.length; i++) if (eqVec(list[i], p)) return i;
  throw new Error("position not found: " + p);
}

// A geometric cubie: current position + images of its local +x/+y/+z axes.
interface GeoCubie {
  cubie: number; // home position index (identity in solved state)
  pos: Vec;
  img: [Vec, Vec, Vec];
}

interface GeoState {
  corners: GeoCubie[]; // indexed by current position
  edges: GeoCubie[];
}

function solvedGeo(): GeoState {
  const mk = (list: Vec[]): GeoCubie[] =>
    list.map((p, i) => ({
      cubie: i,
      pos: [...p] as Vec,
      img: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as [Vec, Vec, Vec],
    }));
  return { corners: mk(CORNER_POS), edges: mk(EDGE_POS) };
}

// Face definitions: axis, layer sign, quarters (+90deg RH about +axis) for a
// clockwise turn viewed from outside that face.
const FACES = ["U", "D", "R", "L", "F", "B"] as const;
type Face = (typeof FACES)[number];
const FACE_DEF: Record<Face, { axis: number; layer: number; cw: number }> = {
  U: { axis: 1, layer: 1, cw: 3 },
  D: { axis: 1, layer: -1, cw: 1 },
  R: { axis: 0, layer: 1, cw: 3 },
  L: { axis: 0, layer: -1, cw: 1 },
  F: { axis: 2, layer: 1, cw: 3 },
  B: { axis: 2, layer: -1, cw: 1 },
};
const FACE_AXIS: Record<Face, number> = { U: 1, D: 1, R: 0, L: 0, F: 2, B: 2 };

function applyGeoMove(state: GeoState, face: Face, power: number): GeoState {
  const def = FACE_DEF[face];
  const quarters = (def.cw * power) % 4;
  const turn = (list: GeoCubie[], positions: Vec[]): GeoCubie[] => {
    const out: GeoCubie[] = new Array(list.length);
    for (const c of list) {
      if (c.pos[def.axis] === def.layer) {
        const np = rotQuarter(c.pos, def.axis, quarters);
        const nimg = c.img.map((v) => rotQuarter(v, def.axis, quarters)) as [Vec, Vec, Vec];
        out[posIndex(positions, np)] = { cubie: c.cubie, pos: np, img: nimg };
      } else {
        out[posIndex(positions, c.pos)] = c;
      }
    }
    return out;
  };
  return {
    corners: turn(state.corners, CORNER_POS),
    edges: turn(state.edges, EDGE_POS),
  };
}

// Primary-sticker world direction of a cubie.
// Corners and UD edges: the U/D-coloured sticker (local +/-y axis).
// Slice edges (home y == 0): the F/B-coloured sticker (local +/-z axis).
function primaryDir(c: GeoCubie, homePos: Vec): Vec {
  if (homePos[1] !== 0) return scaleVec(c.img[1], Math.sign(homePos[1]));
  return scaleVec(c.img[2], Math.sign(homePos[2]));
}

// Cyclic order of a corner position's 3 face directions, viewed from
// outside the corner (consistent rotational sense for every corner).
function cornerFaceOrder(pos: Vec): Vec[] {
  const dirs: Vec[] = [
    [Math.sign(pos[0]), 0, 0],
    [0, Math.sign(pos[1]), 0],
    [0, 0, Math.sign(pos[2])],
  ];
  const a: Vec = [pos[0], pos[1], pos[2]]; // outward diagonal
  // Build a right-handed basis (u, v, a) and sort dirs by polar angle.
  const helper: Vec = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const cross = (p: Vec, q: Vec): Vec => [
    p[1] * q[2] - p[2] * q[1],
    p[2] * q[0] - p[0] * q[2],
    p[0] * q[1] - p[1] * q[0],
  ];
  const u = cross(a, helper);
  const v = cross(a, u);
  const ang = (d: Vec): number =>
    Math.atan2(d[0] * v[0] + d[1] * v[1] + d[2] * v[2],
               d[0] * u[0] + d[1] * u[1] + d[2] * u[2]);
  return dirs.sort((p, q) => ang(p) - ang(q));
}

const CORNER_ORDER: Vec[][] = CORNER_POS.map(cornerFaceOrder);

// Corner orientation: cyclic index of the primary sticker direction among
// the position's face directions, counted from the U/D direction.
// Edge orientation: 0 iff the primary sticker faces the primary axis of
// the position (+/-y for UD positions, +/-z for slice positions).
function cornerOrient(c: GeoCubie, posIdx: number): number {
  const d = primaryDir(c, CORNER_POS[c.cubie]);
  const order = CORNER_ORDER[posIdx];
  const yDir: Vec = [0, Math.sign(CORNER_POS[posIdx][1]), 0];
  const start = order.findIndex((v) => eqVec(v, yDir));
  const idx = order.findIndex((v) => eqVec(v, d));
  return (idx - start + 3) % 3;
}

function edgeOrient(c: GeoCubie, posIdx: number): number {
  const d = primaryDir(c, EDGE_POS[c.cubie]);
  const pos = EDGE_POS[posIdx];
  const axis = pos[1] !== 0 ? 1 : 2; // UD position -> y axis, slice -> z axis
  return d[axis] !== 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Cubie representation
// ---------------------------------------------------------------------------

interface CubieState {
  cp: number[]; // cp[pos] = corner cubie at pos
  co: number[]; // co[pos] = orientation of corner cubie at pos
  ep: number[]; // ep[pos] = edge cubie at pos
  eo: number[]; // eo[pos] = orientation of edge cubie at pos
}

function solvedCubie(): CubieState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function geoToCubie(g: GeoState): CubieState {
  const s = solvedCubie();
  for (let p = 0; p < 8; p++) {
    s.cp[p] = g.corners[p].cubie;
    s.co[p] = cornerOrient(g.corners[p], p);
  }
  for (let p = 0; p < 12; p++) {
    s.ep[p] = g.edges[p].cubie;
    s.eo[p] = edgeOrient(g.edges[p], p);
  }
  return s;
}

// Moves: index = faceIdx * 3 + (power - 1), power 1=CW, 2=180, 3=CCW.
interface Move {
  face: Face;
  power: number;
  axis: number;
  name: string;
}

const MOVES: Move[] = [];
for (const f of FACES) {
  for (const power of [1, 2, 3]) {
    MOVES.push({
      face: f,
      power,
      axis: FACE_AXIS[f],
      name: f + (power === 2 ? "2" : power === 3 ? "'" : ""),
    });
  }
}
const MOVE_BY_NAME = new Map<string, number>(MOVES.map((m, i) => [m.name, i]));

// Cubie move tables derived from geometry:
//   newCp[p] = cp[cpPerm[p]];  newCo[p] = (co[cpPerm[p]] + coDelta[p]) % 3
//   newEp[p] = ep[epPerm[p]];  newEo[p] = eo[epPerm[p]] ^ eoDelta[p]
interface CubieMove {
  cpPerm: number[];
  coDelta: number[];
  epPerm: number[];
  eoDelta: number[];
}

const CUBIE_MOVES: CubieMove[] = MOVES.map((m) => {
  const after = geoToCubie(applyGeoMove(solvedGeo(), m.face, m.power));
  return {
    cpPerm: after.cp.slice(),
    coDelta: after.co.slice(),
    epPerm: after.ep.slice(),
    eoDelta: after.eo.slice(),
  };
});

function applyCubieMove(s: CubieState, mi: number): CubieState {
  const m = CUBIE_MOVES[mi];
  const out = solvedCubie();
  for (let p = 0; p < 8; p++) {
    out.cp[p] = s.cp[m.cpPerm[p]];
    out.co[p] = (s.co[m.cpPerm[p]] + m.coDelta[p]) % 3;
  }
  for (let p = 0; p < 12; p++) {
    out.ep[p] = s.ep[m.epPerm[p]];
    out.eo[p] = s.eo[m.epPerm[p]] ^ m.eoDelta[p];
  }
  return out;
}

function applyMoves(s: CubieState, moves: number[]): CubieState {
  let cur = s;
  for (const mi of moves) cur = applyCubieMove(cur, mi);
  return cur;
}

// In-place variant for the solver's hot path: one copy of the state,
// then permute with preallocated scratch (no per-move allocation).
const _tmpCp = new Array<number>(8);
const _tmpCo = new Array<number>(8);
const _tmpEp = new Array<number>(12);
const _tmpEo = new Array<number>(12);
function applyMovesFast(s: CubieState, moves: number[]): CubieState {
  const out: CubieState = { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
  for (const mi of moves) {
    const m = CUBIE_MOVES[mi];
    for (let p = 0; p < 8; p++) {
      _tmpCp[p] = out.cp[m.cpPerm[p]];
      _tmpCo[p] = (out.co[m.cpPerm[p]] + m.coDelta[p]) % 3;
    }
    for (let p = 0; p < 12; p++) {
      _tmpEp[p] = out.ep[m.epPerm[p]];
      _tmpEo[p] = out.eo[m.epPerm[p]] ^ m.eoDelta[p];
    }
    for (let p = 0; p < 8; p++) { out.cp[p] = _tmpCp[p]; out.co[p] = _tmpCo[p]; }
    for (let p = 0; p < 12; p++) { out.ep[p] = _tmpEp[p]; out.eo[p] = _tmpEo[p]; }
  }
  return out;
}

function isSolved(s: CubieState): boolean {
  return (
    s.cp.every((v, i) => v === i) &&
    s.co.every((v) => v === 0) &&
    s.ep.every((v, i) => v === i) &&
    s.eo.every((v) => v === 0)
  );
}

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------

const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array(13).fill(0));
  BINOM[n][0] = 1;
  for (let k = 1; k <= n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}
function C(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  return BINOM[n][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function encodeTwist(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function decodeTwist(t: number): number[] {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = Math.floor(t / 3);
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

function encodeFlip(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function decodeFlip(f: number): number[] {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    sum += eo[i];
    f = Math.floor(f / 2);
  }
  eo[11] = sum % 2;
  return eo;
}

// Slice coordinate: which 4 of the 12 edge positions hold slice cubies
// (cubies 8..11). Positions are mirrored (p -> 11 - p) before the colex
// combination index so that the solved placement {8,9,10,11} encodes to 0.
// Range 0..494.
function encodeSlice(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  const r = pos.map((p) => 11 - p).sort((a, b) => a - b);
  let idx = 0;
  for (let j = 0; j < 4; j++) idx += C(r[j], j + 1);
  return idx;
}
function decodeSlicePositions(idx: number): number[] {
  const r = [0, 0, 0, 0];
  let rest = idx;
  for (let j = 4; j >= 1; j--) {
    let p = j - 1;
    while (C(p + 1, j) <= rest) p++;
    r[j - 1] = p;
    rest -= C(p, j);
  }
  return r.map((v) => 11 - v).sort((a, b) => a - b);
}

function encodePerm(perm: number[]): number {
  const n = perm.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function decodePerm(idx: number, n: number): number[] {
  const elems = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const f = FACT[i];
    const k = Math.floor(idx / f);
    idx -= k * f;
    out.push(elems.splice(k, 1)[0]);
  }
  return out;
}

// Phase-2 coordinates (valid once phase 1 is solved):
// corner perm (8!), UD edge perm (8!), slice edge perm (4!).
function encodeCornerPerm(cp: number[]): number {
  return encodePerm(cp);
}
function encodeUDEdgePerm(ep: number[]): number {
  return encodePerm(ep.slice(0, 8));
}
function encodeSlicePerm(ep: number[]): number {
  return encodePerm(ep.slice(8, 12).map((v) => v - 8));
}

// ---------------------------------------------------------------------------
// Coordinate move tables + BFS pruning tables (built once, lazily)
// ---------------------------------------------------------------------------

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CPERM = 40320;
const N_EPERM = 40320;
const N_SPERM = 24;

// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2
const PHASE2_MOVES: number[] = [
  MOVE_BY_NAME.get("U")!, MOVE_BY_NAME.get("U2")!, MOVE_BY_NAME.get("U'")!,
  MOVE_BY_NAME.get("D")!, MOVE_BY_NAME.get("D2")!, MOVE_BY_NAME.get("D'")!,
  MOVE_BY_NAME.get("R2")!, MOVE_BY_NAME.get("L2")!,
  MOVE_BY_NAME.get("F2")!, MOVE_BY_NAME.get("B2")!,
];

interface Tables {
  twistMove: Uint16Array; // [twist * 18 + move]
  flipMove: Uint16Array; //  [flip * 18 + move]
  sliceMove: Uint16Array; // [slice * 18 + move]
  cpermMove: Uint16Array; // [cperm * 10 + p2move]
  epermMove: Uint16Array; // [eperm * 10 + p2move]
  spermMove: Uint8Array; //  [sperm * 10 + p2move]
  twistSlicePrune: Uint8Array; // [twist * 495 + slice]
  flipSlicePrune: Uint8Array; //  [flip * 495 + slice]
  cpermSpermPrune: Uint8Array; // [cperm * 24 + sperm]
  epermSpermPrune: Uint8Array; // [eperm * 24 + sperm]
}

let TABLES: Tables | null = null;

function buildTables(): Tables {
  const twistMove = new Uint16Array(N_TWIST * 18);
  for (let t = 0; t < N_TWIST; t++) {
    const s = solvedCubie();
    s.co = decodeTwist(t);
    for (let m = 0; m < 18; m++) {
      twistMove[t * 18 + m] = encodeTwist(applyCubieMove(s, m).co);
    }
  }
  const flipMove = new Uint16Array(N_FLIP * 18);
  for (let f = 0; f < N_FLIP; f++) {
    const s = solvedCubie();
    s.eo = decodeFlip(f);
    for (let m = 0; m < 18; m++) {
      flipMove[f * 18 + m] = encodeFlip(applyCubieMove(s, m).eo);
    }
  }
  const sliceMove = new Uint16Array(N_SLICE * 18);
  for (let sl = 0; sl < N_SLICE; sl++) {
    const positions = decodeSlicePositions(sl);
    const s = solvedCubie();
    // Place slice cubies 8..11 at the chosen positions, UD cubies elsewhere.
    const ep = new Array(12).fill(-1);
    positions.forEach((p, j) => (ep[p] = 8 + j));
    let next = 0;
    for (let i = 0; i < 12; i++) if (ep[i] === -1) ep[i] = next++;
    s.ep = ep;
    for (let m = 0; m < 18; m++) {
      sliceMove[sl * 18 + m] = encodeSlice(applyCubieMove(s, m).ep);
    }
  }
  const cpermMove = new Uint16Array(N_CPERM * 10);
  for (let c = 0; c < N_CPERM; c++) {
    const s = solvedCubie();
    s.cp = decodePerm(c, 8);
    PHASE2_MOVES.forEach((m, k) => {
      cpermMove[c * 10 + k] = encodeCornerPerm(applyCubieMove(s, m).cp);
    });
  }
  const epermMove = new Uint16Array(N_EPERM * 10);
  for (let e = 0; e < N_EPERM; e++) {
    const s = solvedCubie();
    const ud = decodePerm(e, 8);
    s.ep = [...ud, 8, 9, 10, 11];
    PHASE2_MOVES.forEach((m, k) => {
      epermMove[e * 10 + k] = encodeUDEdgePerm(applyCubieMove(s, m).ep);
    });
  }
  const spermMove = new Uint8Array(N_SPERM * 10);
  for (let sp = 0; sp < N_SPERM; sp++) {
    const s = solvedCubie();
    const sl = decodePerm(sp, 4).map((v) => v + 8);
    s.ep = [0, 1, 2, 3, 4, 5, 6, 7, ...sl];
    PHASE2_MOVES.forEach((m, k) => {
      spermMove[sp * 10 + k] = encodeSlicePerm(applyCubieMove(s, m).ep);
    });
  }

  // BFS pruning tables. 255 = unvisited.
  const bfs = (
    size: number,
    start: number,
    neighbors: (state: number) => number[],
  ): Uint8Array => {
    const dist = new Uint8Array(size).fill(255);
    dist[start] = 0;
    let frontier = [start];
    let d = 0;
    while (frontier.length > 0) {
      const next: number[] = [];
      for (const st of frontier) {
        for (const nb of neighbors(st)) {
          if (dist[nb] === 255) {
            dist[nb] = d + 1;
            next.push(nb);
          }
        }
      }
      frontier = next;
      d++;
    }
    return dist;
  };

  const twistSlicePrune = bfs(N_TWIST * N_SLICE, 0, (st) => {
    const t = Math.floor(st / N_SLICE);
    const sl = st % N_SLICE;
    const out: number[] = [];
    for (let m = 0; m < 18; m++) {
      out.push(twistMove[t * 18 + m] * N_SLICE + sliceMove[sl * 18 + m]);
    }
    return out;
  });
  const flipSlicePrune = bfs(N_FLIP * N_SLICE, 0, (st) => {
    const f = Math.floor(st / N_SLICE);
    const sl = st % N_SLICE;
    const out: number[] = [];
    for (let m = 0; m < 18; m++) {
      out.push(flipMove[f * 18 + m] * N_SLICE + sliceMove[sl * 18 + m]);
    }
    return out;
  });
  const cpermSpermPrune = bfs(N_CPERM * N_SPERM, 0, (st) => {
    const c = Math.floor(st / N_SPERM);
    const sp = st % N_SPERM;
    const out: number[] = [];
    for (let k = 0; k < 10; k++) {
      out.push(cpermMove[c * 10 + k] * N_SPERM + spermMove[sp * 10 + k]);
    }
    return out;
  });
  const epermSpermPrune = bfs(N_EPERM * N_SPERM, 0, (st) => {
    const e = Math.floor(st / N_SPERM);
    const sp = st % N_SPERM;
    const out: number[] = [];
    for (let k = 0; k < 10; k++) {
      out.push(epermMove[e * 10 + k] * N_SPERM + spermMove[sp * 10 + k]);
    }
    return out;
  });

  return {
    twistMove, flipMove, sliceMove, cpermMove, epermMove, spermMove,
    twistSlicePrune, flipSlicePrune, cpermSpermPrune, epermSpermPrune,
  };
}

function tables(): Tables {
  if (TABLES === null) TABLES = buildTables();
  return TABLES;
}

// Per-depth scratch for dfs2 move ordering (depth <= 32).
const DFS2_ORD_K: Int32Array[] = Array.from({ length: 32 }, () => new Int32Array(10));
const DFS2_ORD_H: Int32Array[] = Array.from({ length: 32 }, () => new Int32Array(10));

// ---------------------------------------------------------------------------
// IDA* searches
// ---------------------------------------------------------------------------

function searchPhase1(
  T: Tables,
  twist: number,
  flip: number,
  slice: number,
): number[] {
  const path: number[] = [];
  const h0 = Math.max(
    T.twistSlicePrune[twist * N_SLICE + slice],
    T.flipSlicePrune[flip * N_SLICE + slice],
  );
  let bound = h0;
  for (;;) {
    const res = dfs1(T, twist, flip, slice, 0, bound, -1, path);
    if (res === -1) return path.slice();
    bound = res;
  }
}

// Returns -1 if found (path holds the solution), else the next bound.
function dfs1(
  T: Tables,
  twist: number,
  flip: number,
  slice: number,
  depth: number,
  bound: number,
  prevAxis: number,
  path: number[],
): number {
  const h = Math.max(
    T.twistSlicePrune[twist * N_SLICE + slice],
    T.flipSlicePrune[flip * N_SLICE + slice],
  );
  const f = depth + h;
  if (f > bound) return f;
  if (twist === 0 && flip === 0 && slice === 0) return -1;
  let minNext = Infinity;
  for (let m = 0; m < 18; m++) {
    if (MOVES[m].axis === prevAxis) continue;
    path.push(m);
    const r = dfs1(
      T,
      T.twistMove[twist * 18 + m],
      T.flipMove[flip * 18 + m],
      T.sliceMove[slice * 18 + m],
      depth + 1,
      bound,
      MOVES[m].axis,
      path,
    );
    if (r === -1) return -1;
    if (r < minNext) minNext = r;
    path.pop();
  }
  return minNext;
}

function searchPhase2(
  T: Tables,
  cperm: number,
  eperm: number,
  sperm: number,
): number[] {
  const path: number[] = [];
  const h0 = Math.max(
    T.cpermSpermPrune[cperm * N_SPERM + sperm],
    T.epermSpermPrune[eperm * N_SPERM + sperm],
  );
  let bound = h0;
  for (;;) {
    const res = dfs2(T, cperm, eperm, sperm, 0, bound, -1, path, null);
    if (res === -1) return path.slice();
    bound = res;
  }
}

// Phase 2 with a hard depth cap and a shared node budget: returns an
// optimal solution of length <= maxDepth (IDA* bound progression), or
// null when none fits / budget ends. Only improvements over the
// incumbent total are ever needed, so the cap keeps each candidate
// cheap and lets many phase-1 solutions be tried.
function searchPhase2Bounded(
  T: Tables,
  cperm: number,
  eperm: number,
  sperm: number,
  maxDepth: number,
  budget: { left: number },
): number[] | null {
  const path: number[] = [];
  const h0 = Math.max(
    T.cpermSpermPrune[cperm * N_SPERM + sperm],
    T.epermSpermPrune[eperm * N_SPERM + sperm],
  );
  if (h0 > maxDepth) return null;
  // Phase 2 never needs more than ~20 moves; cap the (possibly
  // infinite) first-candidate bound so the search stays bounded.
  const cap = Math.min(maxDepth, 24);
  let bound = h0;
  while (bound <= cap) {
    const res = dfs2(T, cperm, eperm, sperm, 0, bound, -1, path, budget);
    if (res === -1) return path.slice();
    if (res === -2) return null; // budget exhausted
    bound = res;
  }
  return null;
}

// Returns -1 if found (path holds the solution), -2 if the node budget
// ran out, else the next bound.
function dfs2(
  T: Tables,
  cperm: number,
  eperm: number,
  sperm: number,
  depth: number,
  bound: number,
  prevAxis: number,
  path: number[],
  budget: { left: number } | null,
): number {
  if (budget !== null && budget.left-- <= 0) return -2;
  const h = Math.max(
    T.cpermSpermPrune[cperm * N_SPERM + sperm],
    T.epermSpermPrune[eperm * N_SPERM + sperm],
  );
  const f = depth + h;
  if (f > bound) return f;
  if (cperm === 0 && eperm === 0 && sperm === 0) return -1;
  // Order moves by child heuristic (ascending): solutions surface far
  // earlier in the search tree, so each candidate costs fewer nodes.
  // Per-depth scratch arrays avoid allocation in the hot loop.
  const ordK = DFS2_ORD_K[depth];
  const ordH = DFS2_ORD_H[depth];
  let ordN = 0;
  let minNext = Infinity;
  for (let k = 0; k < 10; k++) {
    const m = PHASE2_MOVES[k];
    if (MOVES[m].axis === prevAxis) continue;
    const nc = T.cpermMove[cperm * 10 + k];
    const ne = T.epermMove[eperm * 10 + k];
    const ns = T.spermMove[sperm * 10 + k];
    const ch = Math.max(
      T.cpermSpermPrune[nc * N_SPERM + ns],
      T.epermSpermPrune[ne * N_SPERM + ns],
    );
    if (depth + 1 + ch <= bound) {
      ordK[ordN] = k;
      ordH[ordN] = ch;
      ordN++;
    } else if (depth + 1 + ch < minNext) minNext = depth + 1 + ch;
  }
  // Insertion sort by child heuristic (at most 10 entries).
  for (let i = 1; i < ordN; i++) {
    const kk = ordK[i];
    const hh = ordH[i];
    let j = i - 1;
    while (j >= 0 && ordH[j] > hh) {
      ordK[j + 1] = ordK[j];
      ordH[j + 1] = ordH[j];
      j--;
    }
    ordK[j + 1] = kk;
    ordH[j + 1] = hh;
  }
  for (let oi = 0; oi < ordN; oi++) {
    const k = ordK[oi];
    const m = PHASE2_MOVES[k];
    path.push(m);
    const r = dfs2(
      T,
      T.cpermMove[cperm * 10 + k],
      T.epermMove[eperm * 10 + k],
      T.spermMove[sperm * 10 + k],
      depth + 1,
      bound,
      MOVES[m].axis,
      path,
      budget,
    );
    if (r === -1) return -1;
    if (r === -2) return -2;
    if (r < minNext) minNext = r;
    path.pop();
  }
  return minNext;
}

// Merge consecutive moves on the same face (e.g. U U -> U2, U U' -> nothing).
function simplify(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const last = out[out.length - 1];
    if (last !== undefined && MOVES[last].face === MOVES[m].face) {
      const power = (MOVES[last].power + MOVES[m].power) % 4;
      out.pop();
      if (power !== 0) {
        out.push(MOVE_BY_NAME.get(MOVES[m].face + (power === 2 ? "2" : power === 3 ? "'" : ""))!);
      }
    } else {
      out.push(m);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Public solver API
// ---------------------------------------------------------------------------

export function parseScramble(text: string): number[] {
  const moves: number[] = [];
  for (const tok of text.trim().split(/\s+/)) {
    if (tok === "") continue;
    const mi = MOVE_BY_NAME.get(tok);
    if (mi === undefined) throw new Error("unknown move token: " + tok);
    moves.push(mi);
  }
  return moves;
}

// Enumerate phase-1 solutions of length <= maxDepth, calling `visit`
// on each. Deterministic work budget: stops after `budget` node visits.
function collectPhase1(
  T: Tables,
  twist: number,
  flip: number,
  slice: number,
  maxDepth: number,
  budget: { left: number },
  visit: (p1: number[]) => void,
  halt?: { stop: boolean },
  moveOrder?: number[],
): void {
  const path: number[] = [];
  const dfs = (tw: number, fl: number, sl: number, depth: number, prevAxis: number): void => {
    if (halt?.stop) return;
    if (budget.left-- <= 0) return;
    const h = Math.max(
      T.twistSlicePrune[tw * N_SLICE + sl],
      T.flipSlicePrune[fl * N_SLICE + sl],
    );
    if (depth + h > maxDepth) return;
    if (tw === 0 && fl === 0 && sl === 0) {
      visit(path.slice());
      return;
    }
    if (depth === maxDepth) return;
    for (let oi = 0; oi < 18; oi++) {
      const m = moveOrder !== undefined ? moveOrder[oi] : oi;
      if (MOVES[m].axis === prevAxis) continue;
      path.push(m);
      dfs(
        T.twistMove[tw * 18 + m],
        T.flipMove[fl * 18 + m],
        T.sliceMove[sl * 18 + m],
        depth + 1,
        MOVES[m].axis,
      );
      path.pop();
      if (budget.left <= 0 || halt?.stop) return;
    }
  };
  dfs(twist, flip, slice, 0, -1);
}

// The inverse cube state: applying it after `state` (or before) is solved.
function inverseState(s: CubieState): CubieState {
  const out = solvedCubie();
  for (let i = 0; i < 8; i++) {
    out.cp[s.cp[i]] = i;
    out.co[s.cp[i]] = (3 - s.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    out.ep[s.ep[i]] = i;
    out.eo[s.ep[i]] = (2 - s.eo[i]) % 2;
  }
  return out;
}

function invertMoves(moves: number[]): number[] {
  return moves
    .slice()
    .reverse()
    .map((m) => {
      const mv = MOVES[m];
      const power = (4 - mv.power) % 4;
      return MOVE_BY_NAME.get(mv.face + (power === 2 ? "2" : power === 3 ? "'" : ""))!;
    });
}

// Solve one orientation under a shared deterministic node budget
// (phase-1 enumeration + phase-2 searches both draw from it).
function solveOrientation(
  T: Tables,
  state: CubieState,
  budget: { left: number },
  incumbent: number,
): number[] | null {
  const twist = encodeTwist(state.co);
  const flip = encodeFlip(state.eo);
  const slice = encodeSlice(state.ep);
  const h0 = Math.max(
    T.twistSlicePrune[twist * N_SLICE + slice],
    T.flipSlicePrune[flip * N_SLICE + slice],
  );
  let best: number[] | null = null;
  let bestLen = incumbent;
  // Static move order from the root's child heuristics: enumeration
  // reaches promising subtrees (and their phase-1 solutions) earlier
  // within the node budget, at no per-node cost.
  const moveOrder = Array.from({ length: 18 }, (_, m) => m).sort((a, b) => {
    const ha = Math.max(
      T.twistSlicePrune[T.twistMove[twist * 18 + a] * N_SLICE + T.sliceMove[slice * 18 + a]],
      T.flipSlicePrune[T.flipMove[flip * 18 + a] * N_SLICE + T.sliceMove[slice * 18 + a]],
    );
    const hb = Math.max(
      T.twistSlicePrune[T.twistMove[twist * 18 + b] * N_SLICE + T.sliceMove[slice * 18 + b]],
      T.flipSlicePrune[T.flipMove[flip * 18 + b] * N_SLICE + T.sliceMove[slice * 18 + b]],
    );
    return ha - hb;
  });
  // Try phase-1 depths from the lower bound upward; for each phase-1
  // solution, search phase 2 only for totals beating the incumbent.
  // A longer phase 1 often leaves a much shorter phase 2.
  for (let d1 = h0; d1 <= h0 + 10; d1++) {
    if (d1 >= bestLen) break;
    const halt = { stop: false };
    collectPhase1(T, twist, flip, slice, d1, budget, (p1) => {
      if (p1.length !== d1 && best !== null) return; // shorter depths already done
      const mid = applyMovesFast(state, p1);
      const cperm = encodeCornerPerm(mid.cp);
      const eperm = encodeUDEdgePerm(mid.ep);
      const sperm = encodeSlicePerm(mid.ep);
      const lb2 = Math.max(
        T.cpermSpermPrune[cperm * N_SPERM + sperm],
        T.epermSpermPrune[eperm * N_SPERM + sperm],
      );
      if (p1.length + lb2 >= bestLen) return;
      const p2 = searchPhase2Bounded(T, cperm, eperm, sperm, bestLen - p1.length - 1, budget);
      if (p2 === null) return;
      const total = simplify([...p1, ...p2]);
      if (total.length < bestLen) {
        best = total;
        bestLen = total.length;
      }
    }, halt, moveOrder);
    if (budget.left <= 0) break;
  }
  return best;
}

export function solveState(state: CubieState): number[] {
  const T = tables();
  if (isSolved(state)) return [];
  // Deterministic work budgets per cube, split across the cube and
  // its inverse (the inverse often admits a shorter two-phase split).
  // Calibrated so 10 cubes finish well inside the 60 s wall.
  const budget = { left: 33_000_000 };
  let best = solveOrientation(T, state, budget, Infinity);
  if (best === null) {
    // Budget ran out before any candidate finished: fall back to the
    // plain optimal phase-1 + phase-2 search (always terminates).
    const twist = encodeTwist(state.co);
    const flip = encodeFlip(state.eo);
    const slice = encodeSlice(state.ep);
    const p1 = searchPhase1(T, twist, flip, slice);
    const mid = applyMoves(state, p1);
    const p2 = searchPhase2(T, encodeCornerPerm(mid.cp), encodeUDEdgePerm(mid.ep), encodeSlicePerm(mid.ep));
    best = simplify([...p1, ...p2]);
  }
  const invBudget = { left: 27_000_000 };
  const invBest = solveOrientation(T, inverseState(state), invBudget, best.length);
  if (invBest !== null) {
    const total = simplify(invertMoves(invBest));
    if (total.length < best.length) best = total;
  }
  const solution: number[] = best;
  // Internal correctness check: never return a non-solving sequence.
  if (!isSolved(applyMoves(state, solution))) {
    throw new Error("internal error: solution does not solve the cube");
  }
  return solution;
}

export function solveScramble(scramble: string): string {
  const state = applyMoves(solvedCubie(), parseScramble(scramble));
  return solveState(state).map((m) => MOVES[m].name).join(" ");
}

// ---------------------------------------------------------------------------
// Facelet string -> geometric state (Kociemba order U, R, F, D, L, B;
// each face read row by row from outside, U up for the side faces,
// F at the bottom of U's picture and at the top of D's)
// ---------------------------------------------------------------------------

const FACELET_FACES = ["U", "R", "F", "D", "L", "B"] as const;
// World direction of each face's outward normal (x=R, y=U, z=F).
const FACE_DIR: Record<string, Vec> = {
  U: [0, 1, 0], D: [0, -1, 0], R: [1, 0, 0], L: [-1, 0, 0], F: [0, 0, 1], B: [0, 0, -1],
};
const DIR_FACE = new Map<string, string>(
  Object.entries(FACE_DIR).map(([f, d]) => [d.join(","), f]),
);

function faceletIndex(pos: Vec, dir: Vec): number {
  const face = DIR_FACE.get(dir.join(","))!;
  const fi = FACELET_FACES.indexOf(face as (typeof FACELET_FACES)[number]);
  let r = 0, c = 0;
  if (face === "U") { r = pos[2] + 1; c = pos[0] + 1; }
  else if (face === "D") { r = 1 - pos[2]; c = pos[0] + 1; }
  else if (face === "F") { r = 1 - pos[1]; c = pos[0] + 1; }
  else if (face === "B") { r = 1 - pos[1]; c = 1 - pos[0]; }
  else if (face === "R") { r = 1 - pos[1]; c = 1 - pos[2]; }
  else { r = 1 - pos[1]; c = pos[2] + 1; } // L
  return fi * 9 + r * 3 + c;
}

// Sticker colour of cubie `home` on its local axis `a` (solved cube).
function homeColor(home: Vec, a: number): string {
  const d: Vec = [0, 0, 0];
  d[a] = Math.sign(home[a]);
  return DIR_FACE.get(d.join(","))!;
}

function geoFromFacelets(facelets: string, positions: Vec[]): GeoCubie[] {
  return positions.map((pos) => {
    const dirs: Vec[] = [];
    for (let a = 0; a < 3; a++) {
      if (pos[a] !== 0) { const d: Vec = [0, 0, 0]; d[a] = Math.sign(pos[a]); dirs.push(d); }
    }
    const seen = dirs.map((d) => facelets[faceletIndex(pos, d)]);
    const homeIdx = positions.findIndex((h) => {
      const cols: string[] = [];
      for (let a = 0; a < 3; a++) if (h[a] !== 0) cols.push(homeColor(h, a));
      return cols.sort().join("") === [...seen].sort().join("");
    });
    if (homeIdx < 0) throw new Error("facelet string names no cubie at " + pos);
    const home = positions[homeIdx];
    const img: [Vec, Vec, Vec] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let a = 0; a < 3; a++) {
      if (home[a] === 0) continue;
      const want = homeColor(home, a);
      const w = dirs[seen.indexOf(want)];
      img[a] = scaleVec(w, Math.sign(home[a]));
    }
    return { cubie: homeIdx, pos: [...pos] as Vec, img };
  });
}

export function solveFacelets(facelets: string): string {
  const s = facelets.trim();
  if (s.length !== 54) throw new Error("cube.txt must hold 54 facelets, got " + s.length);
  const geo: GeoState = {
    corners: geoFromFacelets(s, CORNER_POS),
    edges: geoFromFacelets(s, EDGE_POS),
  };
  return solveState(geoToCubie(geo)).map((m) => MOVES[m].name).join(" ");
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function readInput(): string {
  const file = process.argv[2];
  if (file) return readFileSync(file, "utf8");
  return readFileSync(0, "utf8"); // stdin
}

function runGrader(): boolean {
  const inDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  if (!existsSync(inDir)) return false;
  const ids = readdirSync(inDir).sort()
    .filter((id) => existsSync(join(inDir, id, "cube.txt")));
  if (ids.length === 0) return false;
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  for (const id of ids) {
    const facelets = readFileSync(join(inDir, id, "cube.txt"), "utf8");
    const solution = solveFacelets(facelets);
    mkdirSync(join(outDir, id), { recursive: true });
    writeFileSync(join(outDir, id, "solution.txt"), solution + "\n");
  }
  return true;
}

function main(): void {
  if (runGrader()) return;
  const raw = readInput();
  let scrambles: string[] = [];
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
      throw new Error("JSON input must be an array of scramble strings");
    }
    scrambles = parsed as string[];
  } else {
    scrambles = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  }
  const out = scrambles.map((s) => solveScramble(s));
  process.stdout.write(out.join("\n") + (out.length > 0 ? "\n" : ""));
}

const invokedAsScript =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("main.ts") || process.argv[1].endsWith("main.mjs"));
if (invokedAsScript) main();

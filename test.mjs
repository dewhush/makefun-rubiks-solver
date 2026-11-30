// Independent verification for main.ts.
// The cube here is modelled as 54 stickers in 3D (position + normal),
// completely separate from the solver's cubie model. Move conventions are
// pinned to real Singmaster notation with two known algorithms:
//   * T-perm swaps URF<->UBR corners and UR<->UL edges, nothing else.
//   * The standard superflip sequence flips every edge in place.
// Then >=20 random scrambles are solved by running `node main.ts` as a
// subprocess, and scramble+solution must return the sticker cube to solved.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));

// --- sticker cube -----------------------------------------------------------

function rot(v, axis, quarters) {
  let [x, y, z] = v;
  const q = ((quarters % 4) + 4) % 4;
  for (let i = 0; i < q; i++) {
    if (axis === 0) { const t = y; y = -z; z = t; }
    else if (axis === 1) { const t = z; z = -x; x = t; }
    else { const t = x; x = -y; y = t; }
  }
  return [x, y, z];
}

const FACE_OF_NORMAL = (n) =>
  n[1] === 1 ? "U" : n[1] === -1 ? "D" : n[0] === 1 ? "R" :
  n[0] === -1 ? "L" : n[2] === 1 ? "F" : "B";

function solvedStickers() {
  const stickers = [];
  const normals = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
  for (const n of normals) {
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        const pos = [0, 0, 0];
        const axis = n[0] !== 0 ? 0 : n[1] !== 0 ? 1 : 2;
        pos[axis] = n[axis];
        const others = [0, 1, 2].filter((i) => i !== axis);
        pos[others[0]] = a;
        pos[others[1]] = b;
        stickers.push({ pos, normal: [...n], color: FACE_OF_NORMAL(n) });
      }
    }
  }
  return stickers;
}

const MOVE_DEF = {
  U: { axis: 1, layer: 1, cw: 3 }, D: { axis: 1, layer: -1, cw: 1 },
  R: { axis: 0, layer: 1, cw: 3 }, L: { axis: 0, layer: -1, cw: 1 },
  F: { axis: 2, layer: 1, cw: 3 }, B: { axis: 2, layer: -1, cw: 1 },
};

function applyToken(stickers, tok) {
  const face = tok[0];
  const power = tok.endsWith("2") ? 2 : tok.endsWith("'") ? 3 : 1;
  const def = MOVE_DEF[face];
  const q = (def.cw * power) % 4;
  return stickers.map((s) =>
    s.pos[def.axis] === def.layer
      ? { pos: rot(s.pos, def.axis, q), normal: rot(s.normal, def.axis, q), color: s.color }
      : s,
  );
}

function applySeq(stickers, seq) {
  let cur = stickers;
  for (const tok of seq.trim().split(/\s+/).filter(Boolean)) cur = applyToken(cur, tok);
  return cur;
}

function isSolvedStickers(stickers) {
  return stickers.every((s) => s.color === FACE_OF_NORMAL(s.normal));
}

// Identify the cubie at a position by the set of its sticker colors.
function cubieColorsAt(stickers, pos) {
  return stickers
    .filter((s) => s.pos[0] === pos[0] && s.pos[1] === pos[1] && s.pos[2] === pos[2])
    .map((s) => s.color)
    .sort()
    .join("");
}

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}

// --- convention checks ------------------------------------------------------

const T_PERM = "R U R' U' R' F R2 U' R' U' R U R' F'";
{
  const after = applySeq(solvedStickers(), T_PERM);
  // URF (1,1,1) should now hold the UBR cubie (colors U,B,R); UBR holds URF.
  assert(cubieColorsAt(after, [1, 1, 1]) === "BRU", "T-perm: URF position holds UBR cubie");
  assert(cubieColorsAt(after, [1, 1, -1]) === "FRU", "T-perm: UBR position holds URF cubie");
  // UR (1,1,0) holds UL cubie (L,U); UL (-1,1,0) holds UR cubie (R,U).
  assert(cubieColorsAt(after, [1, 1, 0]) === "LU", "T-perm: UR position holds UL cubie");
  assert(cubieColorsAt(after, [-1, 1, 0]) === "RU", "T-perm: UL position holds UR cubie");
  // Every other cubie is home: check a sample of positions.
  assert(cubieColorsAt(after, [-1, 1, 1]) === "FLU", "T-perm: UFL untouched");
  assert(cubieColorsAt(after, [0, 1, 1]) === "FU", "T-perm: UF untouched");
  assert(cubieColorsAt(after, [1, -1, 1]) === "DFR", "T-perm: DFR untouched");
  console.log("convention check: T-perm OK");
}

const SUPERFLIP = "U R2 F B R B2 R U2 L B2 R U' D' R2 F R' L B2 U2 F2";
{
  const after = applySeq(solvedStickers(), SUPERFLIP);
  // Corners all solved, every edge home but flipped: no edge sticker shows
  // its face color on the U/D faces, and edge cubies are at home positions.
  for (const s of after) {
    const isCornerSticker =
      s.pos.filter((v) => v !== 0).length === 3;
    if (isCornerSticker) {
      assert(s.color === FACE_OF_NORMAL(s.normal), "superflip: corners solved");
    }
  }
  const edgeHomes = [
    [[1,1,0],"RU"],[[0,1,1],"FU"],[[-1,1,0],"LU"],[[0,1,-1],"BU"],
    [[1,-1,0],"DR"],[[0,-1,1],"DF"],[[-1,-1,0],"DL"],[[0,-1,-1],"BD"],
    [[1,0,1],"FR"],[[-1,0,1],"FL"],[[-1,0,-1],"BL"],[[1,0,-1],"BR"],
  ];
  for (const [pos, colors] of edgeHomes) {
    assert(cubieColorsAt(after, pos) === colors, `superflip: edge at ${pos} is home`);
    // Flipped: the sticker facing the "primary" direction is NOT the home color.
    const st = after.filter(
      (s) => s.pos[0] === pos[0] && s.pos[1] === pos[1] && s.pos[2] === pos[2],
    );
    const wrong = st.every((s) => s.color !== FACE_OF_NORMAL(s.normal));
    assert(wrong, `superflip: edge at ${pos} is flipped`);
  }
  console.log("convention check: superflip OK");
}

// --- random scramble solving ------------------------------------------------

function randomScramble(rand) {
  const faces = ["U", "D", "R", "L", "F", "B"];
  const suffix = ["", "'", "2"];
  const moves = [];
  let prevFace = "";
  for (let i = 0; i < 25; i++) {
    let f;
    do { f = faces[Math.floor(rand() * 6)]; } while (f === prevFace);
    prevFace = f;
    moves.push(f + suffix[Math.floor(rand() * 3)]);
  }
  return moves.join(" ");
}

// Deterministic PRNG (mulberry32) so the test is reproducible.
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const N = 30;
const rand = mulberry32(20261130);
const scrambles = Array.from({ length: N }, () => randomScramble(rand));

const t0 = Date.now();
const run = spawnSync("node", [join(HERE, "main.ts")], {
  input: scrambles.join("\n") + "\n",
  encoding: "utf8",
  timeout: 600_000,
});
const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
assert(run.status === 0, "solver exited nonzero: " + run.stderr);
const solutions = run.stdout.trim().split("\n");
assert(solutions.length === N, `expected ${N} solutions, got ${solutions.length}`);

let totalLen = 0;
let maxLen = 0;
for (let i = 0; i < N; i++) {
  const after = applySeq(applySeq(solvedStickers(), scrambles[i]), solutions[i]);
  assert(isSolvedStickers(after), `scramble ${i} not solved by solution: ${solutions[i]}`);
  const len = solutions[i].trim() === "" ? 0 : solutions[i].trim().split(/\s+/).length;
  totalLen += len;
  maxLen = Math.max(maxLen, len);
}
console.log(`random scrambles: ${N}/${N} solved correctly`);
console.log(`solution length (HTM): mean ${(totalLen / N).toFixed(2)}, max ${maxLen}`);
console.log(`solver wall time for ${N} scrambles (incl. table build): ${elapsed}s`);
console.log("ALL RUBIKS TESTS PASSED");

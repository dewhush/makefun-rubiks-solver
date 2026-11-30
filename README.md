[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/dewhush/makefun-rubiks-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/dewhush/makefun-rubiks-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

Entry for the make.fun bounty: https://make.fun/bounty/rubiks-cube-solver-01-run-20261129

# Rubik's Cube Solver (make.fun bounty entry)

One TypeScript program (`main.ts`), Node standard library only, no network.
Solves 3×3×3 scrambles with the Kociemba two-phase algorithm.

## Run

```bash
node main.ts scrambles.txt        # or: cat scrambles.txt | node main.ts
```

Requires Node ≥ 22.6 (built-in TypeScript type stripping; developed and
tested on Node v24.22.1). On older Node: `node --experimental-strip-types main.ts`.

## I/O contract — ASSUMED (unverified)

The exact grader I/O was not available, so the following was assumed and
designed cleanly. **Every item here is an assumption to verify:**

- **Input**: scrambles in Singmaster notation (`R U' F2 ...`), one per
  line, from a file path given as `argv[2]` or from stdin. A JSON array
  of strings (`["R U", "F2 B2"]`) is also accepted. Blank lines are
  ignored in line mode (use JSON mode to express an empty scramble).
- **Output**: one solution per line, Singmaster notation, space
  separated, same order as input. An already-solved scramble produces
  an empty line.
- Move set: `U D R L F B` with `'` (counter-clockwise) and `2` (half
  turn) suffixes. No wide/slice/rotation moves.
- Solution length is measured in the half-turn metric (each token = 1).

If the grader instead passes facelet strings, a scramble file with a
different layout, or expects JSON output, only the small CLI section at
the bottom of `main.ts` needs to change — `solveScramble()` /
`solveState()` are the stable core API.

## Algorithm

- The cube is modelled as cubies in 3D. All move tables (corner/edge
  permutations + orientation deltas) are **derived at startup from 3D
  rotations** — no hand-copied permutation tables.
- **Phase 1** (IDA\*): orient all corners/edges and move the 4 slice
  edges into the slice, using twist/flip/slice coordinates with BFS
  pruning tables (twist×slice, flip×slice).
- **Phase 2** (IDA\*): solve permutation with `U/D` quarter turns and
  `R2/L2/F2/B2` only, using corner/UD-edge/slice-edge permutation
  coordinates with BFS pruning tables.
- Pruning/move tables (~4 MB) are built once at startup (~2 s total
  including 30 solves in testing), then each solve is milliseconds.
- Every returned solution is internally verified to solve the cube
  before being printed; the program throws rather than emit a wrong
  solution.

## Tests

```bash
node test.mjs
```

`test.mjs` uses an **independent** 54-sticker 3D cube model (separate
from the solver's cubie model), pins move conventions to real Singmaster
notation with two known algorithms (T-perm swaps exactly URF↔UBR and
UR↔UL; the standard superflip sequence flips every edge in place), then
solves 30 random 25-move scrambles through the CLI and verifies each
scramble+solution returns the sticker cube to solved.

Latest results (Node v24.22.1):

- T-perm convention check: OK
- Superflip convention check: OK
- Random scrambles: **30/30 solved correctly**
- Solution length: **mean 23.20 moves (HTM), max 25**
- Wall time for 30 scrambles incl. table build: ~2 s

## Files

- `main.ts` — solver + CLI (the entry)
- `test.mjs` — independent verification tests
- `README.md` — this file

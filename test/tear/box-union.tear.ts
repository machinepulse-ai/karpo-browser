/**
 * BoxUnion as a tear model test: the union of boxes must hold exactly the boxes
 * its boxes cover. The oracle is a unit-cell model, which is exact for integer
 * boxes and says nothing about how the union is stored.
 *
 * Actions add a box or ask whether a box is held; each query's answer is
 * compared with the oracle in `reply`.
 */

import { expect, g, generated, host, test } from "@anomaly/tear/mbt";
import { BoxUnion, type Rect } from "../../src/reading/geometry.ts";

type Act = { op: "add"; rect: Rect } | { op: "query"; rect: Rect };
type Reply = { op: "add" } | { op: "query"; held: boolean };
interface Ref {
  boxes: Rect[];
}

/** The boxes the model draws: anywhere around the union, small enough to overlap often. */
const COORD_MIN = -4;
const COORD_MAX = 10;
const SIDE_MIN = 1;
const SIDE_MAX = 6;
/** The area the union is built over; the model's boxes all lie inside it. */
const AREA: Rect = { x: -8, y: -8, w: 32, h: 32 };
/** The longest sequence one trial takes, and how often an add is offered over a query. */
const MAX_STEPS = 24;
const ADD_WEIGHT = 3;
const QUERY_WEIGHT = 2;

const rectGen = g.object({
  x: g.int(COORD_MIN, COORD_MAX),
  y: g.int(COORD_MIN, COORD_MAX),
  w: g.int(SIDE_MIN, SIDE_MAX),
  h: g.int(SIDE_MIN, SIDE_MAX),
});

/** Whether every unit cell of `r` is covered by one of `boxes`: the contract, by brute force. */
function cellsHold(boxes: Rect[], r: Rect): boolean {
  if (r.w <= 0 || r.h <= 0) return false;
  for (let x = r.x; x < r.x + r.w; x += 1) {
    for (let y = r.y; y < r.y + r.h; y += 1) {
      if (!boxes.some((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)) return false;
    }
  }
  return true;
}

const union = host<BoxUnion, Act, Reply, Record<string, never>>({
  open: () => new BoxUnion({ ...AREA }),
  act(u, a) {
    if (a.op === "add") {
      u.add(a.rect);
      return { op: "add" };
    }
    return { op: "query", held: u.holds(a.rect) };
  },
  observe: () => ({}),
});

export default test<Act, Ref, { union: typeof union }>({
  id: "box-union",
  description: "a box union holds exactly what its boxes cover",
  maxSteps: MAX_STEPS,
  hosts: { union },

  state: () => ({ boxes: [] }),

  choices: () => [
    generated("add", g.object({ op: g.constant("add"), rect: rectGen }), ADD_WEIGHT),
    generated("query", g.object({ op: g.constant("query"), rect: rectGen }), QUERY_WEIGHT),
  ],

  act(w, a) {
    if (a.op === "add") w.state.boxes.push(a.rect);
    w.hosts.union.send(a);
  },

  reply(w, sent, reply) {
    const r = reply as Reply;
    if (r.op !== "query") return;
    const rect = (sent.action as Act).rect;
    expect(r.held, "holds").toEqual(cellsHold(w.state.boxes, rect));
  },
});

/**
 * History as tear properties: the run's history is a fold over readings and
 * actions, so a model of what it must remember is replayed beside it on
 * arbitrary tapes, and the two are compared -
 *
 * - actions_without_change_in_a_row: the trailing run of actions whose reading
 *   did not change the page state;
 * - page_state_seen: how often the state was read;
 * - actions: how often each action was taken, and how often it changed the page;
 * - pages: each address, with the visits that came to it;
 * - marks: an element is marked exactly when it was tried in that state, and
 *   the state was read twice at least;
 * - latest: never more actions than asked for.
 */

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { describe, expect } from "vitest";
import * as actions from "../../src/contracts/actions.ts";
import { Texts } from "../../src/contracts/texts.ts";
import { shortUrl, stateOf } from "../../src/reading/state.ts";
import type { Element, PageTree, TreeLine } from "../../src/reading/tree.ts";
import { Keep } from "../../src/reading/tree.ts";
import { elementWords, SHORT_NAME_CHARS } from "../../src/reading/write.ts";
import type { Taken } from "../../src/run/history.ts";
import { History, label, takenOn, takenOnPage } from "../../src/run/history.ts";
import type { Reading } from "../../src/run/page.ts";

const texts = new Texts({
  "effect.no_change": "the page did not change",
  "page.tried": "tried here {{n}} times: {{result}}",
  "effect.more_appeared": "{{n}} appeared in all",
  "effect.more_removed": "{{n}} went away in all",
});

function element(number: number, role: string, name: string, value?: string): Element {
  return {
    number,
    binding: { session: "", target: "", backendNodeId: number },
    role,
    axRole: role,
    axName: name,
    name,
    states: [],
    value,
    secretLength: undefined,
    href: undefined,
    clickable: false,
    pointer: false,
    words: false,
    disabled: false,
    kind: value === undefined ? { kind: "click" } : { kind: "input", readonly: false },
    keep: Keep.Clickable,
    part: "viewport",
    rect: { x: 0, y: 0, w: 10, h: 10 },
  };
}

/** A page at `url` of elements, lines of text after them. */
function page(url: string, elements: Element[], texts: string[] = []): PageTree {
  const line = (of: TreeLine["line"]): TreeLine => ({ line: of, depth: 0, part: "viewport", parent: undefined });
  return {
    url,
    title: "",
    scroll: { top: 0, maxTop: 2400 },
    viewport: { x: 0, y: 0, w: 1280, h: 720 },
    elements,
    lines: [
      ...elements.map((_, index) => line({ kind: "element", element: index })),
      ...texts.map((text) => line({ kind: "text", text })),
    ],
    changing: new Set(),
  };
}

function reading(tree: PageTree): Reading {
  const state = stateOf(tree);
  return { tree, state, steady: state };
}

const results = reading(
  page("https://site.test/results", [element(2, "link", "Trail runner"), element(3, "link", "Road racer")]),
);
const trail = reading(page("https://site.test/trail", [element(9, "button", "Add to cart")], ["Trail runner $40"]));
const road = reading(page("https://site.test/road", [element(9, "button", "Add to cart")], ["Road racer $41"]));
const checkout = reading(
  page("https://site.test/checkout", [element(4, "textbox", "Email"), element(5, "button", "Pay")]),
);
const universe = [results, trail, road, checkout];

/** What the history must remember, folded independently of it. */
interface Model {
  seen: Map<string, number>;
  tried: Set<string>;
  counts: Map<string, { times: number; changedPage: number }>;
  unchanged: number;
  pages: Map<string, number>;
  lastPage: string | undefined;
  actions: number;
}

function fold(tape: readonly Move[]): Model {
  const model: Model = {
    seen: new Map(),
    tried: new Set(),
    counts: new Map(),
    unchanged: 0,
    pages: new Map(),
    lastPage: undefined,
    actions: 0,
  };
  const read = (r: Reading) => {
    model.seen.set(r.state, (model.seen.get(r.state) ?? 0) + 1);
    const url = shortUrl(r.tree.url);
    if (model.lastPage !== url) {
      model.pages.set(url, (model.pages.get(url) ?? 0) + 1);
      model.lastPage = url;
    }
  };
  read(results);
  let before = results;
  for (const step of tape) {
    const taken = take(step, before);
    const after = universe[step.to]!;
    const changed = before.state !== after.state;
    model.unchanged = changed ? 0 : model.unchanged + 1;
    if (taken.target) model.tried.add(`${before.state} ${taken.target.words}`);
    const name = label(taken);
    const count = model.counts.get(name) ?? { times: 0, changedPage: 0 };
    model.counts.set(name, { times: count.times + 1, changedPage: count.changedPage + (changed ? 1 : 0) });
    model.actions += 1;
    read(after);
    before = after;
  }
  return model;
}

/** A step of a tape: what is taken, and the page read after it. */
const move = gen.record({
  op: gen.constantFrom("click", "fill", "wait", "back", "scroll"),
  at: gen.int(0, 2),
  to: gen.int(0, 3),
});
type Move = { op: string; at: number; to: number };

function take(step: Move, before: Reading): Taken {
  const target = before.tree.elements[step.at % before.tree.elements.length]!;
  switch (step.op) {
    case "click":
      return takenOn(actions.CLICK, target);
    case "fill":
      return { ...takenOn(actions.FILL, target), argument: "1", value: "email" };
    case "back":
      return takenOnPage(actions.BACK);
    case "scroll":
      return takenOnPage(actions.SCROLL_DOWN);
    default:
      return takenOnPage(actions.WAIT);
  }
}

/** Run the tape through both the history and the model. */
function replay(tape: readonly Move[]): { history: History; model: Model; last: Reading } {
  const history = new History();
  let before = results;
  history.read(before);
  for (const step of tape) {
    const after = universe[step.to]!;
    history.took(take(step, before), before, after, texts);
    history.read(after);
    before = after;
  }
  return { history, model: fold(tape), last: before };
}

const tapes = gen.array(move, { maxLength: 8 });

describe("the run's history", () => {
  propTest(
    "counts the actions without a change in a row from the end",
    property(tapes, (tape) => {
      const { history, model, last } = replay(tape);
      const summary = history.summary(last, 12.4) as { actions_without_change_in_a_row: number };
      expect(summary.actions_without_change_in_a_row).toBe(model.unchanged);
    }),
  );

  propTest(
    "counts the readings of the state it was read in",
    property(tapes, (tape) => {
      const { history, model, last } = replay(tape);
      const summary = history.summary(last, 0) as { page_state_seen: number };
      expect(summary.page_state_seen).toBe(model.seen.get(last.state) ?? 0);
    }),
  );

  propTest(
    "counts each action taken, and how often it changed the page",
    property(tapes, (tape) => {
      const { history, model, last } = replay(tape);
      const actions = (
        history.summary(last, 0) as { actions: { action: string; times: number; changed_page: number }[] }
      ).actions;
      expect(
        new Map(actions.map((count) => [count.action, { times: count.times, changedPage: count.changed_page }])),
      ).toEqual(model.counts);
    }),
  );

  propTest(
    "counts each address's visits as the tape came to it",
    property(tapes, (tape) => {
      const { history, model, last } = replay(tape);
      const pages = (history.summary(last, 0) as { pages: { url: string; visits: number }[] }).pages;
      expect(new Map(pages.map((each) => [each.url, each.visits]))).toEqual(model.pages);
    }),
  );

  propTest(
    "marks an element exactly when it was tried in the state, read twice at least",
    property(tapes, gen.int(0, 3), (tape, at) => {
      const { history, model } = replay(tape);
      const on = universe[at]!;
      const marks = history.marks(on, texts);
      const seen = model.seen.get(on.state) ?? 0;
      on.tree.elements.forEach((each, index) => {
        const tried = model.tried.has(`${on.state} ${elementWords(each, SHORT_NAME_CHARS)}`);
        expect(marks.has(index)).toBe(seen >= 2 && tried);
      });
      expect(marks.size).toBeLessThanOrEqual(on.tree.elements.length);
    }),
  );

  propTest(
    "lists never more actions than asked for",
    property(tapes, gen.int(0, 6), (tape, max) => {
      const { history, model, last } = replay(tape);
      expect(history.recent(last.tree, max, texts).length).toBe(Math.min(max, model.actions));
      expect(history.labels().length).toBe(model.actions);
    }),
  );
});

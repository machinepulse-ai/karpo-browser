/**
 * settle as tear properties: the waiting logic driven by fake timers and a
 * fake CDP connection, holding the durations its doc promises -
 *
 * - a still page settles quiet once the network stood still exactly
 *   `networkQuietMs` (rounded up to the poll), whatever `quietMs` is;
 * - a document changed now settles quiet exactly `quietMs` after it, once the
 *   network is already quiet;
 * - a page opened settles `document_complete` exactly `OPEN_QUIET_MS` after,
 *   whatever non-data requests are still open;
 * - it waits for the page's own data requested since, its answer's delay then
 *   OPEN_QUIET_MS more;
 * - a document that never stops changing ends at its cap, `cap_document_changing`,
 *   no sooner than the cap and no later than one poll past it.
 */

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { describe, expect, vi } from "vitest";
import { Tab } from "../../src/browser/tab.ts";
import { FakeConnection } from "./fake.ts";

/** The page's target. */
const TARGET = "T";
/** A frame inside it, whose requests a settle does not wait on. */
const INNER_FRAME = "F2";
/** How long a settle waits between reads of the page (tab.ts SETTLE_POLL_MS). */
const POLL_MS = 100;
/** How long the document of a page that opened stays unchanged before it counts (tab.ts OPEN_QUIET_MS). */
const OPEN_QUIET_MS = 500;
/** Long before a settle, when a document that has stood still last changed. */
const LONG_AGO_MS = 60_000;
/** The longest a settle is given: past any duration these properties wait. */
const SETTLE_MS = 8_000;
/** The shorter one a changing page is capped at. */
const SHORT_MS = 1_000;
/** Runs a timer-heavy property is checked over, and fewer where a run drives the clock far. */
const LEAST_RUNS = 20;
const FEW_RUNS = 10;
/** The kinds a settle is timed by (tab.ts). */
const SETTLE = "settle";
const OPEN = "open";

/** Durations a settle counts quiet by, as a caller may give them: kept under DOCUMENT_ONLY_QUIET_MS (800). */
const MIN_RULE_MS = 50;
const MAX_RULE_MS = 400;
/** The least the network's quiet can be, within one poll. */
const MIN_NETWORK_QUIET_MS = 1;
/** How many polls an answer may take, and the most other requests an opened page settles past. */
const MIN_ANSWER_POLLS = 1;
const MAX_ANSWER_POLLS = 10;
const MAX_OTHER_REQUESTS = 3;
/** How often a churning document changes, the churn steps, and the polls given past the cap. */
const CHURN_INTERVAL_MS = 10;
const MIN_CHURN = 1;
const MAX_CHURN = 4;
const EXTRA_POLLS = 2;

const rules = gen.record({
  quietMs: gen.int(MIN_RULE_MS, MAX_RULE_MS),
  networkQuietMs: gen.int(MIN_RULE_MS, MAX_RULE_MS),
});
/** The same, with a network that is quiet within one poll: the document's quiet decides. */
const networkSoon = gen.record({
  quietMs: gen.int(MIN_RULE_MS, MAX_RULE_MS),
  networkQuietMs: gen.int(MIN_NETWORK_QUIET_MS, POLL_MS),
});

/** `ms` rounded up to the settle's poll: when the settle first reads the page past it. */
const polled = (ms: number): number => Math.ceil(ms / POLL_MS) * POLL_MS;

/** Requests of a type that never end. */
function request(browser: FakeConnection, id: string, type: string, frameId = TARGET): void {
  browser.tell("Network.requestWillBeSent", {
    requestId: id,
    type,
    frameId,
    loaderId: "L",
    request: { url: `https://site.test/${id}` },
  });
}

async function attached(): Promise<{ browser: FakeConnection; tab: Tab }> {
  const browser = new FakeConnection();
  const tab = await Tab.attach(browser.connection, TARGET);
  return { browser, tab };
}

/** Fake timers for one trial only: the property runner's own scheduling needs real ones between runs. */
async function underFakeTimers<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
}

/** The clock moved on `until` ms (past the settle's end), then the settle is awaited: its timings. */
async function timed(settle: Promise<unknown>, browser: FakeConnection, kind: string, until: number): Promise<number> {
  await vi.advanceTimersByTimeAsync(until);
  await settle;
  return browser.timings.record().settles[kind]!.ms;
}

describe("settle", () => {
  propTest(
    "settles a still page once the network stood still as long as the rules say",
    { maxRuns: LEAST_RUNS, slowCaseMs: null },
    property(rules, (given) =>
      underFakeTimers(async () => {
        const { browser, tab } = await attached();
        browser.page = { ready: "complete", changedAt: Date.now() - LONG_AGO_MS };
        const ending = tab.settle(SETTLE_MS, SETTLE, given);
        const expected = polled(given.networkQuietMs);
        expect(await timed(ending, browser, SETTLE, expected + POLL_MS)).toBe(expected);
        expect(await ending).toBe("quiet");
      }),
    ),
  );

  propTest(
    "settles a changed document once it stood still as long as the rules say",
    { maxRuns: LEAST_RUNS, slowCaseMs: null },
    property(networkSoon, (given) =>
      underFakeTimers(async () => {
        const { browser, tab } = await attached();
        await vi.advanceTimersByTimeAsync(POLL_MS);
        browser.page = { ready: "complete", changedAt: Date.now() };
        const ending = tab.settle(SETTLE_MS, SETTLE, given);
        const expected = polled(given.quietMs);
        expect(await timed(ending, browser, SETTLE, expected + POLL_MS)).toBe(expected);
        expect(await ending).toBe("quiet");
      }),
    ),
  );

  propTest(
    "settles an opened page once its complete document stood still, whatever else is open",
    { maxRuns: LEAST_RUNS, slowCaseMs: null },
    property(gen.int(0, MAX_OTHER_REQUESTS), (others) =>
      underFakeTimers(async () => {
        const { browser, tab } = await attached();
        browser.page = { ready: "complete", changedAt: Date.now() - LONG_AGO_MS };
        // A poll that never ends keeps the network from ever counting quiet: the document's quiet decides.
        request(browser, "poll", "Fetch");
        for (let at = 0; at < others; at += 1) request(browser, `ad${at}`, "Script", INNER_FRAME);
        // Opened before the settle, or the poll would count as data asked for since.
        await vi.advanceTimersByTimeAsync(POLL_MS);
        const ending = tab.settleOpened(SETTLE_MS, OPEN);
        expect(await timed(ending, browser, OPEN, OPEN_QUIET_MS + POLL_MS)).toBe(OPEN_QUIET_MS);
        expect(await ending).toBe("document_complete");
      }),
    ),
  );

  propTest(
    "waits for the page's own data asked for since, then the quiet",
    { maxRuns: FEW_RUNS, slowCaseMs: null },
    property(
      gen.constantFrom("XHR", "Fetch", "Script"),
      gen.int(MIN_ANSWER_POLLS, MAX_ANSWER_POLLS),
      (type, hundreds) =>
        underFakeTimers(async () => {
          const answerMs = hundreds * POLL_MS;
          const { browser, tab } = await attached();
          browser.page = { ready: "complete", changedAt: Date.now() - LONG_AGO_MS };
          request(browser, "pixel", "Image");
          // The poll opened before the settle, or it would count as data asked for since.
          await vi.advanceTimersByTimeAsync(POLL_MS);
          const ending = tab.settleOpened(SETTLE_MS, OPEN);
          request(browser, "results", type);
          setTimeout(() => {
            browser.tell("Network.loadingFinished", { requestId: "results" });
            browser.page.changedAt = Date.now();
          }, answerMs);
          expect(await timed(ending, browser, OPEN, answerMs + OPEN_QUIET_MS + POLL_MS)).toBe(answerMs + OPEN_QUIET_MS);
          expect(await ending).toBe("document_complete");
        }),
    ),
  );

  propTest(
    "caps a document that never stops changing, no sooner nor much later than told",
    { maxRuns: FEW_RUNS, slowCaseMs: null },
    property(gen.int(MIN_CHURN, MAX_CHURN), (churn) =>
      underFakeTimers(async () => {
        const { browser, tab } = await attached();
        browser.page = { ready: "complete", changedAt: Date.now() - LONG_AGO_MS };
        const changing = setInterval(() => {
          browser.page.changedAt = Date.now();
        }, churn * CHURN_INTERVAL_MS);
        const ending = tab.settle(SHORT_MS, SETTLE);
        await vi.advanceTimersByTimeAsync(SHORT_MS + POLL_MS * EXTRA_POLLS);
        clearInterval(changing);
        const end = await ending;
        const ms = browser.timings.record().settles[SETTLE]!.ms;
        expect(end).toBe("cap_document_changing");
        expect(ms).toBeGreaterThanOrEqual(SHORT_MS);
        expect(ms).toBeLessThanOrEqual(SHORT_MS + POLL_MS);
      }),
    ),
  );
});

// The pickers group hits by `category`, so the list has to arrive newest group
// first — otherwise a heading like "Earlier" can sit above "Today".
import assert from "node:assert/strict"
import test from "node:test"

import { categoryOrder, sortHits } from "../src/search.ts"

const CATEGORIES = ["Today", "Yesterday", "This week", "This month", "Earlier"]

/** A hit with just the fields ordering cares about. */
function hit(sessionID, category, rank) {
  return { sessionID, title: sessionID, when: "", category, snippet: "", at: 0, rank }
}

/** Deterministic shuffle, so a failure is always reproducible. */
function shuffle(items) {
  const copy = [...items]
  let seed = 0x2f6e2b1
  for (let index = copy.length - 1; index > 0; index--) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    const swap = seed % (index + 1)
    ;[copy[index], copy[swap]] = [copy[swap], copy[index]]
  }
  return copy
}

/** Every category represented, several times, with ranks that fight the order. */
function fixtures() {
  const hits = []
  for (const [position, category] of CATEGORIES.entries()) {
    for (const rank of [-9, -3, -1]) {
      // Earlier gets the best ranks, Today the worst: relevance alone would
      // surface "Earlier" on top.
      hits.push(hit(`${category}-${rank}`, category, rank + position * 2))
    }
  }
  return hits
}

test("categoryOrder runs Today → Earlier, unknown last", () => {
  const order = CATEGORIES.map(categoryOrder)
  assert.deepEqual(order, [0, 1, 2, 3, 4])
  assert.equal(categoryOrder("Earlier"), 4)
  assert.equal(categoryOrder("unknown"), categoryOrder("Earlier"))
  assert.ok(categoryOrder("something new") >= order.at(-1))
})

test("sortHits puts Today first and Earlier last", () => {
  const sorted = sortHits(shuffle(fixtures()))
  assert.equal(sorted.at(0).category, "Today")
  assert.equal(sorted.at(-1).category, "Earlier")

  const seen = sorted.map((entry) => categoryOrder(entry.category))
  assert.deepEqual(seen, [...seen].sort((left, right) => left - right))
})

test("sortHits keeps rank order within a category", () => {
  const sorted = sortHits(shuffle(fixtures()))
  for (const category of CATEGORIES) {
    const ranks = sorted.filter((entry) => entry.category === category).map((entry) => entry.rank)
    assert.deepEqual(ranks, [...ranks].sort((left, right) => left - right), `${category} ranks out of order`)
  }
})

test("sortHits does not mutate its input", () => {
  const hits = fixtures()
  const before = hits.map((entry) => entry.sessionID)
  sortHits(hits)
  assert.deepEqual(
    hits.map((entry) => entry.sessionID),
    before,
  )
})

test("sortHits is stable for equal category and rank", () => {
  const first = hit("first", "Today", -1)
  const second = hit("second", "Today", -1)
  assert.deepEqual(
    sortHits([first, second]).map((entry) => entry.sessionID),
    ["first", "second"],
  )
})

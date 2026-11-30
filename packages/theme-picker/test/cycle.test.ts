import { test } from "node:test"
import assert from "node:assert/strict"
import { cycleOrder, normalizeNames, step, SYSTEM_THEME } from "../src/cycle.ts"

test("drops blanks and duplicates, keeps first spelling", () => {
  assert.deepEqual(normalizeNames([" aura ", "aura", "", "  ", "dracula"]), ["aura", "dracula"])
})

test("orders alphabetically with system last, even if a theme is called system", () => {
  const order = cycleOrder(["tokyonight", "system", "aura"], ["zzz-custom", "aura"])
  assert.deepEqual(order, ["aura", "tokyonight", "zzz-custom", SYSTEM_THEME])
})

test("wraps forwards", () => {
  const order = ["a", "b", "c"]
  assert.equal(step(order, "a", 1), "b")
  assert.equal(step(order, "c", 1), "a")
})

test("wraps backwards", () => {
  const order = ["a", "b", "c"]
  assert.equal(step(order, "c", -1), "b")
  assert.equal(step(order, "a", -1), "c")
})

test("an unknown current starts at the matching end", () => {
  const order = ["a", "b", "c"]
  assert.equal(step(order, undefined, 1), "a")
  assert.equal(step(order, "deleted-theme", 1), "a")
  assert.equal(step(order, undefined, -1), "c")
})

test("an empty ring has no next theme", () => {
  assert.equal(step([], "a", 1), undefined)
})

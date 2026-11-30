import { test } from "node:test"
import assert from "node:assert/strict"
import {
  favoriteStep,
  INITIAL,
  pinSession,
  pinWorkspace,
  resolveAssignment,
  toggleFavorite,
} from "../src/prefs.ts"

test("toggling a favorite adds it at the end and removes it again", () => {
  assert.deepEqual(toggleFavorite([], "nord"), ["nord"])
  assert.deepEqual(toggleFavorite(["a", "nord"], "nord"), ["a"])
  assert.deepEqual(toggleFavorite(["a"], "nord"), ["a", "nord"])
})

test("favorites cycle and wrap", () => {
  const list = ["a", "b", "c"]
  assert.equal(favoriteStep(list, "a", 1), "b")
  assert.equal(favoriteStep(list, "c", 1), "a")
  assert.equal(favoriteStep(list, "a", -1), "c")
})

test("a current theme outside the favorites starts at the matching end", () => {
  assert.equal(favoriteStep(["a", "b"], "dracula", 1), "a")
  assert.equal(favoriteStep(["a", "b"], "dracula", -1), "b")
  assert.equal(favoriteStep([], "dracula", 1), undefined)
})

test("session assignment wins over workspace", () => {
  const prefs = { ...INITIAL, favorites: [] }
  pinWorkspace(prefs, "/work/app", "nord")
  assert.equal(resolveAssignment(prefs, "ses_1", "/work/app"), "nord")
  pinSession(prefs, "ses_1", "dracula")
  assert.equal(resolveAssignment(prefs, "ses_1", "/work/app"), "dracula")
  assert.equal(resolveAssignment(prefs, undefined, "/work/app"), "nord")
  assert.equal(resolveAssignment(prefs, "ses_2", "/elsewhere"), undefined)
})

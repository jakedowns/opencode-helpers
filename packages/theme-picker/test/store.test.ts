import { test } from "node:test"
import assert from "node:assert/strict"
import { readThemeName, setThemeName, starterDocument } from "../src/store.ts"

const jsonc = [
  "{",
  '  "$schema": "https://opencode.ai/v2/cli.json",',
  "  // how it looks",
  '  "theme": { "name": "dracula", "mode": "dark" },',
  '  "plugins": ["a"]',
  "}",
  "",
].join("\n")

test("reads the current name", () => {
  assert.equal(readThemeName(jsonc), "dracula")
})

test("replaces the name and leaves comments, mode and siblings alone", () => {
  const next = setThemeName(jsonc, "nord")
  assert.equal(readThemeName(next), "nord")
  assert.match(next, /\/\/ how it looks/)
  assert.match(next, /"mode": "dark"/)
  assert.match(next, /"plugins": \["a"\]/)
  assert.doesNotMatch(next, /dracula/)
})

test("adds theme when the file has none", () => {
  const next = setThemeName('{\n  "plugins": []\n}\n', "aura")
  assert.equal(readThemeName(next), "aura")
  assert.match(next, /"plugins"/)
  assert.doesNotThrow(() => JSON.parse(next))
})

test("adds a name to a theme object that only has a mode", () => {
  const next = setThemeName('{\n  "theme": { "mode": "light" }\n}\n', "ayu")
  assert.equal(readThemeName(next), "ayu")
  assert.match(next, /"mode": "light"/)
  assert.doesNotThrow(() => JSON.parse(next))
})

test("fills an empty theme object without a trailing comma", () => {
  const next = setThemeName('{\n  "theme": {}\n}\n', "zenburn")
  assert.equal(readThemeName(next), "zenburn")
  assert.doesNotThrow(() => JSON.parse(next))
})

test("replaces a null theme", () => {
  const next = setThemeName('{\n  "theme": null\n}\n', "monokai")
  assert.equal(readThemeName(next), "monokai")
  assert.doesNotThrow(() => JSON.parse(next))
})

test("bootstraps an empty or missing file", () => {
  for (const input of ["", "   \n"]) {
    const next = setThemeName(input, "gruvbox")
    assert.equal(readThemeName(next), "gruvbox")
    assert.doesNotThrow(() => JSON.parse(next))
  }
  assert.doesNotThrow(() => JSON.parse(starterDocument("nord")))
})

test("ignores a theme key nested inside another member", () => {
  const text = '{\n  "experimental": { "theme": { "name": "trap" } },\n  "theme": { "name": "real" }\n}\n'
  assert.equal(readThemeName(text), "real")
  assert.equal(readThemeName(setThemeName(text, "open")), "open")
  assert.match(setThemeName(text, "open"), /"trap"/)
})

test("escapes a name that is not a plain identifier", () => {
  const next = setThemeName(jsonc, 'weird " quoted')
  assert.equal(readThemeName(next), 'weird " quoted')
})

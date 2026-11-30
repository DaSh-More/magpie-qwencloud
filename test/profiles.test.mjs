import { test, expect } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { accountOptions, chooseProfile, persistProfile } from "../src/cdp.mjs"

const fresh = () => mkdtempSync(join(tmpdir(), "qw-prof-"))

test("accountOptions lists profile accounts plus New", () => {
  const dir = fresh()
  expect(accountOptions(dir)).toEqual([{ label: "➕ New account", value: "new" }])
  mkdirSync(join(dir, "profiles", "111"), { recursive: true })
  mkdirSync(join(dir, "profiles", "222"), { recursive: true })
  const opts = accountOptions(dir)
  expect(opts.map((o) => o.value)).toEqual(["111", "222", "new"])
})

test("chooseProfile reuses an existing account profile", () => {
  const dir = fresh()
  mkdirSync(join(dir, "profiles", "111"), { recursive: true })
  const { profile, reuse } = chooseProfile(dir, "111")
  expect(reuse).toBe(true)
  expect(profile).toBe(join(dir, "profiles", "111"))
})

test("chooseProfile makes a fresh profile for a new account", () => {
  const dir = fresh()
  const a = chooseProfile(dir, "new")
  const b = chooseProfile(dir, undefined)
  expect(a.reuse).toBe(false)
  expect(b.reuse).toBe(false)
  expect(a.profile).not.toBe(b.profile)
  expect(a.profile.startsWith(join(dir, "login-"))).toBe(true)
})

test("persistProfile moves a fresh profile under the captured account", () => {
  const dir = fresh()
  const { profile } = chooseProfile(dir, "new")
  writeFileSync(join(profile, "marker"), "x")
  const dest = persistProfile(profile, dir, "999")
  expect(dest).toBe(join(dir, "profiles", "999"))
  expect(existsSync(join(dest, "marker"))).toBe(true)
  expect(existsSync(profile)).toBe(false)
})

test("persistProfile replaces an old profile of the same account", () => {
  const dir = fresh()
  mkdirSync(join(dir, "profiles", "999"), { recursive: true })
  writeFileSync(join(dir, "profiles", "999", "old"), "x")
  const { profile } = chooseProfile(dir, "new")
  writeFileSync(join(profile, "new"), "y")
  persistProfile(profile, dir, "999")
  expect(existsSync(join(dir, "profiles", "999", "new"))).toBe(true)
  expect(existsSync(join(dir, "profiles", "999", "old"))).toBe(false)
})
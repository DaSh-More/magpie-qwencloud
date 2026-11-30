import { test, expect } from "bun:test"

// a syntax error anywhere in the plugin makes magpie refuse the whole package
// ("didn't load: Unexpected ||"), which no behavioural test would show, so each
// module is loaded here once
const modules = ["../index.mjs", "../opencode.mjs", "../src/account.mjs", "../src/audio.mjs", "../src/base.mjs", "../src/cdp.mjs", "../src/usage.mjs", "../src/video.mjs"]

for (const path of modules) {
  test(`module loads: ${path}`, async () => {
    const mod = await import(path)
    expect(mod).toBeDefined()
  })
}

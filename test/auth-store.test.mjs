import { test, expect, mock } from "bun:test"

mock.module("../src/cdp.mjs", () => ({
  cdpSignIn: async () => ({ cookie: "c=1", secToken: "s", account: "a", region: "ap-southeast-1" }),
}))
const { QwenCloudPlugin } = await import("../index.mjs")

test("authorize stores an oauth credential and returns it with type", async () => {
  let saved
  const client = { auth: { set: async (arg) => { saved = arg }, get: async () => null } }
  const plugin = await QwenCloudPlugin({ client, magpie: {} })
  const cred = await plugin.auth.methods[0].authorize({})
  expect(cred.type).toBe("oauth")
  expect(cred.cookie).toBe("c=1")
  expect(saved?.path?.id).toBe("qwencloud-token-plan")
  expect(saved?.body?.type).toBe("oauth")
  expect(saved?.body?.cookie).toBe("c=1")
})
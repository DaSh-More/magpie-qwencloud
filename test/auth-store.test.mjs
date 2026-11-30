import { test, expect } from "bun:test"
import { QwenCloudPlugin } from "../index.mjs"

const fakeSignIn = async () => ({ cookie: "c=1", secToken: "s", account: "a", accountId: "123", region: "ap-southeast-1" })

test("authorize stores an oauth credential and returns it with type", async () => {
  let saved
  const client = { auth: { set: async (arg) => { saved = arg }, get: async () => null } }
  const plugin = await QwenCloudPlugin({ client, magpie: {}, signInImpl: fakeSignIn })
  const cred = await plugin.auth.methods[0].authorize({})
  expect(cred.type).toBe("oauth")
  expect(cred.cookie).toBe("c=1")
  expect(saved?.path?.id).toBe("qwencloud-token-plan")
  expect(saved?.body?.type).toBe("oauth")
  expect(saved?.body?.cookie).toBe("c=1")
  expect(cred.accountId).toBe("123")
  expect(saved?.body?.accountId).toBe("123")
})
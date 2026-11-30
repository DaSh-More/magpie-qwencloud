import { test, expect } from "bun:test"
import { QwenCloudPlugin } from "../index.mjs"

test("config declares the model catalog itself (no preset key needed)", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const config = { provider: {} }
  await plugin.config(config)
  const p = config.provider["qwencloud-token-plan"]
  const models = p.models
  expect(Array.isArray(models)).toBe(false)
  expect(Object.keys(models).length).toBe(15)
  expect(models["qwen3.8-flash"].name).toBe("Qwen3.8-Flash")
  expect(models["qwen3.8-flash"].tool_call).toBe(true)
  expect(p.name).toBeTruthy()
})

test("config keeps the operator's delisted models and URL settings", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const config = { provider: { "qwencloud-token-plan": { chat: "https://x/v1", anthropic: "https://x/anthropic", delisted: ["glm-5.2"] } } }
  await plugin.config(config)
  const p = config.provider["qwencloud-token-plan"]
  expect(p.chat).toBe("https://x/v1")
  expect(p.anthropic).toBe("https://x/anthropic")
  expect(p.delisted).toEqual(["glm-5.2"])
  expect(p.models["glm-5.2"]).toBeUndefined()
})
test("config carries the parity fields of the preset provider", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const config = { provider: {} }
  await plugin.config(config)
  const p = config.provider["qwencloud-token-plan"]
  expect(p.icon).toBe("qwen-color")
  expect(p.chat).toContain("compatible-mode/v1")
  expect(p.anthropic).toContain("/apps/anthropic")
  expect(p.website).toContain("qwencloud.com")
  expect(p.keysUrl).toContain("analytics/token-plan")
  expect(p.billing).toBe("plan")
})

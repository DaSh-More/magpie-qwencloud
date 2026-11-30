// Qwen Cloud Token Plan: usage read through a console sign-in taken from a
// browser the plugin opens (CDP). Models stay served by the preset API key;
// this plugin adds only the sign-in and the usage windows.
import { homedir } from "node:os"
import { join } from "node:path"
import { cdpSignIn, accountOptions } from "./src/cdp.mjs"
import { usageWindows, refreshSecToken } from "./src/usage.mjs"

const ID = "qwencloud-token-plan"
const PROFILE_DIR = join(homedir(), ".local/share/magpie/qwencloud-browser")
const MAAS = "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1"
const ANTHROPIC = "https://token-plan.maas.qwencloudapi.com/apps/anthropic"

// The plan's chat models, declared here so the provider needs no preset key to
// list them (a keyed account serves them through loader).
const CATALOG = {
  "qwen3.7-max": "Qwen3.7-Max",
  "qwen3.7-plus": "Qwen3.7-Plus",
  "qwen3.6-flash": "Qwen3.6-Flash",
  "qwen3.8-max": "Qwen3.8-Max",
  "qwen3.8-flash": "Qwen3.8-Flash",
  "qwen4-max": "Qwen4-Max",
  "glm-5.2": "GLM-5.2",
  "glm-5.3": "GLM-5.3",
  "deepseek-v4-pro": "DeepSeek-V4-Pro",
  "deepseek-v4-pro-0813": "DeepSeek-V4-Pro-0813",
  "deepseek-v4-flash-0731": "DeepSeek-V4-Flash-0731",
  "deepseek-v4.1-flash": "DeepSeek-V4.1-Flash",
  "deepseek-v4.1-flash-1017": "DeepSeek-V4.1-Flash-1017",
  "wan3.0-video": "Wan3.0-Video",
  auto: "Auto",
}
const CONTEXTS = { "qwen4-max": 1000000 }

const catalogModels = (contexts = CONTEXTS) =>
  Object.fromEntries(
    Object.entries(CATALOG).map(([id, name]) => [
      id,
      { name, tool_call: true, reasoning: true, limit: { context: contexts[id] ?? 0, output: 0 }, attachment: id === "wan3.0-video" },
    ]),
  )

export async function QwenCloudPlugin({ client, magpie, fetchImpl = fetch, signInImpl = cdpSignIn } = {}) {
  return {
    auth: {
      provider: ID,
      methods: [
        { type: "oauth", label: "Qwen Cloud console (browser)",
          prompts: [
            { type: "select", key: "account", message: "Which account?", get options() { return accountOptions(PROFILE_DIR) } },
            { type: "text", key: "apiKey", message: "API key (sk-…) — links inference to this account", placeholder: "sk-…" },
          ],
          authorize: (inputs) => ({
            url: "",
            instructions: "Log in to the Qwen Cloud console in the browser that opens.",
            method: "auto",
            callback: async () => {
              try {
                const c = await signInImpl({ storageDir: PROFILE_DIR, account: inputs?.account })
                return { type: "success", provider: ID, refresh: "", ...c, ...(inputs?.apiKey ? { key: inputs.apiKey } : {}), expires: 0 }
              } catch (e) {
                return { type: "failed", error: e.message }
              }
            },
          }) },
      ],
      // the plan's windows, as magpie's built-in shows them. A lapsed cookie
      // marks the sign-in expired so magpie alerts and offers Sign in again.
      async usage(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" || !auth.cookie) return { error: "not signed in", signIn: "kept" }
        return usageWindows({ cookie: auth.cookie, secToken: auth.secToken, region: auth.region, account: auth.account }, fetchImpl)
      },
      async refresh(auth) {
        if (auth?.type !== "oauth" || !auth.cookie) return undefined
        try {
          return { ...auth, secToken: await refreshSecToken(auth.cookie, fetchImpl) }
        } catch {
          return undefined
        }
      },
      // an account with an API key serves its own inference; routing over the
      // accounts then knows each one's plan remainder and switches proactively.
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" || !auth.key) return {}
        return { baseURL: MAAS, apiKey: auth.key }
      },
    },
    async config(config) {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      const models = catalogModels(was.contexts)
      for (const id of was.delisted ?? []) delete models[id]
      config.provider[ID] = {
        name: "Qwen Cloud Token Plan",
        icon: "qwen-color",
        billing: "plan",
        chat: MAAS,
        anthropic: `${ANTHROPIC}`,
        website: "https://docs.qwencloud.com/token-plan/overview",
        keysUrl: "https://home.qwencloud.com/analytics/token-plan/individual",
        ...was,
        models,
      }
    },
  }
}
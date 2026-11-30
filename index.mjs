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
      config.provider[ID] = { ...was }
    },
  }
}
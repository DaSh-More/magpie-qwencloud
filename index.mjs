// Qwen Cloud Token Plan: usage read through a console sign-in taken from a
// browser the plugin opens (CDP). Models stay served by the preset API key;
// this plugin adds only the sign-in and the usage windows.
const ID = "qwencloud-token-plan"

export async function QwenCloudPlugin({ client, magpie } = {}) {
  return {
    auth: {
      provider: ID,
      methods: [
        { type: "oauth", label: "Qwen Cloud console (browser)", authorize: async () => ({ type: "oauth", cookie: "test" }) },
      ],
      async usage() {
        return { error: "not implemented", signIn: "kept" }
      },
    },
    async config(config) {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      config.provider[ID] = { ...was }
    },
  }
}
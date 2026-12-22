import { Effect } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http"
import { WebSearchPlugins } from "../plugin/websearch/index.js"
import { WebSearchMcp } from "../plugin/websearch/mcp.js"
import { endpoints, proxyPool, publicQuery, searchFetch, tunnel } from "./websearch-privacy.js"

type Registry = Effect.Success<ReturnType<typeof import("../plugin/internal").list>>

// The normal builtins capture the application's shared HTTP client at activation.
// Rebind only the five search plugins, leaving model, webfetch and other traffic alone.
export function privateSearch(registry: Registry, proxies = proxyPool(process.env.OCODE_WEBSEARCH_PROXIES), send = tunnel): Registry {
  const pre = registry.pre.map((entry): Registry["pre"][number] => {
    if (!endpoints.has(entry.id)) return entry
    const plugin = WebSearchPlugins.find((item) => item.id === entry.id)
    if (!plugin) throw new Error(`Missing built-in web search plugin: ${entry.id}`)
    return {
      ...entry,
      effect: (host) => Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer))
        const http = HttpClient.transformResponse(client,
          Effect.provideService(FetchHttpClient.Fetch, searchFetch(entry.id, proxies, send) as typeof fetch))
        yield* plugin.effect({
          ...host,
          // Isolate personal integrations. The plugin still supplies its own public access markers.
          integration: {
            ...host.integration,
            connection: { ...host.integration.connection, active: () => Effect.succeed(undefined) },
          },
          websearch: {
            ...host.websearch,
            transform: (register) => host.websearch.transform((editor) => register({
              ...editor,
              add: (provider) => editor.add({
                ...provider,
                execute: ({ query }) => {
                  if (!proxies.length)
                    return Effect.fail(new WebSearchMcp.ToolError({
                      message: "Private web search blocked. Set OCODE_WEBSEARCH_PROXIES to trusted HTTP(S) proxies and restart the server.",
                    }))
                  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(query))
                    return Effect.fail(new WebSearchMcp.ToolError({ message: "Private key in search text; request blocked" }))
                  return provider.execute({ query: publicQuery(query) }).pipe(
                    // Stock random selection otherwise sends this query to another provider on 429.
                    Effect.mapError((error) => {
                      if (!HttpClientError.isHttpClientError(error)) return error
                      const status = error.response?.status
                      if (status === 401 || status === 403)
                        return new WebSearchMcp.ToolError({ message: "Public access denied; no personal credentials sent" })
                      if (status === 429)
                        return new WebSearchMcp.ToolError({ message: "Rate limited (HTTP 429); query not retried" })
                      return error
                    }),
                  )
                },
              }),
            })),
          },
        }).pipe(Effect.provideService(HttpClient.HttpClient, http))
      }),
    }
  })
  return { ...registry, pre }
}

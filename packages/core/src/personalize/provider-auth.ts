import type { StreamOptions } from "@opencode/ai/effect"
import { Effect, Option } from "effect"
import { HttpClientRequest, HttpClientResponse, HttpMethod } from "effect/http"

// Gateways may embed keys in paths as well as in userinfo, queries and fragments.
const publicPath = /^\/(?:backend-api\/codex\/?|v\d+(?:beta)?\/?)?(?:(?:chat\/completions|responses(?:\/compact)?|messages|completions|models|embeddings|images\/generations)\/?)?$/

export function provider401(providerID: string, target: string, headers: Record<string, unknown> = {}) {
  const url = URL.parse(target)
  const endpoint = url && /^(?:https?|wss?):$/.test(url.protocol)
    ? url.origin + (url.pathname !== "/" && publicPath.test(url.pathname) ? url.pathname : "")
    : "unknown endpoint"
  const id = /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(providerID) ? providerID : undefined
  const chatGPT = id === "openai" && (
    url?.hostname === "chatgpt.com" || headers["chatgpt-account-id"] !== undefined ||
    headers.originator === "opencode" ||
    (url?.hostname === "api.openai.com" && headers["thread-id"] !== undefined && headers["x-client-request-id"] !== undefined)
  )
  const provider = id ? `Provider "${id}"` : "Provider"
  const login = id ? `ocode auth login ${id}` : "ocode auth login"
  const message = `${provider}${chatGPT ? " (ChatGPT OAuth)" : ""} is not logged in or token expired — run: ${login}`
  return { endpoint, message: `HTTP 401 from ${endpoint}. ${message}` }
}

// Only session model calls, never managed-server Basic auth. Let provider hooks handle
// refresh first, then replace the failed response before the executor stores its body.
export function providerOptions(options: StreamOptions, providerID: string): StreamOptions {
  return {
    ...options,
    http: (request, next) => (options.http ? options.http(request, next) : next(request)).pipe(
      Effect.map((response) => {
        if (response.status !== 401) return response
        const original = HttpClientResponse.toWeb(response)
        if (Option.isSome(original)) void original.value.body?.cancel().catch(() => {})
        const sent = response.request
        const { endpoint, message } = provider401(providerID, sent.url, sent.headers)
        // Hooks can supply custom verbs. This request is diagnostic only, never sent.
        const method = HttpMethod.isHttpMethod(sent.method) ? sent.method : "POST"
        return HttpClientResponse.fromWeb(
          HttpClientRequest.make(method)(endpoint),
          Response.json({ error: { message } }, { status: 401 }),
        )
      }),
    ),
  }
}

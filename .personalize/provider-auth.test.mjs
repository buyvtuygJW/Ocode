import assert from "node:assert/strict"
import { test } from "node:test"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { provider401, providerOptions } from "../packages/core/src/personalize/provider-auth.ts"

const core = createRequire(new URL("../packages/core/package.json", import.meta.url))
const { Effect } = await import(pathToFileURL(core.resolve("effect")).href)
const { HttpClientRequest, HttpClientResponse } = await import(pathToFileURL(core.resolve("effect/http")).href)
const request = HttpClientRequest.post("https://api.openai.com/v1/responses")

test("provider 401 names the post-hook OAuth endpoint and login command, discarding the original wire data", async () => {
  let cancelled = false
  const sent = HttpClientRequest.post("https://user:secret@chatgpt.com/backend-api/codex/responses?token=secret#secret", {
    headers: { authorization: "Bearer secret" },
  })
  const raw = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("Missing bearer or basic authentication in header: secret")) },
    cancel() { cancelled = true },
  }), { status: 401, headers: { "set-cookie": "secret" } })
  const options = providerOptions({ http: (_, next) => next(sent), webSocket: { session: "keep" } }, "openai")
  const result = await Effect.runPromise(options.http(request, (outbound) => {
    assert.equal(outbound, sent)
    return Effect.succeed(HttpClientResponse.fromWeb(outbound, raw))
  }))
  assert.equal(result.status, 401)
  assert.equal(cancelled, true)
  assert.equal(options.webSocket.session, "keep")
  const body = await Effect.runPromise(result.text)
  assert.equal(JSON.parse(body).error.message,
    'HTTP 401 from https://chatgpt.com/backend-api/codex/responses. Provider "openai" (ChatGPT OAuth) is not logged in or token expired — run: ocode auth login openai')
  assert.doesNotMatch(JSON.stringify([result.headers, result.request.url, result.request.headers, body]), /secret|Missing bearer/i)
})

test("sanitized 401 requests preserve supported methods but discard custom methods from hooks", async () => {
  for (const [method, expected] of [["PATCH", "PATCH"], ["PROPFIND", "POST"]]) {
    const sent = HttpClientRequest.fromWeb(new Request(`${request.url}?token=secret`, { method }))
    const options = providerOptions({ http: (_, next) => next(sent) }, "openai")
    const result = await Effect.runPromise(options.http(request, (outbound) => {
      assert.equal(outbound.method, method)
      return Effect.succeed(HttpClientResponse.fromWeb(outbound, new Response("secret", { status: 401 })))
    }))
    assert.equal(result.request.method, expected)
    assert.equal(result.request.url, request.url)
    assert.doesNotMatch(await Effect.runPromise(result.text), /secret/)
  }
})

test("API keys, custom gateways and invalid IDs are not mislabeled as ChatGPT or turned into shell commands", () => {
  assert.doesNotMatch(provider401("openai", request.url).message, /ChatGPT/)
  assert.match(provider401("openai", request.url, { "chatgpt-account-id": "secret" }).message, /ChatGPT OAuth/)
  const other = provider401("acme-ai", "https://proxy.example:444/api/private-token?key=secret")
  assert.equal(other.endpoint, "https://proxy.example:444")
  assert.match(other.message, /Provider "acme-ai".*ocode auth login acme-ai$/)
  assert.doesNotMatch(other.message, /private-token|secret|ChatGPT/)
  assert.doesNotMatch(provider401("openai; echo secret", "invalid secret").message, /secret|echo/)
})

test("successful refresh, non-401 responses and transport failures pass through unchanged", async () => {
  for (const status of [200, 400, 403, 429, 500]) {
    const response = HttpClientResponse.fromWeb(request, new Response("untouched", { status }))
    const options = providerOptions({}, "openai")
    assert.equal(await Effect.runPromise(options.http(request, () => Effect.succeed(response))), response)
  }
  const refreshed = HttpClientResponse.fromWeb(request, new Response("renewed"))
  const options = providerOptions({ http: () => Effect.succeed(refreshed) }, "openai")
  assert.equal(await Effect.runPromise(options.http(request, () => assert.fail("unexpected retry"))), refreshed)
  const failure = new Error("network unavailable")
  assert.equal(await Effect.runPromise(Effect.flip(providerOptions({}, "openai").http(request, () => Effect.fail(failure)))), failure)
})

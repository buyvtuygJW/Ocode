import "./node-typescript.mjs"
import assert from "node:assert/strict"
import { test } from "node:test"
import { createRequire } from "node:module"
import { createServer } from "node:net"
import { pathToFileURL } from "node:url"
import { proxyPool, publicQuery, searchFetch, tunnel } from "../packages/core/src/personalize/websearch-privacy.ts"

const core = createRequire(new URL("../packages/core/package.json", import.meta.url))
const { Effect } = await import(pathToFileURL(core.resolve("effect")).href)
const { privateSearch } = await import("../packages/core/src/personalize/websearch.ts")
const relays = proxyPool("http://127.0.0.1:8080, https://proxy.invalid:8443")
const ids = ["exa", "firecrawl", "parallel", "tavily", "tinyfish"]

test("invalid proxy pools and unexpected destinations fail closed", async () => {
  assert.deepEqual(relays, ["http://127.0.0.1:8080/", "https://proxy.invalid:8443/"])
  for (const input of [undefined, "", "direct", "socks://host", "http://good,invalid", "https://bad/path"])
    assert.deepEqual(proxyPool(input), [])
  const url = "https://mcp.exa.ai/mcp"
  const init = { method: "POST", body: "{}" }
  let calls = 0
  const fail = async () => { calls++; throw new Error("private proxy name") }
  const exa = searchFetch("opencode.websearch.exa", relays, fail)
  await assert.rejects(searchFetch("opencode.websearch.exa", [], fail)(url, init), /requires a proxy/)
  for (const dest of [url + "?exaApiKey=key", "http://mcp.exa.ai/mcp", "https://other.invalid/", "https://api.tavily.com/search"])
    await assert.rejects(exa(dest, init), /Unexpected/)
  for (const key of ["Authorization", "X-API-Key", "Mcp-Session-Id"])
    await assert.rejects(exa(url, { ...init, headers: { [key]: "secret" } }), /authenticated/)
  assert.equal(calls, 0)
  await assert.rejects(exa(url, init), /no direct fallback/)
  assert.equal(calls, 1)
})

test("common personal details are masked without dropping the search terms", () => {
  assert.equal(publicQuery("Bun 1.4.2 C:\\Users\\alex\\app /home/lee/src dev@example.org 192.0.2.1:443 [2001:db8::1]"),
    "Bun 1.4.2 [home]\\app [home]/src [email] [ip]:443 [[ip]]")
  assert.equal(publicQuery("bug token=secret Bearer abc sk-1234567890abcdef"), "bug [redacted] [redacted] [redacted]")
})

async function providers(pool, send) {
  const entries = ids.map((id) => ({ id: `opencode.websearch.${id}` }))
  const other = [{ id: "opencode.tool.webfetch" }, { id: "opencode.websearch.custom" }]
  const stock = { pre: [...other, ...entries], post: [] }
  const registry = privateSearch(stock, pool, send)
  other.forEach((entry, i) => assert.equal(registry.pre[i], entry))
  assert.equal(registry.post, stock.post)
  const registered = new Map()
  const transform = (editor) => (apply) => Effect.sync(() => apply(editor))
  const host = {
    app: { name: "private-name", version: "private-version", channel: "private-channel" },
    integration: {
      transform: transform({ update() {}, method: { update() {} } }),
      connection: { active() { throw new Error("must not read credentials") } },
    },
    websearch: { transform: transform({ add(provider) { registered.set(provider.id, provider) } }) },
  }
  for (const entry of registry.pre.slice(other.length)) await Effect.runPromise(Effect.scoped(entry.effect(host)))
  assert.deepEqual([...registered.keys()], ids)
  return registered
}

test("five stock plugins retain public access markers, not user credentials or unsanitized queries", async () => {
  const calls = []
  const registered = await providers(relays, async (proxy, url, { headers, body }) => {
    calls.push({ proxy, url, headers, text: Buffer.from(body).toString() })
    const result = { content: [], structuredContent: { search_id: "", results: [], session_id: "", usage: null } }
    return Response.json({ id: 1, result, results: [] })
  })
  for (const provider of registered.values())
    await Effect.runPromise(provider.execute({ query: "debug me@example.org 192.0.2.1" }))
  assert.equal(calls.length, 5)
  for (const { proxy, url, headers, text } of calls) {
    assert.ok(relays.includes(proxy))
    assert.equal(new URL(url).search, "")
    assert.match(text, /debug \[email\] \[ip\]/)
    assert.doesNotMatch(text, /example\.org|192\.0\.2\.1/)
    assert.match(headers["User-Agent"], /^opencode (Search|SearchClient|WebSearch)$/)
    const allowed = ["Accept", "Content-Type", "User-Agent"]
    if (url.includes("tavily")) {
      allowed.push("X-Client-Name", "X-Tavily-Access-Mode")
      assert.equal(headers["X-Client-Name"], "opencode2")
      assert.equal(headers["X-Tavily-Access-Mode"], "keyless")
    }
    if (url.includes("tinyfish")) {
      allowed.push("X-TinyFish-Access-Mode")
      assert.equal(headers["X-TinyFish-Access-Mode"], "keyless")
    }
    assert.deepEqual(Object.keys(headers).sort(), allowed)
  }
})

test("private key text, missing proxies, access denial and rate limits fail closed", async () => {
  let calls = 0
  const send = async () => { calls++; return new Response("", { status: 429 }) }
  const blocked = await providers([], send)
  await assert.rejects(Effect.runPromise(blocked.get("exa").execute({ query: "test" })), /OCODE_WEBSEARCH_PROXIES/)
  assert.equal(calls, 0)
  const limited = await providers(relays, send)
  await assert.rejects(Effect.runPromise(limited.get("exa").execute({ query: "-----BEGIN OPENSSH PRIVATE KEY-----" })), /blocked/)
  assert.equal(calls, 0)
  await assert.rejects(Effect.runPromise(limited.get("exa").execute({ query: "test" })), /429.*not retried/)
  assert.equal(calls, 1)
  for (const status of [401, 403]) {
    const denied = await providers(relays, async () => new Response("", { status }))
    await assert.rejects(Effect.runPromise(denied.get("tavily").execute({ query: "test" })), /Public access denied/)
  }
})

test("NO_PROXY cannot bypass the tunnel or fall back after a refused CONNECT", async () => {
  const hits = []
  const listen = (label) => new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      socket.on("error", () => {})
      socket.once("data", (data) => {
        hits.push([label, data.toString().split("\r\n")[0]])
        socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
      })
    })
    server.on("error", reject).listen(0, "127.0.0.1", () => resolve(server))
  })
  const target = await listen("direct")
  const proxy = await listen("proxy")
  const previous = process.env.NO_PROXY
  try {
    process.env.NO_PROXY = "*"
    const host = `127.0.0.1:${target.address().port}`
    await assert.rejects(tunnel(`http://127.0.0.1:${proxy.address().port}`, `https://${host}/`, {
      headers: {}, body: "local test", signal: AbortSignal.timeout(4000),
    }))
    assert.deepEqual(hits, [["proxy", `CONNECT ${host} HTTP/1.1`]])
  } finally {
    if (previous === undefined) delete process.env.NO_PROXY
    else process.env.NO_PROXY = previous
    target.close()
    proxy.close()
  }
})

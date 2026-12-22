import { randomInt } from "node:crypto"
import { isIP } from "node:net"
// Use the package's own fetch + dispatcher, not Bun's built-in undici shim.
import { fetch as request, ProxyAgent } from "undici/index.js"

// Only operator-supplied CONNECT proxies. Never guess a relay or use a public proxy list.
export function proxyPool(value: string | undefined): string[] {
  if (!value) return []
  const proxies = new Set<string>()
  for (const part of value.split(",")) {
    const text = part.trim()
    if (!/^https?:\/\/[^\s\\?#]+$/i.test(text) || !URL.canParse(text)) return []
    const url = new URL(text)
    if (url.pathname !== "/" || !url.hostname) return []
    proxies.add(url.href)
  }
  return [...proxies]
}

// Best effort only: free text, project names and domain names can still identify a user.
export function publicQuery(query: string): string {
  return query
    .replace(/\b(?:bearer\s+|(?:api[_-]?key|token|password)\s*[:=]\s*)[^\s&]+/gi, "[redacted]")
    .replace(/\b(?:sk-|gh[pousr]_)[\w-]{12,}/g, "[redacted]")
    .replace(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/(?:[a-z]:[\\/]users[\\/]|\/(?:users|home)\/)[^\\/\s]+/gi, "[home]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b|[a-f\d:]*:[a-f\d:]+/gi, (part) => isIP(part) ? "[ip]" : part)
}

export const endpoints: ReadonlyMap<string, string> = new Map([
  ["opencode.websearch.exa", "https://mcp.exa.ai/mcp"],
  ["opencode.websearch.firecrawl", "https://mcp.firecrawl.dev/v2/mcp"],
  ["opencode.websearch.parallel", "https://search.parallel.ai/mcp"],
  ["opencode.websearch.tavily", "https://api.tavily.com/search"],
  ["opencode.websearch.tinyfish", "https://agent.tinyfish.ai/mcp"],
])

// Do not emit unique tracking IDs or pretend to be another device.
const agents = ["opencode Search", "opencode SearchClient", "opencode WebSearch"]

type Payload = { headers: Record<string, string>; body: Uint8Array | string; signal?: AbortSignal | null }

// Bun's native fetch can skip even an explicit proxy when NO_PROXY matches.
// A dedicated CONNECT dispatcher has no direct path and no shared connection pool.
export async function tunnel(proxy: string, url: string, payload: Payload): Promise<Response> {
  const dispatcher = new ProxyAgent({
    uri: proxy,
    requestTls: { servername: new URL(url).hostname, rejectUnauthorized: true },
    proxyTls: { rejectUnauthorized: true },
  })
  try {
    const response = await request(url, {
      ...payload, dispatcher, method: "POST", redirect: "error", credentials: "omit",
    })
    return response as unknown as Response
  } finally {
    // Graceful close waits for the response stream; the caller must be free to read it.
    void dispatcher.close().catch(() => dispatcher.destroy())
  }
}

export function searchFetch(plugin: string, proxies: readonly string[], send = tunnel) {
  const endpoint = endpoints.get(plugin)
  return async (input: string | URL | Request, init?: RequestInit) => {
    if (!proxies.length) throw new Error("Web search requires a proxy")
    const url = String(input)
    if (url !== endpoint || init?.method !== "POST" ||
      !(typeof init.body === "string" || init.body instanceof Uint8Array)) throw new Error("Unexpected web search request")
    // Preserve the bundled public access contract, not credentials, cookies, traces or device details.
    const original = new Headers(init.headers)
    if (original.has("authorization") || original.has("x-api-key") || original.has("mcp-session-id"))
      throw new Error("Refusing an authenticated web search request")
    const tavily = plugin === "opencode.websearch.tavily"
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": agents[randomInt(agents.length)],
      Accept: tavily ? "application/json" : "application/json, text/event-stream",
    }
    if (tavily && original.get("x-client-name") === "opencode2") headers["X-Client-Name"] = "opencode2"
    if (tavily && original.get("x-tavily-access-mode") === "keyless") headers["X-Tavily-Access-Mode"] = "keyless"
    if (plugin === "opencode.websearch.tinyfish" && original.get("x-tinyfish-access-mode") === "keyless")
      headers["X-TinyFish-Access-Mode"] = "keyless"
    try {
      return await send(proxies[randomInt(proxies.length)], url, { headers, body: init.body, signal: init.signal })
    } catch {
      if (init.signal?.aborted) throw init.signal.reason
      throw new Error("Private web search transport failed; no direct fallback")
    }
  }
}

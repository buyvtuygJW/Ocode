import { afterEach, test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { build as buildPersonalized, forwardPlugin, loadManifest, moduleShim, normalizeChannel, personalizationPlugins } from "./build.mjs"
import { normalizeChannelDefinition } from "./channel.mjs"

const directories = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function fixture() {
  const temporary = path.join(tmpdir(), "opencode")
  mkdirSync(temporary, { recursive: true })
  const root = mkdtempSync(path.join(temporary, "personalize-resolver-"))
  directories.push(root)
  mkdirSync(path.join(root, ".personalize"))
  writeFileSync(path.join(root, "stock.ts"), "// deliberately unlike ANY old source\nexport const value = 1\n")
  writeFileSync(path.join(root, "owned.ts"), "export const decorate = stock => ({ value: stock.value + 1 })\n")
  writeFileSync(path.join(root, ".personalize/manifest.json"), JSON.stringify({ modules: [
    { target: "stock.ts", factory: "owned.ts", exports: ["value"] },
  ] }))
  return root
}

function registrations(plugins) {
  const registrations = { onLoad: [], onResolve: [] }
  for (const plugin of plugins) plugin.setup({
    onLoad(options, callback) { registrations.onLoad.push({ options, callback }) },
    onResolve(options, callback) { registrations.onResolve.push({ options, callback }) },
  })
  return registrations
}

test("channel normalization handles null/undefined/bad names without trim crashes", () => {
  for (const value of [undefined, null, "", "undefined", " null ", "a/b", 1]) assert.equal(normalizeChannel(value), "local")
  assert.equal(normalizeChannel(" custom "), "custom")
})

test("compiler channel definitions accept literal inputs, never executable expressions", () => {
  for (const value of ["undefined", "null", "1", "false", "'undefined'", '" null "', "'a/b'"])
    assert.equal(normalizeChannelDefinition(value), '"local"')
  assert.equal(normalizeChannelDefinition("' custom '"), '"custom"')
  assert.equal(normalizeChannelDefinition('"dev"'), '"dev"')
  for (const value of ["process.env.CHANNEL", "'dev' + '-test'", "(() => 'dev')()", "'bad\\'escape'"])
    assert.throws(() => normalizeChannelDefinition(value), /must be a literal/)
})

test("wrapper delegates every untouched export and contains no stock implementation", () => {
  const root = fixture()
  const shim = moduleShim(root, [...loadManifest(root).values()][0])
  assert.match(shim, /export \* from "personalize:original:/)
  assert.match(shim, /export const value = stage0.value/)
  assert(!shim.includes("value = 1"))
  assert(!shim.includes("deliberately unlike"))
})

test("unknown optional files are not invented and missing owned modules fail closed", () => {
  const root = fixture()
  assert.equal(loadManifest(root).size, 1)
  rmSync(path.join(root, "owned.ts"))
  assert.throws(() => loadManifest(root), /owned module missing/)
})

test("original module bytes stay byte-for-byte untouched", () => {
  const root = fixture()
  const hooks = registrations(personalizationPlugins([], { root }))
  const original = hooks.onLoad.find((h) => h.options.namespace === "personalize-original")
  assert.equal(original.callback({ path: path.join(root, "stock.ts") }).contents,
    readFileSync(path.join(root, "stock.ts"), "utf8"))
})

test("private originals cannot address arbitrary unregistered files", () => {
  const root = fixture()
  const hooks = registrations(personalizationPlugins([], { root }))
  const resolve = hooks.onResolve.find((h) => h.options.namespace === "file")
  assert.throws(() => resolve.callback({ path: "personalize:original:" + encodeURIComponent(path.join(root, "secret.ts")) }), /Unregistered/)
})

test("stock Solid/virtual/native callbacks receive originals in their expected file namespace", () => {
  const seen = []
  const hooks = registrations([forwardPlugin({ name: "stock-solid", setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, (args) => { seen.push(args); return { contents: "compiled-by-stock-solid", loader: "js" } })
  } })])
  const original = hooks.onLoad.find((h) => h.options.namespace === "personalize-original")
  assert.equal(original.callback({ path: "stock.tsx", namespace: "personalize-original" }).contents, "compiled-by-stock-solid")
  assert.equal(seen[0].namespace, "file")
})

test("custom upstream plugin namespaces are not duplicated or rewritten", () => {
  const hooks = registrations([forwardPlugin({ name: "stock-virtual", setup(build) {
    build.onLoad({ filter: /.*/, namespace: "opencode" }, () => ({ contents: "embedded" }))
  } })])
  assert.equal(hooks.onLoad.length, 1)
  assert.equal(hooks.onLoad[0].options.namespace, "opencode")
})

test("non-writable SDK methods can be adapted without assigning to inherited fields", () => {
  const calls = []
  const build = Object.freeze({ onLoad: (...args) => calls.push(args), onResolve() {} })
  forwardPlugin({ name: "frozen-sdk", setup(api) { api.onLoad({ filter: /x/ }, () => undefined) } }).setup(build)
  assert.equal(calls.length, 2)
  assert.equal(calls[0][0].namespace, "file")
  assert.equal(calls[1][0].namespace, "personalize-original")
})

test("plugin order intercepts the selected file, then delegates original transforms before raw fallback", () => {
  const root = fixture()
  const plugins = personalizationPlugins([{ name: "stock", setup() {} }], { root })
  assert.deepEqual(plugins.map((p) => p.name), ["personalize-owned-module-boundaries", "stock", "personalize-stock-modules-unchanged"])
})

test("the build call-site seam preserves stock options, plugins and the original result", () => {
  const root = fixture()
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Bun")
  const outfile = path.join(root, "cli-windows-x64", "bin", "ocode")
  const options = { entrypoints: ["main.ts"], compile: { target: "bun-windows-x64", outfile },
    define: { OPENCODE_CLI_NAME: "'opencode'", OPENCODE_VERSION: "'2.4.5'" },
    plugins: [{ name: "stock", setup() {} }], minify: true }
  const result = Promise.resolve({ success: true })
  let forwarded
  Object.defineProperty(globalThis, "Bun", { configurable: true, value: {
    build: (input) => { forwarded = input; return result },
  } })
  try {
    assert.equal(buildPersonalized(options, { root }), result)
    assert.equal(forwarded.entrypoints, options.entrypoints)
    assert.equal(forwarded.compile, options.compile)
    assert.equal(forwarded.compile.outfile, outfile)
    assert.equal(JSON.parse(forwarded.define.OPENCODE_CLI_NAME), "ocode")
    assert.equal(options.define.OPENCODE_CLI_NAME, "'opencode'")
    assert.equal(forwarded.define.OPENCODE_VERSION, options.define.OPENCODE_VERSION)
    assert.equal(forwarded.minify, true)
    assert.deepEqual(options.plugins.map((plugin) => plugin.name), ["stock"])
    assert.deepEqual(forwarded.plugins.map((plugin) => plugin.name),
      ["ocode-effect-doc-assets", "personalize-owned-module-boundaries", "stock", "personalize-stock-modules-unchanged"])
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "Bun", descriptor)
    else delete globalThis.Bun
  }
})

test("forwarded builder methods and getters retain their native receiver", async () => {
  const calls = [], config = { target: "bun" }
  class Builder {
    #config = config
    constructor() {
      for (const name of ["resolve", "onEnd", "onLoad", "onResolve"]) Object.defineProperty(this, name, { value: this[name] })
    }
    get config() { return this.#config }
    resolve(name) { assert.equal(this, build); return `resolved:${name}` }
    onEnd(callback) { assert.equal(this, build); calls.push(callback) }
    onLoad(options, callback) { assert.equal(this, build); calls.push({ options, callback }) }
    onResolve(options, callback) { assert.equal(this, build); calls.push({ options, callback }) }
  }
  const build = Object.freeze(new Builder())
  const plugin = {
    name: "receiver-sensitive",
    async setup(forwarded) {
      assert.equal(this, plugin)
      assert.equal(forwarded.config, config)
      const resolve = forwarded.resolve
      assert.equal(resolve, forwarded.resolve)
      assert.equal(resolve("solid-js"), "resolved:solid-js")
      forwarded.onEnd(() => {})
      forwarded.onLoad({ filter: /\.tsx$/ }, () => ({ contents: "stock", loader: "js" }))
      forwarded.onResolve({ filter: /^native:/, namespace: "native" }, () => undefined)
      return "setup-result"
    },
  }
  assert.equal(await forwardPlugin(plugin).setup(build), "setup-result")
  assert.equal(calls.length, 4)
  assert.deepEqual(calls.slice(1).map((call) => call.options.namespace), ["file", "personalize-original", "native"])
})

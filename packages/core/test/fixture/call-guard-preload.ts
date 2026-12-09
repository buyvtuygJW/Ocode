// Isolated test process. Install the same make decorator as manifest.json on
// real SessionStep. Bun's runtime plugin API is not its bundler plugin API.
import { mock } from "bun:test"
import * as upstream from "../../src/session/runner/step"
import { decorate } from "../../src/personalize/step"
import { Permission } from "../../src/permission"
import { Effect } from "effect"
const original = { ...upstream }
const factory = decorate(original)
const make = factory.make.pipe(Effect.updateService(Permission.Service, service => ({
  ...service,
  // The upstream runner fixture deliberately leaves allows() unimplemented.
  allows: request => Effect.succeed(request.action === "call_reference" &&
    request.sessionID === "ses_runner_test" && !request.resources.includes("denied-by-policy")),
})))
mock.module("../../src/session/runner/step", () => ({ ...original, make, SessionStep: { ...original, make } }))

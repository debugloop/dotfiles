import { pathToFileURL } from "node:url";

export default async function (pi) {
  const { register } = await import(pathToFileURL(process.env.PI_TELEMETRY_PLUGIN).href);
  register(pi, (_turn, json) => {
    globalThis[Symbol.for("local-subagent-tests")].turns.push(JSON.parse(json));
  });
}

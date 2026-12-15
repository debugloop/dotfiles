import { readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.env.PI_PACKAGE_ROOT;
if (!root)
  throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");
const chunks = join(root, "dist/bundle/chunks");
const file = readdirSync(chunks).find(
  (name) => name.startsWith("virtual-modules-") && name.endsWith(".js"),
);
if (!file) throw new Error("Cannot find Pi's bundled extension modules.");
const { VIRTUAL_MODULES } = await import(
  pathToFileURL(join(chunks, file)).href
);
const key = "pi-code-copy-tests:host-modules";
globalThis[Symbol.for(key)] = VIRTUAL_MODULES;

registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(VIRTUAL_MODULES, specifier))
      return { url: `pi-host:${specifier}`, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith("pi-host:")) return next(url, context);
    const specifier = url.slice("pi-host:".length);
    const names = Object.keys(VIRTUAL_MODULES[specifier]).filter(
      (name) => name !== "default" && /^[A-Za-z_$][\w$]*$/.test(name),
    );
    return {
      format: "module",
      shortCircuit: true,
      source: `const host = globalThis[Symbol.for(${JSON.stringify(key)})][${JSON.stringify(specifier)}]; export const { ${names.join(", ")} } = host;`,
    };
  },
});

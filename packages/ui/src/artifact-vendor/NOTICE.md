# Vendored artifact profile runtime

These upstream distribution files are embedded as JSON strings so the host
can import their text without executing library code. `artifact-profile.ts`
checks each decoded script's SHA-256 with Web Crypto before returning code for
the isolated guest runtime.

| Package | Version | Registry tarball | npm integrity | License |
| --- | --- | --- | --- | --- |
| `preact` | 10.27.2 | `https://registry.npmjs.org/preact/-/preact-10.27.2.tgz` | `sha512-5SYSgFKSyhCbk6SrXyMpqjb5+MQBgfvEKE/OC+PujcY34sOpqtr+0AZQtPYx5IA6VxynQ7rUPCtKzyovpj9Bpg==` | MIT |
| `htm` | 3.1.1 | `https://registry.npmjs.org/htm/-/htm-3.1.1.tgz` | `sha512-983Vyg8NwUE7JkZ6NmOqpCZ+sh1bKv2iYTlUkzlWmA5JD2acKoxd4KVxbMmxX/85mtfdnDmTFoNKcg5DGAvxNQ==` | Apache-2.0 |

Vendored source paths and runtime hashes:

- `preact-10.27.2-core.json` contains `preact/dist/preact.umd.js`, SHA-256 `c4f1db5a7db8fdc142158e13687c24a4376cbd8eafdbc5b924da0f5b048aacf9`.
- `preact-10.27.2-hooks.json` contains `preact/hooks/dist/hooks.umd.js`, SHA-256 `c2a0121123419a0788e7a3e0adde79f9f9dc9d455c918abbfe6f74651b4be054`.
- `htm-3.1.1.json` contains `htm/dist/htm.umd.js`, SHA-256 `7a31776e04bd4afde0d4308177d26f377716fcf7e4bd70be590746d6aa594f08`.

The upstream license texts are in `PREACT-LICENSE.txt` and `HTM-LICENSE.txt`.

The sandbox worker runs QuickJS through `quickjs-emscripten` 0.32.0 under the
MIT license, from three of its packages:

| Package | npm integrity |
| --- | --- |
| [`quickjs-emscripten-core`](https://registry.npmjs.org/quickjs-emscripten-core/-/quickjs-emscripten-core-0.32.0.tgz) | `sha512-QFnPfjFey8EqknSrSxe1hZrf1/8z7/6s1QzGOmKo6++02r7QRRX7ZoyNaZh7JuVjWsVW87KnQrbZqnHkOAzUyg==` |
| [`@jitl/quickjs-wasmfile-release-sync`](https://registry.npmjs.org/@jitl/quickjs-wasmfile-release-sync/-/quickjs-wasmfile-release-sync-0.32.0.tgz) | `sha512-BKNDI/TPBfGlLNGYpLrhcDGXmIk4xHm4MRAisOBnOzpXVn9HZWsfmMAc9WMBrAHjvvds6HOikKeaOBKdPdpVrg==` |
| [`@jitl/quickjs-ffi-types`](https://registry.npmjs.org/@jitl/quickjs-ffi-types/-/quickjs-ffi-types-0.32.0.tgz) | `sha512-v9T+GQpmk43VDJ7d72sf0Nexhk+ArvtUihW27dy7lqAl0zBObFKtSBBIm5RBjwIhE8VwsPPm9PNuvPvNqLWUEg==` |

- `emscripten-module.wasm` is the engine, unchanged from the second package's
  `dist/`, SHA-256
  `105c3bed22d457e43e3d1c3c1c6959fda62a8fe06f0fc8a985303c3a2be72232`. It is
  the same engine, byte for byte, that `quickjs-emscripten` 0.32.0 carries as
  text in its `dist/index.global.js`.
- `quickjs-sync.mjs` is the code around it, SHA-256
  `f9648d19598350baa3fa42b4b6caafc03edc3e2d1bdc4df0bdb36948f582102f`: this entry,
  next to the three packages in `node_modules`, through esbuild 0.28.2
  (`esbuild entry.mjs --bundle --minify --format=esm --outfile=quickjs-sync.mjs`).

```js
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";
import { QuickJSFFI } from "./node_modules/@jitl/quickjs-wasmfile-release-sync/dist/ffi.mjs";
import loader from "./node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.browser.mjs";
const engine = { type: "sync", importFFI: async () => QuickJSFFI, importModuleLoader: async () => loader };
export const loadQuickJS = (wasmModule) => newQuickJSWASMModuleFromVariant(newVariant(engine, { wasmModule }));
```

The upstream wrapper license is in `quickjs-emscripten.LICENSE`.

The bundled engine copyright and license are in `quickjs-engine.LICENSE`.

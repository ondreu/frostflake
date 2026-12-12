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

The sandbox worker bundles `quickjs-emscripten` 0.32.0 under the MIT license.
`quickjs-emscripten.global.mjs` is the package's `dist/index.global.js` with
an ES module export for `QJS` appended. Its SHA-256 is
`ab8d51387f9c4c27e373082fab4378e0ae4596a303c8a4fb11468f8899c85ee6`.
The [registry tarball](https://registry.npmjs.org/quickjs-emscripten/-/quickjs-emscripten-0.32.0.tgz)
has npm integrity
`sha512-So0Sqw869y/S2oE3Nuc0uT3Dhqgvsj8FSrwBdsuTosVsG8ME5/OcudU1GxsrIFdFABgy17GHnTVO9TYV/bLQcA==`.
The upstream wrapper license is in `quickjs-emscripten.LICENSE`.

The bundled engine copyright and license are in `quickjs-engine.LICENSE`.

import preactCore from "./artifact-vendor/preact-10.27.2-core.json" with { type: "json" };
import preactHooks from "./artifact-vendor/preact-10.27.2-hooks.json" with { type: "json" };
import htm from "./artifact-vendor/htm-3.1.1.json" with { type: "json" };

export type ArtifactProfile = "plain" | "preact-htm";

const EXPECTED = {
  preactCore: "c4f1db5a7db8fdc142158e13687c24a4376cbd8eafdbc5b924da0f5b048aacf9",
  preactHooks: "c2a0121123419a0788e7a3e0adde79f9f9dc9d455c918abbfe6f74651b4be054",
  htm: "7a31776e04bd4afde0d4308177d26f377716fcf7e4bd70be590746d6aa594f08",
} as const;

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Fail closed if Web Crypto is unavailable or a vendored script differs. */
export async function assertArtifactProfileAssetIntegrity(source: string, expectedSha256: string): Promise<void> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("Artifact profile integrity verification requires Web Crypto.");
  const actual = hex(await subtle.digest("SHA-256", new TextEncoder().encode(source)));
  if (actual !== expectedSha256) throw new Error("Vendored artifact profile failed its SHA-256 integrity check.");
}

/**
 * Returns code intended only for the isolated guest runtime. It is never
 * evaluated or imported by the host. The profile's UMD scripts are exposed
 * only after every bundled file passes its SHA-256 check.
 */
export async function loadArtifactProfile(profile: ArtifactProfile = "plain"): Promise<string> {
  if (profile === "plain") return "";
  if (profile !== "preact-htm") throw new Error("Unknown artifact profile.");

  await Promise.all([
    assertArtifactProfileAssetIntegrity(preactCore, EXPECTED.preactCore),
    assertArtifactProfileAssetIntegrity(preactHooks, EXPECTED.preactHooks),
    assertArtifactProfileAssetIntegrity(htm, EXPECTED.htm),
  ]);

  return [
    "(function(global){",
    // Hide CommonJS/AMD markers so each UMD package targets only the guest global.
    "var self=global, module, exports, define;",
    // Bind top-level `this` to the guest global, even when the VM eval is strict.
    "(function(){",
    preactCore,
    "}).call(global);",
    "(function(){",
    preactHooks,
    "}).call(global);",
    "(function(){",
    htm,
    "}).call(global);",
    "global.html=global.htm.bind(global.preact.h);",
    "})(globalThis);",
  ].join("\n");
}

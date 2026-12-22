import assert from "node:assert/strict";
import { test } from "node:test";
import { compare, unpackedLibraries } from "../size_limits.mjs";

const listing = (method) => `Archive:  app.apk
 Length   Method    Size  Cmpr    Date    Time   CRC-32   Name
--------  ------  ------- ---- ---------- ----- --------  ----
    1000  Defl:N      400  60% 1981-01-01 01:01 00000000  classes.dex
 2000000  ${method}  1000000  50% 1981-01-01 01:01 00000000  lib/arm64-v8a/libapp.so
--------          -------  ---                            -------
 2001000          1000400  50%                            2 files`;

test("a compressed library counts again once unpacked, a stored one does not", () => {
  assert.equal(unpackedLibraries(listing("Defl:N")), 2_000_000);
  assert.equal(unpackedLibraries(listing("Stored")), 0);
});

test("a value over its limit is reported, at the limit it passes", () => {
  assert.deepEqual(compare("a", { download: 11, installed: 5 }, { download: 10, installed: 5 }).map((row) => row.over), [true, false]);
});

test("a limit without a measured value, or no limit at all, is an error", () => {
  assert.throws(() => compare("a", { download: 1 }, { installed: 5 }), /not measured/);
  assert.throws(() => compare("a", { download: 1 }, {}), /no limits/);
});

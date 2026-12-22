// Editor input contract: a line break typed with Enter at the start of a unit
// and a multi-line paste must both survive the save round-trip.
import assert from "node:assert/strict";
import test from "node:test";
import * as map from "../src/edit-map.ts";

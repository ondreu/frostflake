import type { Json } from "./host";

export type ArtifactSelection =
  | { kind: "file" }
  | { kind: "inline"; fenceStartByte: number };

export type ArtifactRecord =
  | { id: string; ts: string; d: string; v: Json }
  | { id: string; del: string };

export type ArtifactSnapshot = {
  source: string;
  byteLen: number;
  trustRevision: string;
  stateRevision: string | null;
  records: ArtifactRecord[];
  fileRevision: string;
};

export type ArtifactStateEdit =
  | { kind: "append"; record: ArtifactRecord }
  | { kind: "replace"; expectedStateRevision: string; records: ArtifactRecord[] };

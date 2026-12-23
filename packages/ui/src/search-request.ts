import type { SearchCriteria } from "./host.ts";

/** A search as the shared core reads it (`pkm_retrieval::find::FindRequest`), the same on every host. */
export type SearchRequest = {
  query: string;
  criteria: Record<string, unknown>;
  recent: string[];
  offset_minutes: number;
  cursor: string | null;
};

export function searchRequest(query: string, criteria?: SearchCriteria | null, cursor?: string | null, recent: string[] = [],
  offset = -new Date().getTimezoneOffset()): SearchRequest {
  const given = criteria ?? {};
  const wire: Record<string, unknown> = {
    folder: given.folder, tags: given.tags, tag_match: given.tagMatch, note_type: given.noteType, properties: given.properties,
    updated_from: given.updatedFrom, updated_to: given.updatedTo, created_from: given.createdFrom, created_to: given.createdTo,
  };
  for (const [key, value] of Object.entries(wire)) if (value === undefined || value === null || value === "") delete wire[key];
  return { query, criteria: wire, recent, offset_minutes: offset, cursor: cursor ?? null };
}

// Stub for the RED phase: the real implementation lands with the fix.
import type { NoteHost } from "./host";

export type NewBaseReceipt = { path: string; revision: string };

export const NEW_BASE_CREATED = "pkm-new-base-created";

export function newBasePath(_folder: string, _taken: readonly string[]): string {
  return "New base.base";
}

export function newBaseFolder(_base: string | null): string {
  return "";
}

export async function createNewBase(_host: NoteHost, _folder: string): Promise<NewBaseReceipt> {
  throw new Error("not implemented");
}

export function announceNewBase(_folder: string, _path: string): void {}

/** What an app adds to a recording of movements (movement-recorder.ts): how it saves a file, and what only its window knows. */
export type MovementHost = {
  /** False when the person changed their mind. */
  save(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean>;
  start?(): Promise<void>;
  /** When the window got each picture, in ms since 1970, and what it knows of the screen. */
  stop?(): Promise<{ pictures: number[]; about: [string, string][] }>;
};
let host: MovementHost | null = null;
export function setMovementHost(next: MovementHost): void { host = next; }
export const movementHost = (): MovementHost | null => host;

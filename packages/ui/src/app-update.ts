/** What a look for a new version found: this is the newest, a newer one waits for a reload, or nobody answered. */
export type UpdateAnswer = "current" | "new" | "failed";

let look: (() => Promise<UpdateAnswer>) | null = null;

/** Set by an app that replaces itself: the web app. A desktop or phone build has nothing to look for here. */
export function setUpdateLook(run: (() => Promise<UpdateAnswer>) | null): void { look = run; }
export function updateLook(): (() => Promise<UpdateAnswer>) | null { return look; }

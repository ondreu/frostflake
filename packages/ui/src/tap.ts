// A finger chooses from a list by a tap, and scrolls the list by moving. The
// browser tells which it was only at the end: the press is taken over by the
// scroll (pointercancel), or it ends near the place where it began.

/** How far, in CSS pixels, a tapping finger may wander. */
export const TAP_SLOP = 8;

type Point = { pointerId: number; clientX: number; clientY: number };

export class Tap {
  private start: Point | null = null;

  down({ pointerId, clientX, clientY }: Point): void { this.start = { pointerId, clientX, clientY }; }

  /** Once it has moved it is no tap any more, also when it comes back. */
  move(at: Point): void { if (this.start?.pointerId === at.pointerId && this.away(at)) this.start = null; }

  cancel(): void { this.start = null; }

  /** The finger is up: whether that was a tap. */
  up(at: Point): boolean {
    const tapped = this.start?.pointerId === at.pointerId && !this.away(at);
    this.start = null;
    return tapped;
  }

  private away(at: Point): boolean {
    return Math.hypot(at.clientX - this.start!.clientX, at.clientY - this.start!.clientY) > TAP_SLOP;
  }
}

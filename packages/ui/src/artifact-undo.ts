// The changes of one gesture, taken back together. Two presses in quick
// succession change the vault in turns; what is mixed can only be taken back as
// a whole, so such gestures become one.

export type UndoGroup = { events: Set<string>; title: string; undos: (() => Promise<void>)[]; /** The group this one became part of. */ into?: UndoGroup };

export function createUndoGroups() {
  let groups: UndoGroup[] = [];
  const whole = (group: UndoGroup): UndoGroup => group.into ? whole(group.into) : group;
  return {
    /** The group that holds these changes now: an Undo may wait while its gesture goes on. */
    whole,
    add(event: string, title: string, undo: () => Promise<void>): UndoGroup {
      const at = groups.findIndex((group) => group.events.has(event));
      if (at < 0) groups.push({ events: new Set([event]), title, undos: [undo] });
      else {
        const [first, ...later] = groups.splice(at);
        for (const group of later) {
          for (const other of group.events) first!.events.add(other);
          first!.undos.push(...group.undos.splice(0));
          group.into = first;
        }
        first!.title = title;
        first!.undos.push(undo);
        groups.push(first!);
      }
      groups = groups.slice(-20);
      return groups.at(-1)!;
    },
    /** The last first; one that fails stays, with those before it, for another try. */
    async takeBack(asked: UndoGroup) {
      const group = whole(asked);
      while (group.undos.length) { await group.undos.at(-1)!(); group.undos.pop(); }
      groups = groups.filter((other) => other !== group);
    },
  };
}

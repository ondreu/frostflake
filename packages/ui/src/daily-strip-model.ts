export type StripDay = {
  day: string; label: string; weekday: string;
  isToday: boolean; isSelected: boolean; hasNote: boolean;
};
export function buildDateStrip(_selected: string, _today: string, _notedDays: string[], _span = 7): StripDay[] { return []; }
export function stripTargetIndex(_selected: string, _days: StripDay[]): number { return 0; }

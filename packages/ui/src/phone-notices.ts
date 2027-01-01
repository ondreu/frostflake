/** What the phone answers about its notifications. */
export type NoticeAnswer = { reminders: boolean } | { remindersAsked: boolean };

/**
 * Who waits to hear whether notifications are allowed. Those who have the user
 * asked wait for the user's answer: a mere question in between, which reminders
 * ask whenever a task changes, must not answer for it with "not yet".
 */
export function phoneNotices(ask: (what: "reminders" | "allow-reminders") => void) {
  const looking: ((allowed: boolean) => void)[] = [], asking: ((allowed: boolean) => void)[] = [];
  return {
    allowed: (askUser: boolean) => new Promise<boolean>((resolve) => {
      (askUser ? asking : looking).push(resolve);
      ask(askUser ? "allow-reminders" : "reminders");
    }),
    heard: (answer: NoticeAnswer) => {
      if ("remindersAsked" in answer) asking.splice(0).forEach((done) => done(answer.remindersAsked));
      else looking.splice(0).forEach((done) => done(answer.reminders));
    },
  };
}

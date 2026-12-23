import { useId } from "react";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import "./choice-cards.css";

export type ChoiceCard<Value extends string> = {
  value: Value; icon: IconName; label: string; detail: string;
  /** The answer most people want; the others are drawn smaller. */
  recommended?: boolean;
};

/** One question with a few answers, each a card that says what it means. */
export function ChoiceCards<Value extends string>({ legend, name, value, options, onChange, disabled }: {
  legend: string; name: string; value: Value | null; options: readonly ChoiceCard<Value>[];
  onChange: (value: Value) => void; disabled?: boolean;
}) {
  const id = useId();
  return (
    <fieldset className="choice-cards" disabled={disabled}>
      <legend>{legend}</legend>
      <div className="choice-cards-list">
        {options.map((option) => (
          <label key={option.value} className="choice-card" data-chosen={value === option.value}
            data-recommended={option.recommended === true}>
            <input type="radio" name={`${name}-${id}`} value={option.value} checked={value === option.value}
              aria-labelledby={`${id}-${option.value}`} aria-describedby={`${id}-${option.value}-detail`}
              onChange={() => onChange(option.value)} />
            <Icon name={option.icon} />
            <span className="choice-card-text">
              <span className="choice-card-title"><b id={`${id}-${option.value}`}>{option.label}</b>
                {option.recommended && <span className="choice-card-badge">{t("common.recommended", "Recommended")}</span>}</span>
              <span id={`${id}-${option.value}-detail`} className="choice-card-detail">{option.detail}</span>
            </span>
            <span className="choice-card-mark" aria-hidden="true" />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

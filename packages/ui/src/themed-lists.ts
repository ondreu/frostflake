// Every dropdown in the app's own colours. The popup of a native `<select>`,
// and of a text field with suggestions (`<datalist>`), is drawn by the
// browser or the system, which ignores the theme: grey, blue, or white in a
// dark app. The controls stay native, so forms, labels, keyboard changes and
// tests keep working; only the popup is ours. One pair of listeners serves
// every control there is and will be, with no change to any of them.

import { listPlace, nextOption, typedOption, type ListOption } from "./themed-lists-model.ts";
import { t } from "./i18n.ts";

type Control = HTMLSelectElement | HTMLInputElement;
type Open = { control: Control; list: HTMLElement; rows: { option: HTMLOptionElement; item: HTMLElement }[]; active: number; at: DOMRect };

const isSelect = (node: EventTarget | null): node is HTMLSelectElement =>
  node instanceof HTMLSelectElement && !node.multiple && node.size <= 1 && !node.disabled;
const suggestsFor = (node: EventTarget | null): node is HTMLInputElement =>
  node instanceof HTMLInputElement && !!node.dataset.suggestions && !node.disabled && !node.readOnly;

export function startThemedLists(root: Document = document): () => void {
  const view = root.defaultView!;
  let open: Open | null = null;
  let typed = "", typedAt = 0;

  function close() {
    if (!open) return;
    const { control, list } = open;
    open = null;
    list.remove();
    for (const name of ["aria-expanded", "aria-controls", "aria-activedescendant"]) control.removeAttribute(name);
    if (control.role === "combobox") control.setAttribute("aria-expanded", "false");
  }

  const known = (): ListOption[] => open!.rows.map(({ option }) => ({ label: option.label || option.value, disabled: option.disabled || !!option.closest("optgroup")?.disabled }));

  function mark(index: number) {
    if (!open) return;
    open.rows[open.active]?.item.removeAttribute("data-active");
    open.active = index;
    const item = open.rows[index]?.item;
    if (!item) { open.control.removeAttribute("aria-activedescendant"); return; }
    item.dataset.active = "";
    item.scrollIntoView({ block: "nearest" });
    open.control.setAttribute("aria-activedescendant", item.id);
  }

  /** The options a control offers now: a select's all, a field's that hold what is typed. */
  function optionsOf(control: Control, all: boolean): HTMLOptionElement[] {
    if (control instanceof HTMLSelectElement) return Array.from(control.options).filter((option) => !option.hidden);
    const words = control.value.trim().toLowerCase();
    const found = Array.from(root.getElementById(control.dataset.suggestions!)?.querySelectorAll("option") ?? []);
    return (all || !words ? found : found.filter((option) => `${option.value} ${option.label}`.toLowerCase().includes(words) && option.value !== control.value)).slice(0, 200);
  }

  function show(control: Control, all = true) {
    close();
    const options = optionsOf(control, all);
    if (!options.length) return;
    const list = root.createElement("div");
    list.className = "themed-list";
    list.id = "themed-list";
    list.setAttribute("role", "listbox");
    const label = control.getAttribute("aria-label") ?? control.labels?.[0]?.textContent?.trim() ?? t("common.choose", "Choose");
    list.setAttribute("aria-label", label);
    const sheet = control instanceof HTMLSelectElement && !!root.querySelector(".phone-shell") ;
    if (sheet) {
      list.dataset.sheet = "";
      const head = root.createElement("div");
      head.className = "themed-list-head";
      head.textContent = label;
      list.append(head);
    }
    let group: Element | null = null;
    const rows = options.map((option, index) => {
      const parent = option.closest("optgroup");
      if (parent && parent !== group) {
        const head = root.createElement("div");
        head.className = "themed-list-group";
        head.textContent = parent.label;
        list.append(head);
      }
      group = parent;
      const item = root.createElement("div");
      item.id = `themed-list-${index}`;
      item.className = "themed-option";
      item.setAttribute("role", "option");
      const chosen = control instanceof HTMLSelectElement && option.selected;
      item.setAttribute("aria-selected", String(chosen));
      if (option.disabled || parent?.disabled) item.setAttribute("aria-disabled", "true");
      const text = root.createElement("span");
      text.textContent = option.label || option.value || "\u00a0";
      item.append(text);
      list.append(item);
      return { option, item };
    });
    // Inside an open dialog: what is outside a modal one can not be pressed.
    (control.closest("dialog[open]") ?? root.body).append(list);
    if (typeof list.showPopover === "function") { list.popover = "manual"; list.showPopover(); }
    open = { control, list, rows, active: -1, at: control.getBoundingClientRect() };
    control.setAttribute("aria-expanded", "true");
    control.setAttribute("aria-controls", list.id);
    if (!sheet) {
      const box = control.getBoundingClientRect();
      list.style.minWidth = `${Math.min(box.width, view.innerWidth - 16)}px`;
      const place = listPlace(box, { width: list.offsetWidth, height: list.scrollHeight + 2 }, { width: view.innerWidth, height: view.innerHeight });
      Object.assign(list.style, { left: `${place.left}px`, top: `${place.top}px`, maxHeight: `${place.maxHeight}px` });
    }
    if (control instanceof HTMLSelectElement) mark(rows.findIndex(({ option }) => option.selected));
  }

  function choose(index: number) {
    const row = open?.rows[index];
    if (!open || !row || known()[index].disabled) return;
    const { control } = open;
    close();
    const change = (name: string) => control.dispatchEvent(new Event(name, { bubbles: true }));
    if (control instanceof HTMLSelectElement) {
      // The app may have drawn the options anew while the list was open.
      const at = Array.from(control.options).findIndex((option) => option === row.option || option.value === row.option.value);
      if (at < 0 || at === control.selectedIndex) return;
      control.selectedIndex = at;
      change("input");
      change("change");
    } else {
      // React watches the property; the prototype's setter goes past it, so the event counts as typed.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(control, row.option.value);
      change("input");
    }
  }

  const stop = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };

  // On the window, before any listener of the app: a press in the list is not
  // a press outside the panel that holds the control.
  function press(event: MouseEvent) {
    const target = event.target as Element;
    if (open?.list.contains(target)) {
      if (event.type !== "wheel") stop(event);
      if (event.type === "click") {
        const index = open.rows.findIndex(({ item }) => item.contains(target));
        if (index >= 0) choose(index);
      }
      return;
    }
    if (event.type === "pointerdown" && open && target !== open.control) {
      const sheet = open.list.hasAttribute("data-sheet");
      close();
      if (sheet) stop(event);
      return;
    }
    if (event.type !== "mousedown" || event.button !== 0) return;
    if (isSelect(target)) {
      event.preventDefault();
      const again = open?.control === target;
      target.focus();
      if (again) close(); else show(target);
    } else if (suggestsFor(target)) { if (open?.control === target) close(); else show(target); }
  }

  function key(event: KeyboardEvent) {
    const target = event.target;
    if (event.isComposing) return;
    if (!open) {
      if (isSelect(target) && !event.ctrlKey && !event.metaKey && (event.key === " " || event.key === "Enter" || event.key === "F4" || (event.altKey && /^Arrow(Up|Down)$/.test(event.key)))) {
        stop(event);
        show(target);
      } else if (suggestsFor(target) && event.key === "ArrowDown") { stop(event); show(target); mark(nextOption(known(), -1, "ArrowDown")); }
      return;
    }
    if (target !== open.control) { close(); return; }
    const select = open.control instanceof HTMLSelectElement;
    if (event.key === "Escape") { stop(event); close(); return; }
    if (event.key === "Tab") { if (select && open.active >= 0) choose(open.active); else close(); return; }
    if (event.key === "Enter" || (select && event.key === " " && Date.now() - typedAt > 700)) {
      if (open.active >= 0) { stop(event); choose(open.active); } else close();
      return;
    }
    if (["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(event.key) || (select && (event.key === "Home" || event.key === "End"))) {
      stop(event);
      if (event.altKey) close(); else mark(nextOption(known(), open.active, event.key));
      return;
    }
    if (!select || event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
    stop(event);
    typed = Date.now() - typedAt > 700 ? event.key : typed + event.key;
    typedAt = Date.now();
    const found = typedOption(known(), typed, open.active);
    if (found >= 0) mark(found);
  }

  const over = (event: PointerEvent) => {
    if (!open || !open.list.contains(event.target as Node)) return;
    const index = open.rows.findIndex(({ item }) => item.contains(event.target as Node));
    if (index >= 0 && index !== open.active) { open.rows[open.active]?.item.removeAttribute("data-active"); open.active = index; open.rows[index].item.dataset.active = ""; }
  };
  // Without its `list` attribute a field shows no popup of the browser's; it has it back when it loses the focus.
  const enter = (event: FocusEvent) => {
    const field = event.target;
    if (field instanceof HTMLInputElement && field.hasAttribute("list")) {
      field.dataset.suggestions = field.getAttribute("list")!;
      field.removeAttribute("list");
      field.setAttribute("aria-autocomplete", "list");
      // What it is to a screen reader while it has its `list`; it stays that.
      if (!field.hasAttribute("role")) { field.setAttribute("role", "combobox"); field.setAttribute("aria-expanded", "false"); }
      if (!field.hasAttribute("autocomplete")) field.autocomplete = "off";
    }
  };
  const leave = (event: FocusEvent) => {
    const field = event.target;
    if (open && field === open.control) close();
    if (field instanceof HTMLInputElement && field.dataset.suggestions) {
      field.setAttribute("list", field.dataset.suggestions);
      delete field.dataset.suggestions;
      for (const name of ["aria-autocomplete", "aria-expanded", "role"]) field.removeAttribute(name);
    }
  };
  const input = (event: Event) => { if (event.isTrusted && suggestsFor(event.target)) show(event.target, false); };
  // The page moves under the list: it goes. A scroll that brought the control into view is told only after the list is there.
  const scrolled = () => {
    if (!open) return;
    const { left, top } = open.control.getBoundingClientRect();
    if (Math.abs(left - open.at.left) > 1 || Math.abs(top - open.at.top) > 1) close();
  };
  const away = (event: Event) => { if (open && !(event.target instanceof Node && open.list.contains(event.target))) close(); };

  const presses = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"] as const;
  for (const name of presses) view.addEventListener(name, press, true);
  view.addEventListener("keydown", key, true);
  root.addEventListener("pointermove", over);
  root.addEventListener("focusin", enter);
  root.addEventListener("focusout", leave);
  root.addEventListener("input", input);
  view.addEventListener("scroll", scrolled, true);
  view.addEventListener("resize", away);
  view.addEventListener("blur", away);
  return () => {
    close();
    for (const name of presses) view.removeEventListener(name, press, true);
    view.removeEventListener("keydown", key, true);
    root.removeEventListener("pointermove", over);
    root.removeEventListener("focusin", enter);
    root.removeEventListener("focusout", leave);
    root.removeEventListener("input", input);
    view.removeEventListener("scroll", scrolled, true);
    view.removeEventListener("resize", away);
    view.removeEventListener("blur", away);
  };
}

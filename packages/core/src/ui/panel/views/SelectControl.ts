/**
 * Custom accessible dark dropdown for panel option rows and grouped settings.
 * Replaces native OS `<select>` popups in WebView2 so menus match WhatsForge's
 * raised dark surface, focus ring, and spacing without light-mode glare or overlap.
 */
import { h, type Node, react } from "../../host";
import { CheckIcon, ChevronIcon } from "../../icons";

export interface SelectChoice {
    value: string;
    label: string;
}

export interface SelectControlProps {
    id?: string;
    value: string;
    choices: ReadonlyArray<SelectChoice>;
    disabled?: boolean;
    ariaLabel?: string;
    className?: string;
    onChange: (value: string) => void;
}

interface SelectRefHolder {
    el: HTMLElement | null;
}

function findSelectedIndex(choices: ReadonlyArray<SelectChoice>, value: string): number {
    const idx = choices.findIndex(choice => choice.value === value);
    return idx >= 0 ? idx : 0;
}

export function SelectControl(props: SelectControlProps): Node {
    const { id, value, choices, disabled = false, ariaLabel, className, onChange } = props;
    const host = react();

    const selectedIndex = findSelectedIndex(choices, value);
    const [open, setOpen] =
        typeof host?.useState === "function"
            ? host.useState<boolean>(false)
            : ([false, () => undefined] as [boolean, (next: boolean) => void]);
    const [dropUp, setDropUp] =
        typeof host?.useState === "function"
            ? host.useState<boolean>(false)
            : ([false, () => undefined] as [boolean, (next: boolean) => void]);
    const [activeIndex, setActiveIndex] =
        typeof host?.useState === "function"
            ? host.useState<number>(selectedIndex)
            : ([selectedIndex, () => undefined] as [number, (next: number) => void]);
    const [holder] =
        typeof host?.useState === "function"
            ? host.useState<SelectRefHolder>({ el: null })
            : ([{ el: null }, () => undefined] as [SelectRefHolder, (next: SelectRefHolder) => void]);

    if (typeof host?.useEffect === "function") {
        host.useEffect(() => {
            if (!open || typeof document === "undefined") return;

            const onPointerDown = (event: Event) => {
                const target = event.target;
                if (!(target instanceof Node)) return;
                if (holder.el?.contains(target)) return;
                if (id && target instanceof Element) {
                    const labelEl = target.closest("label");
                    if (labelEl?.getAttribute("for") === id) return;
                }
                setOpen(false);
            };

            const onKeyDown = (event: KeyboardEvent) => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setOpen(false);
                    const btn = holder.el?.querySelector(".wf-select-trigger");
                    if (btn instanceof HTMLElement) btn.focus();
                }
            };

            document.addEventListener("pointerdown", onPointerDown, true);
            document.addEventListener("keydown", onKeyDown, true);
            return () => {
                document.removeEventListener("pointerdown", onPointerDown, true);
                document.removeEventListener("keydown", onKeyDown, true);
            };
        }, [open, holder, id]);
    }

    const computeDropUp = (el: HTMLElement | null): boolean => {
        if (!el || typeof window === "undefined" || typeof el.getBoundingClientRect !== "function") {
            return false;
        }
        const rect = el.getBoundingClientRect();
        const estimatedHeight = Math.min(choices.length * 40 + 16, 248);
        const spaceBelow = window.innerHeight - rect.bottom;
        const spaceAbove = rect.top;
        return spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
    };

    const openMenu = (targetEl?: HTMLElement | null) => {
        if (disabled || choices.length === 0) return;
        setActiveIndex(findSelectedIndex(choices, value));
        setDropUp(computeDropUp(targetEl ?? holder.el));
        setOpen(true);
    };

    const selectChoice = (choice: SelectChoice) => {
        setOpen(false);
        if (choice.value !== value) {
            onChange(choice.value);
        }
    };

    const selected = choices[selectedIndex] ?? choices[0];
    const baseId = id ?? "wf-select";
    const listboxId = `${baseId}-listbox`;
    const safeActive = choices.length > 0 ? Math.max(0, Math.min(activeIndex, choices.length - 1)) : -1;
    const activeOptionId = open && safeActive >= 0 ? `${baseId}-opt-${safeActive}` : undefined;

    const wrapClass = [
        "wf-select-wrap",
        className ?? "",
        open ? "is-open" : "",
        open && dropUp ? "is-drop-up" : "",
        disabled ? "is-disabled" : ""
    ]
        .filter(Boolean)
        .join(" ");

    return h(
        "div",
        {
            className: wrapClass,
            ref: (el: HTMLElement | null) => {
                holder.el = el;
            }
        },
        h(
            "button",
            {
                id,
                type: "button",
                className: "wf-select-trigger",
                role: "combobox",
                "aria-label": ariaLabel,
                "aria-expanded": open,
                "aria-haspopup": "listbox",
                "aria-controls": listboxId,
                "aria-activedescendant": activeOptionId,
                disabled,
                onClick: (event: { currentTarget?: HTMLElement | null }) => {
                    if (disabled) return;
                    if (open) setOpen(false);
                    else openMenu(event?.currentTarget ?? holder.el);
                },
                onKeyDown: (event: KeyboardEvent & { currentTarget?: HTMLElement | null }) => {
                    if (disabled || choices.length === 0) return;
                    if (event.key === "ArrowDown") {
                        event.preventDefault();
                        if (!open) {
                            openMenu(event.currentTarget ?? holder.el);
                        } else {
                            setActiveIndex((safeActive + 1) % choices.length);
                        }
                    } else if (event.key === "ArrowUp") {
                        event.preventDefault();
                        if (!open) {
                            openMenu(event.currentTarget ?? holder.el);
                        } else {
                            setActiveIndex((safeActive - 1 + choices.length) % choices.length);
                        }
                    } else if (event.key === "Home" && open) {
                        event.preventDefault();
                        setActiveIndex(0);
                    } else if (event.key === "End" && open) {
                        event.preventDefault();
                        setActiveIndex(choices.length - 1);
                    } else if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        if (!open) {
                            openMenu(event.currentTarget ?? holder.el);
                        } else if (safeActive >= 0 && choices[safeActive]) {
                            selectChoice(choices[safeActive]);
                        }
                    } else if (event.key === "Escape" && open) {
                        event.preventDefault();
                        event.stopPropagation?.();
                        setOpen(false);
                    } else if (event.key === "Tab" && open) {
                        setOpen(false);
                    }
                }
            },
            h("span", { className: "wf-select-trigger-label" }, selected?.label ?? String(value)),
            h(
                "span",
                { className: "wf-select-chevron", "aria-hidden": true },
                ChevronIcon({ size: 13, direction: "down" })
            )
        ),
        open
            ? h(
                  "div",
                  {
                      id: listboxId,
                      className: "wf-select-menu",
                      role: "listbox",
                      "aria-label": ariaLabel
                  },
                  choices.map((choice, idx) => {
                      const isSelected = choice.value === value;
                      const isHighlighted = idx === safeActive;
                      const optionClass = [
                          "wf-select-option",
                          isSelected ? "is-selected" : "",
                          isHighlighted ? "is-active" : ""
                      ]
                          .filter(Boolean)
                          .join(" ");
                      return h(
                          "button",
                          {
                              key: choice.value,
                              id: `${baseId}-opt-${idx}`,
                              type: "button",
                              className: optionClass,
                              role: "option",
                              "aria-selected": isSelected,
                              onMouseEnter: () => setActiveIndex(idx),
                              onMouseDown: (event: MouseEvent) => event.preventDefault?.(),
                              onClick: () => selectChoice(choice)
                          },
                          h("span", { className: "wf-select-option-label" }, choice.label),
                          isSelected
                              ? h(
                                    "span",
                                    { className: "wf-select-option-check", "aria-hidden": true },
                                    CheckIcon({ size: 14 })
                                )
                              : null
                      );
                  })
              )
            : null
    );
}

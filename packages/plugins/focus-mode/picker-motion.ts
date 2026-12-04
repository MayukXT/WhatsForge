import { gsap } from "gsap";

/** Animations belong to one picker. Disabling the plugin releases every target. */
export function createPickerMotion(root: HTMLElement, surface: HTMLElement, scroll: HTMLElement) {
    const preference = window.matchMedia?.("(prefers-reduced-motion: no-preference)");
    let presence: gsap.core.Tween | undefined;
    let layout: gsap.core.Timeline | undefined;
    let panes: gsap.core.Timeline | undefined;
    let outgoing: HTMLElement | undefined;
    let firstOpen = true;

    function finishPaneChange() {
        panes?.progress(1).kill();
        panes = undefined;
        outgoing?.remove();
        outgoing = undefined;
    }

    function finishMotion() {
        layout?.progress(1).kill();
        finishPaneChange();
        presence?.progress(1);
    }

    const onPreference = () => {
        if (!preference?.matches) finishMotion();
    };
    preference?.addEventListener("change", onPreference);

    return {
        setOrigin(trigger: HTMLElement) {
            if (!firstOpen) return;
            const anchor = trigger.getBoundingClientRect();
            const rect = root.getBoundingClientRect();
            const x = gsap.utils.clamp(0, rect.width, anchor.left + anchor.width / 2 - rect.left);
            const y = gsap.utils.clamp(0, rect.height, anchor.top + anchor.height / 2 - rect.top);
            root.style.transformOrigin = `${x}px ${y}px`;
        },
        show(open: boolean, animate: boolean, onFinish?: () => void) {
            presence?.kill();
            if (!animate || !preference?.matches) {
                if (presence) gsap.set(root, { clearProps: "transform,opacity" });
                firstOpen = false;
                onFinish?.();
                return;
            }
            const hidden = { opacity: 0, x: -6, scale: 0.97 };
            if (firstOpen) gsap.set(root, hidden);
            firstOpen = false;
            presence = gsap.to(root, {
                ...(open ? { opacity: 1, x: 0, scale: 1 } : hidden),
                duration: open ? 0.2 : 0.14,
                ease: "power3.out",
                ...(open ? { clearProps: "opacity,transform" } : {}),
                ...(onFinish ? { onComplete: onFinish } : {})
            });
        },
        visibleHeight(animate: boolean) {
            if (!animate || !preference?.matches) return 0;
            return surface.offsetHeight * Number(gsap.getProperty(surface, "scaleY"));
        },
        fit(previousHeight: number) {
            if (!previousHeight) {
                layout?.progress(1).kill();
                return;
            }
            const height = surface.offsetHeight;
            if (!height) return;
            if (Math.abs(previousHeight - height) < 0.5) return;
            layout?.kill();
            // Only the backing tile scales. Text and controls travel at their native size.
            layout = gsap.timeline({
                defaults: { duration: 0.22, ease: "power3.out", clearProps: "transform" }
            });
            layout
                .fromTo(surface, { scaleY: previousHeight / height }, { scaleY: 1 }, 0)
                .fromTo(scroll, { y: height - previousHeight }, { y: 0 }, 0);
        },
        changePane(
            previous: HTMLElement | undefined,
            next: HTMLElement,
            direction: number,
            animate: boolean
        ) {
            // Keep at most one outgoing pane, even if another tab is clicked mid-crossfade.
            panes?.kill();
            outgoing?.remove();
            outgoing = previous;
            if (!previous || !direction || !animate || !preference?.matches) {
                previous?.remove();
                outgoing = undefined;
                return;
            }
            previous.inert = true;
            previous.setAttribute("aria-hidden", "true");
            previous.classList.add("wf-fp-leaving");
            panes = gsap.timeline({
                onComplete: () => {
                    previous.remove();
                    outgoing = undefined;
                }
            });
            panes
                .to(previous, { x: -direction * 10, opacity: 0, duration: 0.09, ease: "power2.out" }, 0)
                .fromTo(
                    next,
                    { x: direction * 12, opacity: 0 },
                    {
                        x: 0,
                        opacity: 1,
                        duration: 0.16,
                        ease: "power2.out",
                        clearProps: "transform,opacity"
                    },
                    0.035
                );
        },
        dispose() {
            preference?.removeEventListener("change", onPreference);
            presence?.kill();
            layout?.kill();
            panes?.kill();
            outgoing?.remove();
        }
    };
}

/**
 * Icons drawn the way WhatsApp draws its own: a 24x24 box, `currentColor`, a
 * `<title>` for screen readers, and nothing else. Colour and size come from the
 * rail, so there is no palette here to drift out of step with the theme.
 */
import { h, type Node } from "./host";

interface IconProps {
    /** WDS passes a size through for a few surfaces; the rail uses 24. */
    size?: number;
}

/**
 * The sidebar mark: a bold W.
 *
 * Deliberately *not* the WhatsForge product logo. That mark is a charcoal gear
 * wrapped around a green flame, which is three colours and a lot of detail — it
 * survives at 256px on an installer and dies at 20px in a monochrome rail. The
 * rail gets a single-weight letter instead, in the same stroke language as the
 * icons either side of it.
 */
export function ForgeMark(props?: IconProps): Node {
    const size = props?.size ?? 24;
    return h(
        "svg",
        {
            viewBox: "0 0 24 24",
            width: size,
            height: size,
            preserveAspectRatio: "xMidYMid meet",
            fill: "none",
            "aria-hidden": true
        },
        h("title", null, "WhatsForge"),
        h("path", {
            // Slightly narrow shoulders and a middle peak that stops short of the
            // outer ones, so it still reads as a W and not as two V shapes.
            d: "M3.4 5.4 7.7 18.6 12 10.2 16.3 18.6 20.6 5.4",
            fill: "none",
            stroke: "currentColor",
            strokeWidth: 2.5,
            strokeLinecap: "round",
            strokeLinejoin: "round"
        })
    );
}

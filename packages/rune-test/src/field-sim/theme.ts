/**
 * The live canvas borrows the panel's colours instead of defining its own.
 *
 * Resolve once on mount (and on focus or colour-scheme changes): the canvas
 * reads the inherited text colour and the first opaque background above it,
 * then derives the few shades the three demos need. Never per frame.
 */

export type Rgb = readonly [number, number, number];

export type Palette = {
  /** Body text: the E's blocks, and the bevel's brightest rim. */
  readonly ink: Rgb;
  /** Loose blocks, and the app's accent. */
  readonly accent: Rgb;
  /** A raised surface: the bevel tiles' faces. */
  readonly surface: Rgb;
  /** A weaker ink: bevel highlights and the specular glow. */
  readonly lift: Rgb;
};

export function css(color: Rgb, alpha = 1): string {
  const [r, g, b] = color;
  if (alpha >= 1) return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
}

/** A colour scaled by k, clamped to a real channel range. */
export function shade(color: Rgb, k: number): Rgb {
  return [
    Math.min(255, Math.max(0, color[0] * k)),
    Math.min(255, Math.max(0, color[1] * k)),
    Math.min(255, Math.max(0, color[2] * k)),
  ];
}

export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

type Parsed = { rgb: Rgb; alpha: number };

function parse(input: string): Parsed | undefined {
  const match = /rgba?\(([^)]+)\)/i.exec(input);
  if (!match) return undefined;
  const parts = match[1]!.split(/[,\s/]+/).filter(Boolean);
  if (parts.length < 3) return undefined;

  const channel = (part: string): number => {
    const value = Number.parseFloat(part);
    if (!Number.isFinite(value)) return 0;
    return part.endsWith("%") ? (value / 100) * 255 : value;
  };
  const alphaPart = parts[3];
  const alpha = alphaPart === undefined
    ? 1
    : (() => {
        const value = Number.parseFloat(alphaPart);
        if (!Number.isFinite(value)) return 1;
        return alphaPart.endsWith("%") ? value / 100 : value;
      })();

  return { rgb: [channel(parts[0]!), channel(parts[1]!), channel(parts[2]!)], alpha };
}

function luminance(color: Rgb): number {
  return (0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]) / 255;
}

/** The first ancestor (or self) painted with a background that can be seen through. */
function background(element: Element): Rgb | undefined {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const found = parse(getComputedStyle(node).backgroundColor);
    if (found && found.alpha > 0.5) return found.rgb;
  }
  return undefined;
}

export function resolvePalette(element: Element): Palette {
  const ink = parse(getComputedStyle(element).color)?.rgb ?? [127, 127, 127];
  const dark = luminance(ink) > 0.5;
  const base = background(element) ?? (dark ? [26, 28, 32] : [248, 248, 249]);

  return {
    ink,
    accent: [90, 160, 240],
    surface: mix(base, ink, dark ? 0.12 : 0.08),
    lift: mix(base, ink, dark ? 0.62 : 0.55),
  };
}

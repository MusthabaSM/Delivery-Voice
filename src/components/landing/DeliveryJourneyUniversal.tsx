/**
 * DeliveryJourney — adaptation of Nearby Walk, designed & built by Aakash Mehra.
 * Original reference: https://aakashmehra.com/ref/nearbywalk
 * Illustrative streetscape only; not live route geometry or persisted observations.
 * Check the original source's license/permission before public redistribution.
 */
"use client";

import { useEffect, useRef, useState, type CSSProperties, type JSX, type ReactNode } from "react";

const cn = (...classes: (string | false | undefined | null)[]) => classes.filter(Boolean).join(" ");

export type DeliveryPlace = {
  id: "bakery" | "pharmacy" | "junction" | "tree" | "customer";
  name: string;
  label: string;
  cue: string;
};

export type DeliveryJourneyProps = {
  places?: DeliveryPlace[];
  origin?: string;
  ariaLabel?: string;
  hint?: string | null;
  theme?: NearbyWalkTheme;
  defaultTheme?: NearbyWalkTheme;
  onThemeChange?: (theme: NearbyWalkTheme) => void;
  showThemes?: boolean;
  cursorEffect?: boolean;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
};

// Each theme: a label, the dot colour, and the CSS variables (without the --nw- prefix).
export const THEMES = {
  classic: {
    label: "Classic",
    dot: "#d9c48a",
    vars: {
      page: "#f8fafc",
      page2: "#f8fafc",
      bg: "#ffffff",
      wall: "#ffffff",
      ink: "#1f2a44",
      roof: "#1f2a44",
      stone: "#eff0f2",
      hill: "#edeef0",
      win: "#e9eaec",
      cloud: "#f2f2f4",
      "cloud-line": "#bcbfc7",
      sun: "#f1dfa0",
      beacon: "#f1dfa0",
      fg: "#161a14",
      muted: "#5c6358",
      pin: "#1f2a44",
      "pin-text": "#fff3c8",
      walker: "#2563eb",
      route: "#2563eb",
      ground: "#1f2a44",
      bg2: "#ffffff",
      lamp: "#ffe3a070",
      lamp2: "#ffffff00",
      trail: "#1f2a4470",
      glow: "#f1dfa000",
      shadow: "#161a1447",
      stroke: "1.8",
      thin: "1.2",
    },
  },
  night: {
    label: "Night",
    dot: "#1b2747",
    vars: {
      page: "#0e1626",
      page2: "#0e1626",
      bg: "#16213a",
      wall: "#1c2946",
      ink: "#d6e0f5",
      roof: "#9fb1da",
      stone: "#293652",
      hill: "#2b3854",
      win: "#2f3b58",
      cloud: "#273450",
      "cloud-line": "#546078",
      sun: "#ffc861",
      beacon: "#ffc861",
      fg: "#eef3fd",
      muted: "#93a3c4",
      pin: "#ffc861",
      "pin-text": "#0e1626",
      walker: "#ffc861",
      route: "#d6e0f5",
      ground: "#d6e0f5",
      bg2: "#16213a",
      lamp: "#ffd27a2a",
      lamp2: "#ffcf7a66",
      trail: "#ffc861b0",
      glow: "#ffc861",
      shadow: "#00000099",
      stroke: "1.8",
      thin: "1.2",
    },
  },
  // Golden hour: the buildings keep their Classic colours; the sky, sun, ground and light change.
  sunset: {
    label: "Sunset",
    dot: "linear-gradient(#c9c5de, #fbc8a0)",
    vars: {
      page: "#f6e2d3",
      page2: "#efc9b2",
      bg: "#fdd4b2",
      bg2: "#c9c5de",
      wall: "#ffffff",
      ink: "#1f2a44",
      roof: "#1f2a44",
      stone: "#eff0f2",
      hill: "#c48b78",
      win: "#e9eaec",
      cloud: "#fde4cc",
      "cloud-line": "#e3a985",
      sun: "#ffb547",
      beacon: "#f2711c",
      ground: "#7a4a3a",
      fg: "#3d2418",
      muted: "#74503f",
      pin: "#1f2a44",
      "pin-text": "#ffd9a8",
      walker: "#e0553b",
      route: "#c9472f",
      lamp: "#ffd08a85",
      lamp2: "#ffb54730",
      trail: "#e0553ba0",
      glow: "#f2711c",
      shadow: "#7a3b2a52",
      stroke: "1.8",
      thin: "1.2",
    },
  },
  // Ink painting on hanji: near-black lines, paper fills, grey washes, one vermilion seal accent.
  ink: {
    label: "Ink",
    dot: "radial-gradient(circle, #c8402f 0 24%, #1d1b19 28%)",
    vars: {
      page: "#f4efe6",
      page2: "#f4efe6",
      bg: "#faf7f1",
      wall: "#faf7f1",
      ink: "#1d1b19",
      roof: "#66615a",
      stone: "#ebe5da",
      hill: "#d8d0c3",
      win: "#f1ebe1",
      cloud: "#f4efe6",
      "cloud-line": "#b9b2a6",
      sun: "#e3d8c5",
      beacon: "#c8402f",
      fg: "#1d1b19",
      muted: "#6f685e",
      pin: "#c8402f",
      "pin-text": "#faf7f1",
      walker: "#c8402f",
      route: "#1d1b19",
      ground: "#1d1b19",
      bg2: "#faf7f1",
      lamp: "#fffdf890",
      lamp2: "#ffffff00",
      trail: "#c8402f80",
      glow: "#c8402f00",
      shadow: "#1d1b1926",
      stroke: "2.1",
      thin: "0.9",
    },
  },
};
export type NearbyWalkTheme = keyof typeof THEMES;
const THEME_IDS = Object.keys(THEMES) as NearbyWalkTheme[];
const themeVars = (t: NearbyWalkTheme) =>
  Object.fromEntries(Object.entries(THEMES[t].vars).map(([k, v]) => [`--nw-${k}`, v])) as CSSProperties;

// Illustrative, location-independent landmark categories; not live map data.
export const DEFAULT_PLACES: DeliveryPlace[] = [
  { id: "bakery", name: "Local Shop", label: "Recognizable place", cue: "Use familiar places" },
  { id: "pharmacy", name: "Known Landmark", label: "Shared knowledge", cue: "Learn from riders" },
  { id: "junction", name: "Turning Point", label: "Contextual guidance", cue: "Hear the next turn" },
  { id: "tree", name: "Local Landmark", label: "Reusable knowledge", cue: "Reuse local knowledge" },
  { id: "customer", name: "Destination", label: "Entrance guidance", cue: "Find the right entrance" },
];

const W = 1200;
const FLIP = `translate(${W},0) scale(-1,1)`; // original cloud artwork
const ROUTE = "M100 262 C100 274 112 279 130 279 L1060 279 Q1080 279 1080 262";

const LAYOUT: Record<DeliveryPlace["id"], {
  i: number;
  x: number;
  hit: [number, number, number, number];
  lbl: [number, number, "middle"];
}> = {
  bakery: { i: 1, x: 280, hit: [190, 90, 180, 174], lbl: [280, 113, "middle"] },
  pharmacy: { i: 2, x: 480, hit: [385, 82, 190, 182], lbl: [480, 98, "middle"] },
  junction: { i: 3, x: 680, hit: [590, 100, 180, 164], lbl: [680, 125, "middle"] },
  tree: { i: 4, x: 870, hit: [785, 70, 170, 194], lbl: [870, 89, "middle"] },
  customer: { i: 0, x: 1080, hit: [975, 65, 210, 199], lbl: [1080, 88, "middle"] },
};

const d = (i: number) => ({ "--d": `${i === 0 ? 0 : 850 + (i - 1) * 220}ms` }) as CSSProperties;

// All new illustrations use local x coordinates; y=262 is the ground.
// Drawings are not mirrored so storefront lettering stays readable.
function Pickup() {
  return (
    <>
      <rect className="nw-wall" x="-67" y="153" width="134" height="109" />
      <path className="nw-roof" d="M-75 153L0 113 75 153Z" />
      <rect className="nw-stone" x="-57" y="164" width="114" height="23" rx="3" />
      <text className="nw-shop-sign" x="0" y="180" textAnchor="middle">PICKUP</text>
      <rect className="nw-door" x="-23" y="196" width="46" height="66" rx="2" />
      <path className="nw-package" d="M-16 222H16V248H-16Z" />
      <path className="nw-thin" d="M0 222V248M-16 231H16" />
      <rect className="nw-win" x="-53" y="200" width="21" height="22" rx="2" />
      <rect className="nw-lit" x="32" y="200" width="21" height="22" rx="2" />
    </>
  );
}

function Bakery() {
  return (
    <>
      <rect className="nw-wall" x="-64" y="163" width="128" height="99" />
      <rect className="nw-stone" x="-64" y="148" width="128" height="26" rx="3" />
      <text className="nw-shop-sign" x="0" y="166" textAnchor="middle">SHOP</text>
      <path className="nw-wall" d="M-68 174H68L76 193H-76Z" />
      {[-68,-34,0,34].map((x,i) => (
        <path key={x} className={i % 2 === 0 ? "nw-awning" : "nw-wall"} d={`M${x} 174h17l2 19h-20Z`} />
      ))}
      <rect className="nw-win" x="-53" y="201" width="70" height="42" rx="3" />
      <path className="nw-thin" d="M-53 225H17M-31 201V243M-8 201V243" />
      <rect className="nw-door" x="29" y="201" width="23" height="61" rx="2" />
    </>
  );
}

function Pharmacy() {
  return (
    <>
      <rect className="nw-wall" x="-72" y="150" width="144" height="112" />
      <rect className="nw-pharmacy-sign" x="-77" y="128" width="154" height="34" rx="5" />
      <path className="nw-cross" d="M-57 136h8v7h7v8h-7v7h-8v-7h-7v-8h7Z" />
      <text className="nw-pharmacy-text" x="14" y="150" textAnchor="middle">PHARMACY</text>
      <path className="nw-line" d="M-72 177H72" />
      <rect className="nw-win" x="-58" y="188" width="78" height="52" rx="3" />
      <path className="nw-thin" d="M-32 188V240M-6 188V240M-58 214H20" />
      <rect className="nw-door" x="32" y="188" width="28" height="74" rx="2" />
      <circle cx="37" cy="224" r="2" fill="var(--nw-wall)" />
    </>
  );
}

function Junction() {
  return (
    <>
      <path className="nw-line" d="M0 179V262M-23 262H23" />
      <rect className="nw-road-sign" x="-65" y="159" width="130" height="40" rx="5" />
      <path className="nw-sign-arrow" d="M-40 186V172H-14M-21 165L-14 172-21 179" />
      <text className="nw-pharmacy-text" x="23" y="184" textAnchor="middle">TURN</text>
      <path className="nw-thin" d="M-70 248H-35M35 248H70" />
    </>
  );
}

function LocalTree() {
  return (
    <>
      <path className="nw-tree-trunk" d="M-14 262L-11 193 -42 164 -29 159 -4 178 12 152 22 159 10 195 17 262Z" />
      <path className="nw-tree" d="M-60 194C-91 174-77 139-52 137C-50 112-12 102 8 123C35 111 62 132 60 151C87 166 79 197 48 203C30 215 10 203-1 201C-20 215-45 210-60 194Z" />
      <path className="nw-thin" d="M-43 198V251M42 200V249M57 199V235" />
      <path className="nw-thin" d="M-43 258H-25M27 258H50" />
    </>
  );
}

function CustomerHouse() {
  return (
    <>
      <rect className="nw-wall" x="-70" y="161" width="140" height="101" />
      <path className="nw-roof" d="M-79 161L0 110 79 161Z" />
      <rect className="nw-win" x="-50" y="178" width="31" height="31" rx="2" />
      <rect className="nw-lit" x="19" y="178" width="31" height="31" rx="2" />
      <path className="nw-thin" d="M-35 178V209M-50 193H-19M34 178V209M19 193H50" />
      <rect className="nw-entrance-gate" x="-30" y="218" width="60" height="44" rx="3" />
      <path className="nw-gate-lines" d="M-15 219V262M0 219V262M15 219V262M-30 238H30" />
      <rect className="nw-stone" x="-85" y="229" width="12" height="33" />
      <rect className="nw-stone" x="73" y="229" width="12" height="33" />
    </>
  );
}

const DRAW: Record<DeliveryPlace["id"], () => JSX.Element> = {
  bakery: Bakery, pharmacy: Pharmacy, junction: Junction, tree: LocalTree, customer: CustomerHouse,
};

export function DeliveryJourney({
  places = DEFAULT_PLACES,
  origin = "Pickup Point",
  ariaLabel,
  hint = null,
  theme,
  defaultTheme = "classic",
  onThemeChange,
  showThemes = false,
  cursorEffect = false,
  children,
  className,
  style,
}: DeliveryJourneyProps) {
  const [ownTheme, setOwnTheme] = useState(defaultTheme);
  const current = theme ?? ownTheme;
  const pick = (t: NearbyWalkTheme) => {
    if (theme === undefined) setOwnTheme(t);
    onThemeChange?.(t);
  };
  const ref = useRef(null as HTMLDivElement | null); // the card: the entrance plays when it is in view
  const list = places.filter((p) => DRAW[p.id]);

  // Comes in when it scrolls into view and resets once fully out of view, so it replays.
  // Hidden states only apply once JS has "armed" it with motion allowed; otherwise all is shown.
  const [shown, setShown] = useState(false);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) {
      setShown(true);
      return;
    }
    setArmed(true);
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.intersectionRatio >= 0.3) setShown(true);
        else if (!e.isIntersecting) setShown(false);
      },
      { threshold: [0, 0.3] },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Hover (mouse), keyboard focus or a tap picks a landmark: it bounces once and its second line
  // swaps from the landmark category to its navigation benefit. The pointer only meets the static, invisible hit rect,
  // so the bounce can't move the landmark out from under the pointer and re-trigger itself.
  const [active, setActive] = useState(null as string | null);
  const touch = useRef(false);
  const off = (id: string) => setActive((a) => (a === id ? null : a));
  const toggle = (id: string) => setActive((a) => (a === id ? null : id));

  // The origin pin grows to fit its label (measured once fonts are in), never narrower than 120.
  const pinText = useRef(null as SVGTextElement | null);
  const [pinW, setPinW] = useState(120);
  useEffect(() => {
    const fit = () => pinText.current && setPinW(Math.max(120, Math.ceil(pinText.current.getComputedTextLength()) + 28));
    fit();
    document.fonts?.ready.then(fit);
  }, [origin]);

  // Cursor light: one rAF loop eases the light towards the pointer and drags a short trail of dots
  // behind it, writing only CSS variables and transforms. It sleeps once everything has caught up.
  useEffect(() => {
    const card = ref.current;
    if (!cursorEffect || !card || !matchMedia("(hover: hover) and (prefers-reduced-motion: no-preference)").matches) return;
    const dots = Array.from(card.querySelectorAll(".nw-dot")) as HTMLElement[];
    const hist: number[][] = [];
    let tx = 0,
      ty = 0,
      x = 0,
      y = 0,
      raf = 0,
      idle = 0,
      inside = false;
    const tick = () => {
      const dx = tx - x,
        dy = ty - y;
      x += dx * 0.2;
      y += dy * 0.2;
      hist.unshift([x, y]);
      hist.length = Math.min(hist.length, dots.length * 2);
      const [ox, oy] = hist[hist.length - 1];
      const spread = Math.hypot(x - ox, y - oy);
      card.style.setProperty("--mx", `${x}px`);
      card.style.setProperty("--my", `${y}px`);
      card.style.setProperty("--nw-trail-o", String(Math.min(1, spread / 50)));
      dots.forEach((dot, k) => {
        const [px, py] = hist[Math.min(k * 2, hist.length - 1)];
        dot.style.transform = `translate3d(${px}px,${py}px,0) scale(${1 - (k / dots.length) * 0.6})`;
      });
      idle = Math.abs(dx) + Math.abs(dy) < 0.3 && spread < 0.5 ? idle + 1 : 0;
      raf = idle > 2 ? 0 : requestAnimationFrame(tick);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const r = card.getBoundingClientRect();
      tx = e.clientX - r.left;
      ty = e.clientY - r.top;
      if (!inside) {
        inside = true;
        x = tx;
        y = ty;
        hist.length = 0;
        card.dataset.lamp = "";
      }
      if (!raf) raf = requestAnimationFrame(tick);
    };
    const leave = () => {
      inside = false;
      delete card.dataset.lamp;
    };
    card.addEventListener("pointermove", move, { passive: true });
    card.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(raf);
      card.removeEventListener("pointermove", move);
      card.removeEventListener("pointerleave", leave);
    };
  }, [cursorEffect]);

  return (
    <section
      data-nearby-walk=""
      data-armed={armed || undefined}
      data-shown={shown || undefined}
      className={cn("flex w-full flex-col items-center justify-center gap-3 font-sans text-[var(--nw-fg)]", className)}
      style={{ ...themeVars(current), ...style }}
    >
      <style>{CSS}</style>
      {hint && (
        <p className="m-0 text-center text-[13.5px] leading-5 font-medium tracking-[0.01em] text-[var(--nw-muted)]">{hint}</p>
      )}
      <div
        ref={ref}
        className="nw-card relative isolate w-full max-w-[1200px]"
      >
        {cursorEffect && <div className="nw-fx nw-lamp" aria-hidden="true" />}
        <svg
          className="relative z-[1] block h-auto w-full overflow-visible"
          viewBox={`0 0 ${W} 300`}
          role="group"
          aria-label={ariaLabel ?? `Illustrative delivery from ${origin} via ${list.map((p) => p.name).join(", ")}`}
        >
          {/* clouds drift slowly */}
          <g transform={FLIP} aria-hidden="true">
            <path className="nw-cloud nw-cloudA" d="M300 58a14 14 0 0 1 26-6a11 11 0 0 1 19 8h-45z" />
            <path className="nw-cloud nw-cloudB" d="M820 44a16 16 0 0 1 30-7a12 12 0 0 1 21 9h-51z" />
          </g>

          {list.map((p) => {
            const { i, x, hit, lbl } = LAYOUT[p.id];
            const Draw = DRAW[p.id];
            const [lx, ly, anchor] = lbl;
            const on = active === p.id;
            const walk = p.label;
            const dist = p.cue;
            return (
              <g
                key={p.id}
                className="nw-spot"
                tabIndex={0}
                role="button"
                aria-label={`${p.name}, ${walk}, ${dist}`}
                aria-pressed={on}
                data-active={on || undefined}
                onPointerDown={(e) => (touch.current = e.pointerType !== "mouse")}
                onPointerEnter={(e) => e.pointerType === "mouse" && setActive(p.id)}
                onPointerLeave={(e) => e.pointerType === "mouse" && off(p.id)}
                onClick={() => touch.current && toggle(p.id)}
                onFocus={(e) => e.currentTarget.matches(":focus-visible") && setActive(p.id)}
                onBlur={() => off(p.id)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle(p.id))}
              >
                <rect className="nw-hit" x={hit[0]} y={hit[1]} width={hit[2]} height={hit[3]} />
                <g className="nw-bob">
                  <g className="nw-rise" style={d(i)}>
                    <g transform={`translate(${x},0)`}>
                      <Draw />
                    </g>
                  </g>
                </g>
                <g className="nw-lbl" style={d(i)}>
                  <text x={lx} y={ly} textAnchor={anchor} className="nw-name">
                    {p.name}
                  </text>
                  <text x={lx} y={ly + 16} textAnchor={anchor} className="nw-dist nw-km">
                    {dist}
                  </text>
                  <text x={lx} y={ly + 16} textAnchor={anchor} className="nw-dist nw-walk">
                    {walk}
                  </text>
                </g>
              </g>
            );
          })}

          {/* your place (foreground), with a pin carrying its name */}
          <g className="nw-rise" style={d(0)}>
            <g transform="translate(100,0)">
              <Pickup />
            </g>
            <g className="nw-pin">
              <rect x={100 - pinW / 2} y="56" width={pinW} height="26" rx="13" />
              <path d="M94 82L100 90L106 82Z" />
              <text ref={pinText} x="100" y="74" textAnchor="middle">
                {origin}
              </text>
            </g>
          </g>

          {/* ground, drawn from the pickup side */}
          <path className="nw-ground" d={`M0 262H${W}`} />
          {/* two illustrative rider markers follow the schematic route */}
          <path className="nw-route" d={ROUTE} />
          <circle className="nw-walker" r="4" style={{ offsetPath: `path("${ROUTE}")` }} />
          <circle className="nw-walker nw-walker2" r="4" style={{ offsetPath: `path("${ROUTE}")` }} />
        </svg>
        {cursorEffect && (
          <>
            <div className="nw-fx nw-lamp2" aria-hidden="true" />
            <div className="nw-fx nw-trail" aria-hidden="true">
              {Array.from({ length: 10 }, (_, k) => (
                <span key={k} className="nw-dot" style={{ opacity: `calc(var(--nw-trail-o, 0) * ${1 - k / 10})` }} />
              ))}
            </div>
          </>
        )}
      </div>
      <div className="nw-mobile-labels grid w-full max-w-[1200px] grid-cols-2 gap-2 sm:hidden">
        {list.map((p) => (
          <button key={p.id} type="button" aria-pressed={active === p.id} onClick={() => toggle(p.id)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-sm min-h-11">
            <span className="block font-semibold">{p.name}</span>
            <span className="block text-xs text-[var(--nw-muted)]">{active === p.id ? p.cue : p.label}</span>
          </button>
        ))}
      </div>
      {showThemes && (
        <div role="group" aria-label="Colour theme" className="flex justify-center gap-2.5">
          {THEME_IDS.map((t) => (
            <button
              key={t}
              type="button"
              aria-label={`Theme: ${THEMES[t].label}`}
              aria-pressed={current === t}
              title={THEMES[t].label}
              onClick={() => pick(t)}
              className={cn(
                "grid size-7 cursor-pointer place-items-center rounded-full outline-none transition-shadow duration-300",
                "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nw-ink)]",
                current === t && "shadow-[0_0_0_1.5px_var(--nw-ink)]",
              )}
            >
              <span
                className="size-4 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.18)] transition-transform duration-200 hover:scale-110"
                style={{ background: THEMES[t].dot }}
              />
            </button>
          ))}
        </div>
      )}
      {children}
    </section>
  );
}

export default DeliveryJourney;

// Scoped to [data-nearby-walk]; keyframes prefixed nw-. The colour variables are registered
// with @property so a theme switch crossfades every fill and stroke that uses them.
const VARS = Object.keys(THEMES.classic.vars);
const NUMS = ["stroke", "thin"];
const CSS = `
${VARS.map((k) =>
  NUMS.includes(k)
    ? `@property --nw-${k}{syntax:"<number>";inherits:true;initial-value:1.8}`
    : `@property --nw-${k}{syntax:"<color>";inherits:true;initial-value:transparent}`,
).join("\n")}
[data-nearby-walk]{background:transparent}
[data-nearby-walk]{--nw-ease:cubic-bezier(0.22,1,0.36,1);transition:${VARS.map((k) => `--nw-${k} .6s ease`).join(",")}}
[data-nearby-walk] .nw-card{background:transparent;box-shadow:none}
[data-nearby-walk] .nw-card{--mx:-999px;--my:-999px}
[data-nearby-walk] .nw-fx{display:none;position:absolute;inset:0;pointer-events:none;opacity:0;transition:opacity .45s ease}
@media (hover:hover) and (prefers-reduced-motion:no-preference){[data-nearby-walk] .nw-fx{display:block}}
[data-nearby-walk] .nw-card[data-lamp] .nw-fx{opacity:1}
[data-nearby-walk] .nw-lamp{z-index:0;background:radial-gradient(220px circle at var(--mx) var(--my),var(--nw-lamp),transparent 70%)}
[data-nearby-walk] .nw-lamp2{z-index:2;mix-blend-mode:soft-light;background:radial-gradient(160px circle at var(--mx) var(--my),var(--nw-lamp2),transparent 70%)}
[data-nearby-walk] .nw-trail{z-index:2}
[data-nearby-walk] .nw-dot{position:absolute;left:-3.5px;top:-3.5px;width:7px;height:7px;border-radius:50%;background:var(--nw-trail);will-change:transform}
[data-nearby-walk] .nw-spot{cursor:pointer;outline:none}
[data-nearby-walk] .nw-hit{fill:transparent;pointer-events:all}
[data-nearby-walk] .nw-spot>:not(.nw-hit){pointer-events:none}
[data-nearby-walk] .nw-spot:focus-visible .nw-name{text-decoration:underline;text-underline-offset:3px}
[data-nearby-walk] .nw-bob{transform-box:fill-box;transform-origin:center bottom}
[data-nearby-walk] .nw-km,[data-nearby-walk] .nw-walk{transition:opacity .3s var(--nw-ease),filter .3s var(--nw-ease)}
[data-nearby-walk] .nw-km,[data-nearby-walk] .nw-spot[data-active] .nw-walk{opacity:0;filter:blur(3px)}
[data-nearby-walk] .nw-spot[data-active] .nw-km{opacity:1;filter:none}
[data-nearby-walk] .nw-spot[data-active] .nw-name{fill:var(--nw-ink)}
[data-nearby-walk] :is(.nw-line,.nw-thin,.nw-wall,.nw-stone,.nw-roof,.nw-dome,.nw-hill,.nw-lit,.nw-win,.nw-door,.nw-ground){stroke:var(--nw-ink);stroke-width:var(--nw-stroke);stroke-linejoin:round;stroke-linecap:round}
[data-nearby-walk] :is(.nw-line,.nw-thin){fill:none}
[data-nearby-walk] .nw-thin{stroke-width:var(--nw-thin)}
[data-nearby-walk] .nw-wall{fill:var(--nw-wall)}
[data-nearby-walk] .nw-stone{fill:var(--nw-stone)}
[data-nearby-walk] :is(.nw-roof,.nw-dome,.nw-door){fill:var(--nw-roof)}
[data-nearby-walk] .nw-hill{fill:var(--nw-hill);stroke:none}
[data-nearby-walk] .nw-win{fill:var(--nw-win);stroke-width:var(--nw-thin)}
[data-nearby-walk] .nw-lit{fill:var(--nw-sun);stroke-width:var(--nw-thin)}
[data-nearby-walk] .nw-far{opacity:.75}
[data-nearby-walk] .nw-bulb{fill:var(--nw-sun);stroke:var(--nw-ink);stroke-width:.8}
[data-nearby-walk] .nw-ground{fill:none;stroke:var(--nw-ground);stroke-width:calc(var(--nw-stroke) + .2);stroke-dasharray:1200}
[data-nearby-walk] .nw-route{fill:none;stroke:var(--nw-route);stroke-width:1.6;stroke-linecap:round;stroke-dasharray:2 9;opacity:.55}
[data-nearby-walk] .nw-walker{display:none;fill:var(--nw-walker);stroke:var(--nw-bg);stroke-width:1.5}
@supports (offset-path:path("M0 0")){[data-nearby-walk] .nw-walker{display:block;offset-rotate:0deg}}
[data-nearby-walk] .nw-cloud{fill:var(--nw-cloud);stroke:var(--nw-cloud-line);stroke-width:1.2}
[data-nearby-walk] .nw-beacon{fill:var(--nw-beacon);stroke:var(--nw-ink);stroke-width:1;filter:drop-shadow(0 0 3px var(--nw-glow)) drop-shadow(0 0 8px var(--nw-glow))}
[data-nearby-walk] .nw-ring{fill:none;stroke:var(--nw-beacon);stroke-width:1.5;opacity:0;transform-box:fill-box;transform-origin:center}
[data-nearby-walk] .nw-pin :is(rect,path){fill:var(--nw-pin)}
[data-nearby-walk] .nw-pin text{fill:var(--nw-pin-text);font-size:14px;font-weight:700}
[data-nearby-walk] text{font-family:inherit}
[data-nearby-walk] .nw-name{fill:var(--nw-fg);font-size:14px;font-weight:600}
[data-nearby-walk] .nw-dist{fill:var(--nw-muted);font-size:12.5px}

[data-nearby-walk] .nw-shop-sign{font-size:12px;font-weight:750;fill:var(--nw-ink)}
[data-nearby-walk] .nw-pharmacy-sign{fill:#0d9488;stroke:var(--nw-ink);stroke-width:1.6}
[data-nearby-walk] .nw-pharmacy-text{fill:#fff;font-size:11px;font-weight:750}
[data-nearby-walk] .nw-cross{fill:#fff}
[data-nearby-walk] .nw-package{fill:var(--nw-sun);stroke:var(--nw-ink);stroke-width:1.4}
[data-nearby-walk] .nw-awning{fill:var(--nw-sun);stroke:var(--nw-ink);stroke-width:1.2}
[data-nearby-walk] .nw-road-sign{fill:#2563eb;stroke:var(--nw-ink);stroke-width:1.6}
[data-nearby-walk] .nw-sign-arrow{fill:none;stroke:#fff;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
[data-nearby-walk] .nw-tree{fill:#b2d7bd;stroke:var(--nw-ink);stroke-width:1.8}
[data-nearby-walk] .nw-tree-trunk{fill:#ad9479;stroke:var(--nw-ink);stroke-width:1.8}
[data-nearby-walk] .nw-entrance-gate{fill:#0d9488;stroke:var(--nw-ink);stroke-width:1.8}
[data-nearby-walk] .nw-gate-lines{fill:none;stroke:#ccfbf1;stroke-width:1.2}

@media (prefers-reduced-motion:no-preference){
[data-nearby-walk][data-armed]:not([data-shown]) :is(.nw-rise,.nw-lbl,.nw-route,.nw-walker){opacity:0}
[data-nearby-walk][data-armed] .nw-ground{stroke-dashoffset:1200}
[data-nearby-walk][data-shown] .nw-ground{animation:nw-draw .9s var(--nw-ease) forwards}
[data-nearby-walk][data-shown] .nw-rise{animation:nw-rise .7s var(--nw-ease) var(--d) both}
[data-nearby-walk][data-shown] .nw-far{animation-name:nw-rise-far}
[data-nearby-walk][data-shown] .nw-lbl{animation:nw-fade .5s ease calc(var(--d) + 250ms) both}
[data-nearby-walk][data-shown] .nw-route{animation:nw-fade-route .6s ease .9s both,nw-flow 2.4s linear .9s infinite}
[data-nearby-walk][data-shown] .nw-walker{animation:nw-fade .4s ease 2.2s both,nw-walk 16s linear 2.2s infinite}
[data-nearby-walk][data-shown] .nw-walker2{animation:nw-fade .4s ease 2.2s both,nw-walk 16s linear -5.8s infinite}
[data-nearby-walk] .nw-beacon{animation:nw-blink 1.6s ease-in-out infinite}
[data-nearby-walk] .nw-ring{animation:nw-pulse 1.6s ease-out infinite}
[data-nearby-walk] .nw-tw{animation:nw-twinkle 3.2s ease-in-out var(--tw,0s) infinite alternate}
[data-nearby-walk] .nw-cloudA{animation:nw-driftA 18s ease-in-out infinite alternate}
[data-nearby-walk] .nw-cloudB{animation:nw-driftB 22s ease-in-out infinite alternate}
[data-nearby-walk] .nw-spot[data-active] .nw-bob{animation:nw-bounce .6s cubic-bezier(0.34,1.56,0.64,1) 1}
}
@keyframes nw-bounce{40%{transform:translateY(-10px)}}
@keyframes nw-draw{to{stroke-dashoffset:0}}
@keyframes nw-rise{from{opacity:0;transform:translateY(14px);filter:blur(4px)}}
@keyframes nw-rise-far{from{opacity:0;transform:translateY(14px);filter:blur(4px)}to{opacity:.75}}
@keyframes nw-fade{from{opacity:0}}
@keyframes nw-fade-route{from{opacity:0}to{opacity:.55}}
@keyframes nw-flow{to{stroke-dashoffset:-22}}
@keyframes nw-walk{from{offset-distance:0%}to{offset-distance:100%}}
@keyframes nw-blink{50%{opacity:.35}}
@keyframes nw-pulse{0%{opacity:.8;transform:scale(1)}100%{opacity:0;transform:scale(3.2)}}
@keyframes nw-twinkle{to{opacity:.55}}
@keyframes nw-driftA{to{transform:translateX(40px)}}
@keyframes nw-driftB{to{transform:translateX(-36px)}}
`;

import { createHash } from 'node:crypto';

/** Three overlapping scales: the Lyzard mark, also the favicon. */
export const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" role="img" aria-label="Lyzard">
<path fill="#7E9A5B" d="M9.5 4.5c3.4 1.4 5.6 4.6 5.6 8.3 0 3.3-2.5 5.9-5.6 5.9s-5.6-2.6-5.6-5.9c0-3.7 2.2-6.9 5.6-8.3z"/>
<path fill="#4F6B3A" d="M22.5 4.5c3.4 1.4 5.6 4.6 5.6 8.3 0 3.3-2.5 5.9-5.6 5.9s-5.6-2.6-5.6-5.9c0-3.7 2.2-6.9 5.6-8.3z"/>
<path fill="#B8862B" stroke="#E8ECE6" stroke-width="1.6" d="M16 11.5c3.6 1.5 6 4.9 6 8.8 0 3.5-2.7 6.3-6 6.3s-6-2.8-6-6.3c0-3.9 2.4-7.3 6-8.8z"/>
</svg>`;

export const STYLESHEET = `
:root {
  color-scheme: light dark;
  --bg: #E8ECE6;
  --surface: #F2F4EF;
  --ink: #1D2420;
  --muted: #59645D;
  --line: rgba(29, 36, 32, 0.1);
  --line-strong: rgba(29, 36, 32, 0.22);
  --moss: #4F6B3A;
  --on-moss: #F2F4EF;
  --ochre: #B8862B;
  --critical: #B4442F;
  --major: #C98A1E;
  --minor: #4B6F8C;
  --nit: #8A928C;
  --serif: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif;
  --sans: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
  --mono: ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #161B18;
    --surface: #1D2420;
    --ink: #E3E8E1;
    --muted: #95A198;
    --line: rgba(227, 232, 225, 0.08);
    --line-strong: rgba(227, 232, 225, 0.2);
    --moss: #8FB06A;
    --on-moss: #161B18;
    --ochre: #D9A441;
    --critical: #E0705A;
    --major: #E0A642;
    --minor: #7FA3C2;
    --nit: #8F9892;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 1rem/1.55 var(--sans); }
a { color: inherit; text-decoration-color: var(--line-strong); text-underline-offset: 0.2em; }
a:hover { text-decoration-color: currentColor; }
:focus-visible { outline: 2px solid var(--ochre); outline-offset: 2px; border-radius: 3px; }
.page { max-width: 52rem; margin: 0 auto; padding: 0 1.5rem 4rem; }

/* Header */
.top { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 1.1rem 0; margin-bottom: 2.25rem; border-bottom: 1px solid var(--line); }
.brand { display: inline-flex; align-items: center; gap: 0.55rem; text-decoration: none; font: 600 1.25rem/1 var(--serif); }
.brand svg { width: 1.7rem; height: 1.7rem; }
.mark .back { fill: var(--moss); opacity: 0.7; }
.mark .side { fill: var(--moss); }
.mark .front { fill: var(--ochre); stroke: var(--bg); stroke-width: 1.6; }
.who { display: flex; align-items: center; gap: 0.6rem; color: var(--muted); font-size: 0.92rem; }
.who img { width: 1.6rem; height: 1.6rem; border-radius: 50%; }
.who form { margin: 0; }

/* Type */
h1, h2 { font-family: var(--serif); font-weight: 600; letter-spacing: -0.01em; }
h1 { font-size: clamp(1.8rem, 4vw, 2.3rem); line-height: 1.15; margin: 0 0 0.5rem; }
h2 { font-size: 1.45rem; line-height: 1.25; margin: 2.75rem 0 0.75rem; }
h3 { font-size: 1.02rem; margin: 1.75rem 0 0.5rem; }
p { margin: 0 0 0.85rem; max-width: 68ch; }
.lead { font-size: 1.08rem; color: var(--muted); max-width: 60ch; }
.muted { color: var(--muted); }
.small { font-size: 0.88rem; }
code, .path { font-family: var(--mono); font-size: 0.88em; overflow-wrap: anywhere; }
main { overflow-wrap: break-word; }
code { background: var(--surface); padding: 0.08em 0.3em; border-radius: 4px; }
pre { background: var(--surface); padding: 0.8rem 1rem; border-radius: 6px; overflow-x: auto; font-size: 0.88rem; }
pre code { background: none; padding: 0; }
.crumbs { font-size: 0.9rem; color: var(--muted); margin-bottom: 0.4rem; }
.crumbs a { color: var(--muted); }

/* Controls */
button, .button { font: 600 0.95rem/1 var(--sans); border-radius: 6px; padding: 0.62rem 0.95rem; cursor: pointer; border: 1px solid transparent; text-decoration: none; display: inline-flex; align-items: center; gap: 0.4rem; }
.primary { background: var(--moss); color: var(--on-moss); }
.primary:hover { filter: brightness(1.08); }
.quiet { background: transparent; color: var(--ink); border-color: var(--line-strong); }
.quiet:hover { background: var(--surface); }
.link { background: none; border: 0; padding: 0; color: var(--muted); font-weight: 400; text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 0.2em; }
select { font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--line-strong); border-radius: 6px; padding: 0.5rem 0.6rem; max-width: 100%; }
.start { display: flex; flex-wrap: wrap; align-items: end; gap: 0.75rem; margin: 1rem 0 0.5rem; }
.start label { display: grid; gap: 0.3rem; font-size: 0.9rem; color: var(--muted); }

/* Notices */
.notice { display: flex; justify-content: space-between; gap: 1rem; align-items: start; border-left: 3px solid var(--moss); background: var(--surface); padding: 0.7rem 0.9rem; margin: 0 0 1.75rem; border-radius: 0 6px 6px 0; }
.notice.warn { border-left-color: var(--critical); }
.notice p { margin: 0; }
.close { text-decoration: none; color: var(--muted); font-size: 1.15rem; line-height: 1; padding: 0 0.15rem; }
.close:hover { color: var(--ink); }

/* Lists */
.rows { list-style: none; padding: 0; margin: 0; }
.rows > li { padding: 0.85rem 0; border-top: 1px solid var(--line); display: flex; justify-content: space-between; align-items: center; gap: 1rem; }
.rows > li:last-child { border-bottom: 1px solid var(--line); }
.rows .name { font-weight: 600; }
.rows .meta { color: var(--muted); font-size: 0.88rem; margin-top: 0.15rem; }
.rows form { margin: 0; flex: none; }
.tag { font-size: 0.78rem; color: var(--muted); border: 1px solid var(--line-strong); border-radius: 999px; padding: 0.05rem 0.5rem; margin-left: 0.35rem; font-weight: 400; vertical-align: 0.1em; }
.empty { padding: 1.25rem 0; color: var(--muted); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }

/* Scales: one per finding, in severity order. The one loud element. */
.scales { display: flex; flex-wrap: wrap; row-gap: 0.35rem; padding-left: 0.4rem; margin: 1.5rem 0 1rem; }
.scale { width: 1.45rem; height: 1.85rem; margin-left: -0.4rem; border-radius: 42% 42% 50% 50% / 28% 28% 72% 72%; background: var(--nit); box-shadow: 0 0 0 2.5px var(--bg); }
.scale.critical { background: var(--critical); }
.scale.major { background: var(--major); }
.scale.minor { background: var(--minor); }
.scale.nit { background: var(--nit); }
.scales.mini { margin: 0; padding-left: 0.2rem; row-gap: 0.15rem; }
.scales.mini .scale { width: 0.62rem; height: 0.8rem; margin-left: -0.2rem; box-shadow: 0 0 0 1.5px var(--bg); }
.scales.clean .scale { background: var(--moss); }
.scales.pending .scale { background: var(--line-strong); animation: breathe 2.6s ease-in-out infinite; }
.scales.pending .scale:nth-child(2) { animation-delay: 0.18s; }
.scales.pending .scale:nth-child(3) { animation-delay: 0.36s; }
.scales.pending .scale:nth-child(4) { animation-delay: 0.54s; }
.scales.pending .scale:nth-child(5) { animation-delay: 0.72s; }
.scales.pending .scale:nth-child(6) { animation-delay: 0.9s; }
.scales.pending .scale:nth-child(7) { animation-delay: 1.08s; }
.scales.pending .scale:nth-child(8) { animation-delay: 1.26s; }
@keyframes breathe { 0%, 100% { opacity: 0.35; transform: translateY(0); } 50% { opacity: 1; transform: translateY(-3px); } }
@media (prefers-reduced-motion: reduce) {
  .scales.pending .scale { animation: glow 4s ease-in-out infinite; }
  @keyframes glow { 0%, 100% { opacity: 0.45; } 50% { opacity: 0.9; } }
}
.legend { display: flex; flex-wrap: wrap; gap: 0.4rem 1.1rem; font-size: 0.9rem; color: var(--muted); margin: 0 0 1.5rem; }
.legend span { display: inline-flex; align-items: center; gap: 0.4rem; }
.dot { width: 0.6rem; height: 0.75rem; border-radius: 42% 42% 50% 50% / 28% 28% 72% 72%; display: inline-block; }
.dot.critical { background: var(--critical); }
.dot.major { background: var(--major); }
.dot.minor { background: var(--minor); }
.dot.nit { background: var(--nit); }
.risk { font: 600 1.1rem/1.3 var(--serif); margin: 0 0 1rem; }

/* Findings */
.finding { padding: 1.1rem 0 0.6rem; border-top: 1px solid var(--line); }
.finding h4 { font: 600 1.08rem/1.35 var(--serif); margin: 0 0 0.3rem; display: flex; gap: 0.55rem; align-items: baseline; }
.finding h4 .dot { flex: none; transform: translateY(0.05rem); }
.finding .where { font-size: 0.86rem; color: var(--muted); margin: 0 0 0.6rem; }
.finding .where a { font-family: var(--mono); }
.finding .advice { border-left: 2px solid var(--line-strong); padding-left: 0.8rem; }
.recs { padding-left: 1.4rem; }
.recs li { margin-bottom: 0.5rem; max-width: 68ch; }
.recs li::marker { color: var(--muted); font-family: var(--serif); }
.facts { margin-top: 3rem; padding-top: 1rem; border-top: 1px solid var(--line); font-size: 0.88rem; color: var(--muted); }
.facts p { margin-bottom: 0.35rem; }

/* Sign in */
.hero { padding: 3.5rem 0 2rem; }
.hero .wordmark { font: 600 clamp(2.6rem, 8vw, 3.6rem)/1 var(--serif); letter-spacing: -0.02em; margin: 1.5rem 0 1rem; }
.hero .scales { margin: 0; }
.hero .scale { width: 2rem; height: 2.55rem; margin-left: -0.55rem; box-shadow: 0 0 0 3px var(--bg); }
.hero .button { margin-top: 1rem; font-size: 1rem; padding: 0.75rem 1.1rem; }
.hero .note { margin-top: 1.5rem; font-size: 0.9rem; color: var(--muted); max-width: 52ch; }

@media (max-width: 34rem) {
  .rows > li { flex-direction: column; align-items: start; }
  .who .login { display: none; }
}
`;

/** The mark inside pages: colors follow the theme. */
export const INLINE_LOGO = `<svg class="mark" viewBox="0 0 32 32" aria-hidden="true">
<path class="back" d="M9.5 4.5c3.4 1.4 5.6 4.6 5.6 8.3 0 3.3-2.5 5.9-5.6 5.9s-5.6-2.6-5.6-5.9c0-3.7 2.2-6.9 5.6-8.3z"/>
<path class="side" d="M22.5 4.5c3.4 1.4 5.6 4.6 5.6 8.3 0 3.3-2.5 5.9-5.6 5.9s-5.6-2.6-5.6-5.9c0-3.7 2.2-6.9 5.6-8.3z"/>
<path class="front" d="M16 11.5c3.6 1.5 6 4.9 6 8.8 0 3.5-2.7 6.3-6 6.3s-6-2.8-6-6.3c0-3.9 2.4-7.3 6-8.8z"/>
</svg>`;

const hash = (text: string): string => createHash('sha256').update(text).digest('base64url').slice(0, 16);

export const ASSETS = {
  '/assets/lyzard.css': { body: STYLESHEET, type: 'text/css; charset=utf-8', etag: `"${hash(STYLESHEET)}"` },
  '/assets/lyzard.svg': { body: LOGO_SVG, type: 'image/svg+xml', etag: `"${hash(LOGO_SVG)}"` },
} as const;

export type AssetPath = keyof typeof ASSETS;

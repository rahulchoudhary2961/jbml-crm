/**
 * [Your Brand] Business Suite — design tokens for Tailwind CSS
 *
 * Source: Figma file 8Eh25c7qgCEzpzLVBHIzGL ("[Your Brand] — Business suite UI"), audited 3 Dec 2026.
 * Spec:   PRD "UX standards and design system": Inter, #171717 text, #1D4ED8 primary blue,
 *         #E5E5E5 borders, #F8F8F8 background, spacing on a 4px grid.
 *
 * AUDIT RESULT (17,725 layers on the Screens and Components pages)
 *   Variables ........ 0 collections, 0 variables
 *   Styles ........... 0 colour styles, 0 text styles, 0 effect styles
 *   Colours .......... 13,301 solid paints: 0 bound to a variable, 0 using a style (all hard-coded hex)
 *   Typography ....... 6,801 text layers: 0 with a text style, 0 with bound variables
 *                      Inter only: Regular, Medium, Semi Bold, Bold (400 / 500 / 600 / 700)
 *   Spacing .......... 19,137 of 35,058 auto-layout padding and gap values (54.6%) are on the 4px grid
 *                      Most common off-grid values: 10px (4,752), 5px (2,105), 9px (1,876),
 *                      1px (1,550), 6px (1,402), 2px (1,126)
 *   Corner radii ..... 6px (1,264), 8px (985), 10px (362), 4px (261), 12px (55);
 *                      pills and circles use half-height values (9, 3, 16, 13, 11, 7…) → rounded-full
 *   Shadows .......... one: 0 1px 3px rgba(0,0,0,0.10)
 *   Counts in the comments below are Figma layer usages from this audit.
 *
 * Tailwind's default palette, spacing, type scale, radii, shadows and breakpoints are REPLACED,
 * not extended, so only design tokens exist in code. Values that should not become tokens are
 * listed at the end of this file.
 *
 * Written for Tailwind CSS v3.4. In Tailwind v4, load it from your CSS with:
 *   @config "./tailwind.config.js";
 */

const colors = {
  transparent: 'transparent',
  current: 'currentColor',
  inherit: 'inherit',
  white: '#FFFFFF',

  // Text and icons
  ink: {
    DEFAULT: '#171717', // PRD text colour · 1,846 text runs · also the primary button fill (241)
    800: '#262626', // sidebar labels and icons · 1,112 text runs, 971 icon strokes
    700: '#404040', // secondary text · 805
    600: '#525252', // tertiary text · 359
    500: '#6B6B6B', // muted text and metadata · 1,219
    placeholder: '#757575', // input placeholders · 70
    400: '#A3A3A3', // disabled text, "None" cells · 29
  },

  // Backgrounds
  surface: {
    DEFAULT: '#FFFFFF', // page, cards, buttons · 742 fills
    subtle: '#F8F8F8', // PRD background: sidebar, table headers, inputs · 273 fills
    muted: '#F0F0F0', // grey chips and avatars · 163 fills
    active: '#E8E8E8', // current nav row, count badges · 265 fills
    track: '#EDEDED', // progress-bar tracks · 116 fills
  },

  // Borders and dividers
  line: {
    DEFAULT: '#E5E5E5', // PRD border colour · 1,098 strokes
    subtle: '#F0F0F0', // table row dividers · 927 strokes
    strong: '#D4D4D4', // switched-off toggles, emphasised borders · 17
    overlay: 'rgb(0 0 0 / 0.10)', // hairline on photos · 8 strokes
  },
  scrim: 'rgb(0 0 0 / 0.60)', // video and modal backdrop · 1 fill

  // Brand
  primary: {
    DEFAULT: '#1D4ED8', // PRD primary blue · today used only for links (117 text runs)
  },

  // Status (semantic aliases for chips, banners and badges)
  success: {
    subtle: '#DCFCE7', // chip background · 182 fills
    DEFAULT: '#16A34A', // dots and icons · 56 fills
    strong: '#166534', // text on subtle · 199 text runs
    line: '#BBF7D0', // border · 9 strokes
    delta: '#006C10', // KPI "up" deltas · 23 text runs
  },
  warning: {
    faint: '#FFF7ED', // banner background · 11 fills
    subtle: '#FFEDD5', // chip background · 73 fills
    line: '#FED7AA', // banner border · 10 strokes
    DEFAULT: '#EA580C', // dots, warning bars · 7 fills
    strong: '#9A3412', // text on subtle · 98 text runs
  },
  danger: {
    faint: '#FEF2F2', // danger-button and banner background · 20 fills
    subtle: '#FEE2E2', // chip background · 20 fills
    line: '#FECACA', // danger borders · 21 strokes
    DEFAULT: '#DC2626', // notification badge · 56 fills
    text: '#B91C1C', // danger button text · 28 text runs
    strong: '#991B1B', // text on subtle · 40 text runs
  },
  info: {
    faint: '#EFF6FF', // banner background · 20 fills
    subtle: '#DBEAFE', // chip background · 161 fills
    line: '#BFDBFE', // banner border · 3 strokes
    DEFAULT: '#2563EB', // info dots · 11 fills
    strong: '#1E40AF', // text on subtle · 172 text runs
  },

  // AI features
  ai: {
    faint: '#FAF8FF', // AI card background · 15 fills
    line: '#E9E2FB', // AI card border · 7 strokes
    'line-strong': '#D8CCF6', // emphasised AI border · 10 strokes
    subtle: '#F3E8FF', // AI and purple chips · 51 fills
    DEFAULT: '#7E22CE', // sparkle icon · 38 strokes
    text: '#6B21A8', // chip text · 46 text runs
    strong: '#581C87', // AI headings · 23 text runs
  },

  // Decorative tones for avatars and tags (only the steps used in the design exist)
  amber: { 100: '#FEF3C7', 800: '#92400E' }, // 23 fills / 23 text runs
  pink: { 100: '#FCE7F3', 800: '#9D174D' }, // 20 / 20
  teal: { 100: '#CCFBF1', 800: '#115E59', 900: '#134E4A' }, // 21 / 20 / 2
  indigo: { 100: '#E0E7FF', 800: '#3730A3', 900: '#312E81' }, // 14 / 13 / 2
  sky: { 100: '#E0F2FE', 800: '#075985' }, // 7 / 7
  blue: { 900: '#1E3A8A' }, // calendar event text · 14
  green: { 900: '#14532D' }, // 4
  orange: { 900: '#7C2D12' }, // calendar and site text · 11 text runs, 3 fills

  // Data visualisation
  chart: {
    1: '#257DE0', // blue · 52 fills
    2: '#F47230', // orange · 7
    3: '#00B894', // green · 7
    4: '#F2A600', // yellow · 11
    5: '#EE7FAC', // pink · 4
    6: '#008A17', // dark green · 6
    'blue-light': '#84B9F3', // month-to-date bar · 2
    'blue-lighter': '#B6D5F8', // Gantt bars · 8
    grid: '#E7E7E7', // gridlines · 8
    axis: '#C2C2C2', // baselines · 8
    text: '#191919', // chart labels · 189 (merge candidate: ink #171717)
    'text-muted': '#666666', // axis labels · 143 (merge candidate: ink-500 #6B6B6B)
  },
};

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],

  theme: {
    // PRD breakpoints: designed at 1280px, sidebar shrinks at 1024px, one column at 768px
    screens: {
      md: '768px',
      lg: '1024px',
      xl: '1280px',
    },

    colors,

    fontFamily: {
      sans: ['Inter', 'system-ui', 'sans-serif'],
    },

    // Every size in the file is set at 1.45 line height (13px → 18.85px), so 1.45 is the default.
    fontSize: {
      '3xs': ['9px', { lineHeight: '1.45' }], // tiny avatar initials only (Automation, Departments); prefer 10px
      '2xs': ['10px', { lineHeight: '1.45' }], // count badges
      xs: ['11px', { lineHeight: '1.45' }], // chips, section labels, metadata
      sm: ['12px', { lineHeight: '1.45' }], // secondary text, table headers, small buttons
      base: ['13px', { lineHeight: '1.45' }], // body text
      md: ['14px', { lineHeight: '1.45' }], // card titles
      lg: ['15px', { lineHeight: '1.45' }], // panel and dialog titles
      xl: ['16px', { lineHeight: '1.45' }], // occasional sub-headings
      '2xl': ['18px', { lineHeight: '1.45' }], // plan names
      '3xl': ['20px', { lineHeight: '1.45' }], // page titles
      '4xl': ['22px', { lineHeight: '1.45' }], // KPI values
      '5xl': ['24px', { lineHeight: '1.45' }], // mobile and hero numbers
      '6xl': ['26px', { lineHeight: '1.45' }], // large display numbers
    },

    fontWeight: {
      normal: '400', // Inter Regular · 3,568 text runs
      medium: '500', // Inter Medium · 1,283
      semibold: '600', // Inter Semi Bold · 1,710
      bold: '700', // Inter Bold · 299
    },

    lineHeight: {
      none: '1',
      4: '16px', // chips and badges
      4.5: '18px', // sidebar and nav rows (fixed 18px in the file)
      5: '20px',
      6: '24px',
      8: '32px',
      normal: '1.45', // default for all text
    },

    letterSpacing: {
      normal: '0em',
      wide: '0.04em', // upper-case section labels ("PLATFORM", "PEOPLE")
    },

    // 4px grid. px and 0.5 (2px) are exceptions for hairlines and chip padding only.
    // Snap off-grid values from Figma: 5→4, 6→8, 9/10/11→8 or 12, 13/14/15→12 or 16, 17/18/19→16 or 20.
    spacing: {
      0: '0px',
      px: '1px',
      0.5: '2px',
      1: '4px',
      2: '8px',
      3: '12px',
      4: '16px',
      5: '20px',
      6: '24px',
      7: '28px',
      8: '32px',
      9: '36px',
      10: '40px',
      11: '44px',
      12: '48px',
      14: '56px',
      16: '64px',
      18: '72px',
      20: '80px',
      24: '96px',
      28: '112px',
      32: '128px',
      36: '144px',
      40: '160px',
      48: '192px',
      56: '224px',
      64: '256px',
      72: '288px',
      80: '320px',
      96: '384px',
    },

    borderRadius: {
      none: '0px',
      sm: '4px', // keyboard hints, small marks · 261
      DEFAULT: '6px', // small buttons, nav rows, chips · 1,264
      md: '8px', // buttons, inputs, avatars · 985
      lg: '10px', // cards and panels · 362
      xl: '12px', // large avatars · 55
      full: '9999px', // pills, circles, toggles, progress bars
    },

    borderWidth: {
      0: '0px',
      DEFAULT: '1px', // 2,411 strokes
      2: '2px', // selected tab underline, selected card · 47
    },

    boxShadow: {
      none: 'none',
      sm: '0 1px 3px 0 rgb(0 0 0 / 0.10)', // the only shadow in the file
      DEFAULT: '0 1px 3px 0 rgb(0 0 0 / 0.10)',
    },

    extend: {
      // Without this, Tailwind's default border colour falls back to currentColor
      // because the default grey palette is replaced above.
      borderColor: { DEFAULT: '#E5E5E5' },
      // Focus rings are not designed yet; the PRD asks for keyboard access (WCAG 2.1 AA).
      ringColor: { DEFAULT: '#1D4ED8' },
      ringWidth: { DEFAULT: '2px' },
      width: {
        sidebar: '232px', // Sidebar, AdminSidebar and SettingsSidebar components
        aside: '320px', // right-hand detail column
      },
      height: {
        topbar: '56px', // the Figma Topbar is 57px (56 + 1px border); build it as 56px including the border
      },
      maxWidth: {
        design: '1280px', // design frame width
      },
    },
  },

  plugins: [
    // Base styles so plain HTML matches the design without extra classes.
    function ({ addBase, theme }) {
      addBase({
        html: {
          // Tailwind v3 returns an array here, v4 a string.
          fontFamily: [].concat(theme('fontFamily.sans')).join(', '),
          color: theme('colors.ink.DEFAULT'),
        },
        body: {
          fontSize: theme('fontSize.base')[0],
          lineHeight: theme('lineHeight.normal'),
          backgroundColor: theme('colors.surface.DEFAULT'),
        },
        'input::placeholder, textarea::placeholder': {
          color: theme('colors.ink.placeholder'),
        },
        // Tailwind 4 leaves buttons with the arrow cursor; clickable things show the hand.
        'button:not(:disabled), [role="button"]:not([aria-disabled="true"]), select:not(:disabled), summary, input[type="checkbox"]:not(:disabled), input[type="radio"]:not(:disabled)':
          { cursor: 'pointer' },
        // A scrolling box must contain its own absolutely placed (screen-reader only) labels, or they widen the page.
        '.overflow-x-auto, .overflow-auto': { position: 'relative' },
        'button, summary': { userSelect: 'none', WebkitTapHighlightColor: 'transparent' },
        // Keyboard focus is visible on every control, including plain links and inputs (WCAG 2.1 AA).
        ':focus-visible': { outline: `2px solid ${theme('colors.primary.DEFAULT')}`, outlineOffset: '1px' },
        '@media (prefers-reduced-motion: reduce)': {
          '*, ::before, ::after': { animationDuration: '0.01ms !important', transitionDuration: '0.01ms !important' },
        },
        // The browser defaults (#0075FF ticks, #767676 borders) leaked into the Figma file from
        // HTML inputs; this keeps them out of the product.
        'input[type="checkbox"], input[type="radio"]': {
          accentColor: theme('colors.ink.DEFAULT'),
        },
      });
    },
  ],
};

/*
 * NOT TOKENS — fix these layers in Figma (layer counts; screens with the most uses)
 *
 * Browser defaults leaked from HTML inputs
 *   #0075FF (13 fills): Settings, Marketing, Task page, Leads, My tasks → use ink or primary
 *   #767676 (37 strokes): My tasks, Leads, Feed, Video meeting, Mobile today → use line-strong
 *
 * Near-duplicate greys
 *   #F3F3F3 (88): Gantt, Automation, Time, Settings, Scrum → surface-subtle #F8F8F8 or line-subtle #F0F0F0
 *   #F5F5F5 (45): Task page, Deal page, People, Analytics, Marketing → surface-muted #F0F0F0
 *   #FAFAFA (14): Gantt → surface-subtle #F8F8F8
 *   #F7F7F7 (8): Time → surface-subtle #F8F8F8
 *   #C4C4C4 (22): Automation, Deal pipeline, Kanban → line-strong #D4D4D4 or chart-axis #C2C2C2
 *   #8A8A8A (6): Time, Scrum → ink-500 #6B6B6B or ink-400 #A3A3A3
 *
 * One-off colours
 *   #1C1C1C (Video meeting), #4F46E5 (Calendar), #6A4CE2 (Kanban), #8A8D91 (Catalog)
 *
 * Content, not tokens
 *   Product photo stand-ins on Catalog and Sites: #D6C6A5, #E8DCC2, #C9734F, #D99BA8, #2F3E66, #1E3A5F, #F5F5F0
 *
 * Typography
 *   14.1px (10 layers) and 15.5px (1) in Scrum → 14px and 15px
 *   17px (6 layers in Approvals, Knowledge, Settings) → 16px or 18px
 *   9px avatar initials (21 layers) are hard to read → 10px
 *
 * Sizes off the 4px grid
 *   Buttons and controls: 30px (68) and 34px (55) tall → 28, 32 or 36px
 *   Avatars: 30px (101), 22px (31), 34px (9), 26px (6) → 24, 28 or 32px
 *   Top bar: 57px → 56px including its border
 *
 * Naming mismatch with the PRD
 *   The PRD calls #1D4ED8 the primary colour, but every primary button in Figma is #171717 (ink).
 *   Decide which one primary buttons use before building the Button component.
 */

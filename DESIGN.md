# DESIGN.md — CipherLedger AI 3.0 Design System Specification

> Dark-first personal finance operating system with equally accessible light mode.
> Grounded in financial clarity, restrained craft, and zero decorative slop.

---

## 1. Brand Design Principles

1. **Dark-First Financial Precision:** Deep slate-obsidian canvas (`#090D12`) paired with matte slate surfaces (`#141E26`) minimizes eye strain during long accounting sessions while giving financial figures unmistakable contrast.
2. **Equal Light Mode Craft:** Switching to light mode uses a warm neutral off-white canvas (`#F3F6F9`), crisp `#FFFFFF` cards, deep charcoal ink (`#0B121C`), and WCAG AA forest emerald (`#059669`).
3. **Tabular Numerics Everywhere:** Every monetary figure, balance, delta, percentage, and SHA-256 digest uses `JetBrains Mono` / `tabular-nums lining-nums` so numbers align cleanly across rows and never jitter.
4. **Selective Glassmorphism Only:** Translucent frosted chrome (`backdrop-filter: blur(16px)`) is reserved strictly for floating navigation layers (sticky top bar, floating mobile dock, command palette). Data cards and financial tables remain solid matte surfaces for legibility.
5. **Zero Decorative Controls:** Every button, icon, badge, and keyboard shortcut performs a verified functional action. No glowing radial orbs, arbitrary rainbow accents, or fake metrics.

---

## 2. Color Tokens & Semantic Roles

| Token | Dark Mode (Default) | Light Mode | Semantic Role |
|---|---|---|---|
| `--cl-bg` | `#090D12` | `#F3F6F9` | Application canvas |
| `--cl-bg-elevated` | `#0E151D` | `#E9EEF4` | Inputs, recessed tracks, secondary chrome |
| `--cl-surface` | `#141E26` | `#FFFFFF` | Primary cards, panels, dialogs |
| `--cl-surface-2` | `#1B2833` | `#F1F5F9` | Elevated hover states, chip fills, table headers |
| `--cl-surface-glass` | `rgba(13, 19, 27, 0.82)` | `rgba(255, 255, 255, 0.86)` | Sticky header, floating mobile dock, command modal |
| `--cl-border` | `rgba(148, 163, 184, 0.14)` | `#DCE3EC` | Hairline card/table borders |
| `--cl-border-strong` | `rgba(148, 163, 184, 0.28)` | `#C2CEDC` | Form inputs, active dividers |
| `--cl-text` | `#F4F7FA` | `#0B121C` | Primary headings & figures (>13:1 contrast) |
| `--cl-text-secondary` | `#A8B7C7` | `#435469` | Body text & labels (>7:1 contrast) |
| `--cl-text-muted` | `#7D90A5` | `#5D6F85` | Timestamps, table headers, hints (>4.5:1) |
| `--cl-primary` | `#38D9A9` | `#059669` | Primary CTA, positive balance, verified status |
| `--cl-primary-fg` | `#041C15` | `#FFFFFF` | Text on primary filled buttons (>9.5:1 dark, >4.5:1 light) |
| `--cl-ai` | `#818CF8` | `#4F46E5` | AI Assistant, insights, forecast trajectories |
| `--cl-expense` | `#FB7185` | `#E11D48` | Outflows, liabilities, destructive actions, errors |
| `--cl-warning` | `#FBBF24` | `#B45309` | Upcoming bills, budget threshold warnings |
| `--cl-info` | `#38BDF8` | `#0284C7` | Informational system notices |

---

## 3. Typography System

- **Display / Headings:** `Plus Jakarta Sans`, `Inter`, system sans-serif (`font-weight: 600–700`, `-0.02em` tracking).
- **Body / Controls:** `Inter`, system sans-serif (`14px` standard body, `13px` compact labels, minimum `12px` for readable content).
- **Financial Figures & Hashes:** `JetBrains Mono` with `font-variant-numeric: tabular-nums lining-nums`.

---

## 4. Spacing, Radii & Elevation

- **Spacing Scale:** Strict 4px / 8px grid (`4px`, `8px`, `12px`, `16px`, `24px`, `32px`).
- **Component Radii:**
  - `--cl-radius-sm`: `6px` (badges, micro chips, kbd hints)
  - `--cl-radius-md`: `10px` (buttons, inputs, nav items)
  - `--cl-radius-lg`: `14px` (financial cards, chart panels, data tables)
  - `--cl-radius-xl`: `18px` (modals, command palette, floating mobile dock)
- **Elevation:** Flat hairline border contrast by default; restrained depth shadows only for dropdowns, modals, and floating mobile dock.

---

## 5. Navigation Architecture

1. **Collapsible Desktop Sidebar (`lg+`):**
   - Expanded (`256px`) or collapsed icon rail (`72px`), persisted in `localStorage`.
   - Active indicator in Emerald (`#38D9A9`), organized into 4 functional groups (`Core`, `Obligations`, `Intelligence`, `Security & Audit`).
   - Footer shows factual local SHA-256 audit status and persistent Terms/Privacy links.
2. **Sticky Glass Header:**
   - Brand mark, Command Palette trigger (`⌘K`), Quick Action menu (`+`), Privacy Mask toggle (hides currency figures), Dark/Light theme toggle, Currency selector, AI Copilot toggle (`#818CF8`), Notifications tray, and User Menu.
3. **Floating Mobile Bottom Navigation (`< 1024px`):**
   - Frosted glass dock floating above bottom viewport edge with 5 functional actions: `Home`, `Wallet`, center `+` Quick Action sheet, `Insights`, and `More` (opens full slide-out drawer).
4. **Command Palette (`⌘K` / `Ctrl+K`):**
   - Keyboard navigable (`↑`/`↓`/`Enter`/`Esc`) across quick actions, theme/privacy toggles, all 19 views, and live search across user accounts and transactions.

---

## 6. Reusable Design System Primitives (`src/components/ui/`)

- `Button` (`primary`, `secondary`, `ai`, `ghost`, `danger`; loading & disabled states)
- `FinancialCard`, `MetricStatCard`, `ChartContainer`
- `CurrencyValue` (currency formatting + global privacy-masking)
- `StatusBadge` (`positive`, `negative`, `warning`, `ai`, `info`, `neutral`)
- `FormField`, `TextInput`, `SelectInput`
- `ModalDialog` (ARIA dialog, Escape, backdrop dismiss)
- `DropdownMenu` (ARIA menu, keyboard Escape, click-outside)
- `EmptyState`, `ErrorState`, `OfflineBanner`, `ToastViewport`
- `Skeleton`, `MetricCardSkeleton`, `MetricCardsGridSkeleton`, `TableSkeleton`, `ChartCardSkeleton`

---

## 7. Motion & Accessibility Standards

- **Motion Policy:** Crisp `150ms–200ms ease-out` transitions for interactive state feedback. Respects `@media (prefers-reduced-motion: reduce)` globally and wraps Framer/Motion in `<MotionConfig reducedMotion="user">`.
- **Accessibility:** WCAG 2.1 AA contrast across dark and light modes, `focus-visible` emerald outline rings, semantic landmarks (`<header>`, `<aside>`, `<nav>`, `<main>`, `<footer>`), ARIA roles on dialogs/menus/live toasts, and zero horizontal overflow across `360px`, `390px`, `768px`, `1024px`, `1280px`, `1440px`, and `1920px` viewports.

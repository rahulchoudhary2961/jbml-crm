<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Product requirements and design

- The PRD is in `docs/PRD.md` (transcribed from the PDF, Draft 0.1). Follow it for features, priorities (P0 = launch), acceptance criteria, UX states and Indian formats (₹1,67,880, DD MMM YYYY, IST, +91). Cite requirement IDs (e.g. CRM-11) in commits and PRs.
- Screen images are in `designs/screens/` (index in `designs/README.md`); build from those, since the Figma tools are rate-limited on this plan. Figma file key `8Eh25c7qgCEzpzLVBHIzGL` ("[Your Brand] — Business suite UI"). Where Figma and the PRD disagree, the PRD wins (see "Known spec bugs").
- Styling uses only the design tokens in `apps/web/tailwind.config.js` (Tailwind defaults are removed) and the components in `apps/web/components/ui/`.
- Every screen needs the six states in the PRD: first use, no results, loading, error, no access, limit reached.
- Architecture and launch scope are decided in `docs/ARCHITECTURE.md`: our own TypeScript stack (Next.js, NestJS, PostgreSQL), not Frappe. All companies share one database; follow its tenant isolation rules in every query, cache key, file path and job. Build only what is in its launch scope table unless told otherwise.
- The work plan and current status are in `docs/ROADMAP.md`. Update its status table when a screen or phase lands.

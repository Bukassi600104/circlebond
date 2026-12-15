# BondCircle changelog

## Stage 0 | 15 December 2026

- Mapped the Nigeria launch, account flows, circle rules, privacy, marketplace waitlist and store requirements in [the plan](docs/PLAN.md).
- Recorded the migration of the existing HTTP handlers to a shared API and identified gaps in the current contract and concurrency checks.
- Added the [decision register](docs/DECISIONS.md), [Tony's steps](docs/TONYS_STEPS.md), [provider checks](docs/PROVIDER_CHECKS.md) and a names-only environment template.
- Added `node scripts/check-plan.mjs` to compare the checklist, route inventory and current OpenAPI operations. See [Stage 0 evidence](docs/stages/0.md). No runtime or production changes.
- Updated the development dependencies blocking the Stage 0 audit. Two critical and two high findings cleared. The current full-tree audit still reports 38 moderate findings.

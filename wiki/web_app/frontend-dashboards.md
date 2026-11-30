---
title: Dashboards
sources:
  - web_app/frontend/src/pages/DashboardsPage.tsx
  - web_app/frontend/src/pages/DashboardDetailPage.tsx
---

# Dashboards

## Purpose

The dashboard pages show plans and tasks that agents have produced (via the project-dashboard MCP tool).

## How it works

1. `DashboardsPage` fetches `/dashboards` and shows one card per dashboard, summarizing task counts by state and the active plan.
2. `DashboardDetailPage` fetches `/dashboards/:id` and lays tasks out in columns (in work, opened, blocked, closed), with plans sorted active → draft → archived.

## Key code

- `web_app/frontend/src/pages/DashboardsPage.tsx` — dashboard list. `taskCounts` computes counts per task state; the card shows the active plan (or the last plan) badge.
- `web_app/frontend/src/pages/DashboardDetailPage.tsx` — a single dashboard. Groups tasks by `STATE_ORDER` and sorts plans by status.

## Data & config

- Backend endpoints: `/dashboards`, `/dashboards/:id`.
- Dashboard tasks have states `opened` / `in_work` / `blocked` / `closed` and priorities `low` / `medium` / `high`; plans have statuses `draft` / `active` / `archived`.

## Gotchas

- Dashboards are read-only in the UI — they are created and mutated by agents through the MCP tool, not by these pages.

## Related

- [Frontend](frontend.md)
- [Backend routes](backend-routes.md)

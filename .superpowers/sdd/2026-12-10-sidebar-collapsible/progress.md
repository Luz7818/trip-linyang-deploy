# SDD ledger — plan: D:/东南大学/项目/课题组/TRIP/溧阳交警TRIP落地/部署/docs/superpowers/plans/2026-12-10-sidebar-collapsible.md

## Preflight scan

| Pair / task | Shared file or interface | Finding | Ruling |
|---|---|---|---|
| Task 1 → Task 2 | `TRIP.sidebarState`, three `html` classes | Task 2 consumes the exact API produced by Task 1 | Clean |
| Task 2 → Task 3 | `shared.js`, `tokens.css`, `layout.css`, `components.css`, `verify-ui.js` | Task 3 extends rail markup/CSS and adds timing; no conflicting interface | Clean |
| Task 3 → Task 4 | `shared.js`, `layout.css`, `components.css`, `verify-ui.js` | Task 4 adds overlay without changing rail state API | Clean |
| Task 4 → Task 5 | `verify-ui.js`, screenshots | Task 5 consumes all prior behavior and adds final evidence | Clean |
| Task 1 self | state defaults, resize, persistence | Plan requires no-preference defaults to follow live breakpoint; implementation uses `collapsedValue()` rather than a one-time default | Clean after plan correction |
| Task 2 self | menu schema, current `count` field, spec `badge` field | Preserve `count` and accept `badge` alias | Clean after plan correction |
| Task 3 self | text stagger, active delay | Active returns after last text delay plus duration; transition timer is 700ms | Clean after plan correction |
| Task 4 self | existing 390 assertions | Existing first-nav visibility assertion must become topbar trigger assertion in overlay mode | Clean after plan correction |
| All tasks | git worktree, commits, review package | Directory has no `.git` | Ruling: execute in current workspace; use baseline snapshots and `diff -u` review packages; no commits — user explicitly requested current project implementation |

## Constraints

- No dark theme, dependencies, SPA, business/API/deployment changes.
- ES5 production JavaScript; no banned CSS features.
- Preserve menu order, topbar content, active routing, badge and existing 101 UI checks.
- No real screenshot/sync/cleanup execution.

## Review

- Task 1 review: no Critical; Important 1–4 require a fix round.
- Task 1: Ruling — keep one global `trip.sidebar.collapsed` preference across rail breakpoints — user explicitly confirmed persisted preference overrides wide/medium defaults; a reset API is not required.
- Task 1: Ruling — Task 2/4 must replace the existing <=1000px horizontal sidebar rules and update only the 390 visibility contract — already present in the approved plan.
- Task 1: fix round 1/5 pending: overlay `get().collapsed`, persistence/degradation/resize tests, state isolation, seven-page load guard.

## Progress

- Plan reviewed and corrected before dispatch.
- Task 1: fix round 1/5 (4 addressed, 0 open; no git commits; scoped re-review PASS)
- Task 1: complete (baseline snapshot review clean; verify-ui 114/114; check-compat 12/12)
- Task 2: Ruling — split the existing <=1000px block: 641–1000px becomes rail now; <=640px keeps the old horizontal navigation and hides the new bottom toggle until Task 4 replaces it with overlay — avoids an intermediate 390px regression while preserving independently testable tasks.
- Task 2: review found Important 1–3; fix round 1/5 pending.
- Task 2: Ruling — reapply the last known event count after every `renderNav()` — collapsed rail makes the badge the only event signal; existing hash redraw must not hide it for up to 30 seconds.
- Task 2: Ruling — guard collapsed rail CSS with `min-width:641px` and move sticky assertions from `vp.w > 1000` to `vp.w > 640` — 641–1000 is now rail and must be tested as rail.
- Task 2: fix round 1/5 (4 addressed, 0 open; no git commits; scoped re-review PASS)
- Task 2: complete (baseline snapshot review clean; verify-ui 125/125; check-compat 12/12)
- Task 3: review found Important 1–2; fix round 1/5 pending.
- Task 3: Ruling — add exact duration/hold-window assertions and delay icon alignment until width begins shrinking — both are binding motion requirements, not polish.
- Task 3: fix round 1/5 (5 addressed, 0 open; no git commits; scoped re-review APPROVE)
- Task 3: complete (baseline snapshot review clean; verify-ui 133/133; check-compat 12/12)
- Task 3: minor (deferred): rail icon padding assumes no layout-consuming vertical scrollbar; two-digit badge may shift about 1px at state flip; expanded badge is absolutely positioned and relies on current label length.
- Task 4: fix round 1/5 (6 addressed, 0 open; no git commits; scoped re-review PASS)
- Task 4: complete (baseline snapshot review clean; verify-ui 158/158; check-compat 12/12; verify-web 218; smoke-api 263; check-mock 22; check-control-plane 90)
- Task 4: minor (deferred): global R and / shortcuts can script-click or focus background while overlay is open; hash redraw focus recovery does not explicitly yield to a higher modal; focus trap swallows Tab if focusing the next node fails.
- Task 5: fix round 1/5 (3 addressed, 0 open; no git commits; scoped re-review PASS)
- Task 5: complete (baseline snapshot review clean; verify-ui 158/158; five baselines all green)
- Final review: Important I-1/I-2/I-3 require one fix wave.
- Final review: Ruling — block global R and / shortcuts while overlay is open and add the two missing spec assertions — I-1/I-2 are real background-isolation leaks; I-3 is explicit spec coverage.
- Final fix wave: I-1/I-2/I-3 addressed; scoped re-review APPROVE; no new Critical/Important.
- Final: complete (verify-ui 164/164; check-compat 12/12; prior five baselines all green; no git commits)
- Final minor (deferred): unused captured values in shortcut test, stale 158-count comment, report wording on one replaced comment line.
- Final independent verification: verify-ui 164/164; smoke-api 263; check-mock 22; check-control-plane 90; check-compat 12; verify-web 218; all 0 failures; command exit 0.
- Final integration: no git repository; no merge/push/PR; current workspace and SDD audit artifacts preserved.
- Final rulings are listed in the delivery summary.

# @lakar/viewer

Lakar's interface: Dashboard, canvas editor (Layers, boards, Inspect, Checks), Settings. Vite + React + TS, served by
`lakard` at `http://127.0.0.1:<port>/app/` (loopback only, AD-14).

- **Visuals:** `design/lakar-ui.pen`; tokens in `src/tokens.css`, dark/light follows `prefers-color-scheme`.
- **Data:** `GET /viewer/docs`, `GET /viewer/docs/:slug`, then a session of its own (`POST /sessions`,
  `client: 'lakar-viewer'`) for `/docs/open`, `/screenshot`, `/inspect` and `/layout-check`. Edits go through the
  `/viewer/*` write routes.
- **Dependency direction:** the viewer must not depend on `@lakar/core`, `@lakar/exec` or `@lakar/icons`
  (`tests/dependency-direction.test.ts`).

## Build and dev

```bash
pnpm build                          # root: tsc -b, then the viewer build into packages/viewer/dist
pnpm --filter @lakar/viewer dev     # Vite dev server, proxied to lakard (LAKARD_URL, default 127.0.0.1:7466)
```

## DOM tests

Component tests run in the vitest project `viewer-dom` (jsdom, this package's `vitest.config.ts`); tests of pure logic
(`*.test.ts`) stay in the root `node` project. `pnpm test` at the root runs both and type-checks the DOM tests through
`tsconfig.test.json`. Background and case matrix: `_bmad-output/implementation-artifacts/spec-viewer-dom-harness.md`.

```bash
npx vitest run --project viewer-dom                          # all viewer DOM tests (from the repo root)
npx vitest run --project viewer-dom src/App.dom.test.tsx
```

How to write a new test:

- Name it `src/<Component>.dom.test.tsx`. `src/test/setup.ts` already installs the jest-dom matchers, the per-test stubs
  and `cleanup`.
- Render with `renderUi(<Component … />)` from `src/test/dom.tsx`; the result carries `user`
  (`@testing-library/user-event`). The viewer has no React provider; `api` and `activityHub` are module singletons
  isolated per test file.
- lakard data: register a route with `dom().daemon.on('GET', '/viewer/docs/demo', () => ({ doc }))` (return `data`;
  `throw fail('CONFLICT', 409)` for an AD-11 error). A route without a handler answers 404 `NOT_FOUND`. Check requests
  with `dom().daemon.find('PUT', '/viewer/focus')` (`body`, `headers`, `keepalive`).
- The `/viewer/events` stream: `stream.hello({ sessions, recent })`, `stream.event('call', { call })`, `stream.drop()`
  (the hub reconnects after 1 s). Events in `recent` use `nextSeq()` so the seq order matches.
- Browser APIs: `reducedMotion(true)` / `setMedia(fn)` for `matchMedia`; `dom().animate` records `Element.animate` (the
  element is in `mock.contexts`). `ResizeObserver`, pointer capture, `scrollIntoView`, `CSS.escape` and
  `URL.createObjectURL` are stubbed.
- Small ready-made documents live in `src/test/fixtures.ts` (`makeDoc(rev, extra)`, board `Board001`, frame `Card0001`).
  Live boards are really mounted into a shadow root; wait for their nodes with `waitFor`.
- Test behaviour people can see (role, label, class, request), not a component's internal state.

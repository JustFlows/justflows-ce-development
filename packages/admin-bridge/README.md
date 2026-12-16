# @justflows/admin-bridge

The tiny client a plugin's **admin app** (`manifest.adminApp`) uses to talk to
the Justflows admin shell.

A plugin admin screen runs in a same-origin `<iframe>` inside the admin. This
package is the entire contract between the two sides: a small `postMessage`
protocol — no shared framework, no host globals, no core React.

```ts
import { createAdminBridge } from "@justflows/admin-bridge";

const bridge = createAdminBridge();

bridge.onContext((ctx) => {
  // { locale, adminBase, routePath, theme } — render your app
});
bridge.onRoute((routePath) => {
  // the admin URL changed under your plugin's path — follow it in your router
});
bridge.autoResize();  // keep the iframe sized to your content
bridge.ready();        // tell the host you have mounted; it replies with context
```

## API

| Member | Purpose |
| ------ | ------- |
| `ready()` | announce the app mounted; the host replies by delivering `context` |
| `context()` | the last `AdminContext` delivered, or `null` |
| `onContext(fn)` | subscribe to context (replays the latest to late subscribers) |
| `onRoute(fn)` | host-driven navigation under your plugin's path subtree |
| `navigate(path)` | ask the host to go to another `/admin/…` page (or an absolute URL → new tab) |
| `reportSections(sections)` | publish content-editor menu entries (`{ id, label }`) |
| `onSection(fn)` | the host selected one of those entries |
| `reportHeight(px)` | one-off height report |
| `setVisible(visible)` | show or hide this frame's Home card; a `placement: "top"` card stays hidden until you show it |
| `busy(busy, label?)` | tell the admin that work the user waits on is running (or over); the admin shows its global loader with `label` |
| `track(work, label?)` | report busy while a promise (or a function returning one) runs, and end it however it ends; returns its result |
| `autoResize(el?)` | observe an element and report its height on change; returns a stop fn |
| `destroy()` | remove every listener/observer this bridge installed |

Design helpers, exported beside `createAdminBridge`:

| Export | Purpose |
| ------ | ------- |
| `syncHostDesign(theme?)` | copy the admin's colour tokens, typeface and light/dark scheme into the frame |
| `applySurface(surface)` | mark where the host shows the app (`page`, `sidebar` or `card`) and add the shared styles |
| `accordionSection(options)` | a collapsible section like the admin's own settings sections |
| `homeCard(options)` | a Home card's summary: one number, a note, and a line or bar chart, as one button that opens your plugin |
| `homeCardMessage(text)` | a quiet line in place of the number (nothing yet, or no access) |
| `applyAdminStyles()` | load the admin's primitive styles (buttons, fields, pills, cards, tables, toasts) and token defaults; opt in |
| `button`, `field`, `pill`, `card`, `table`, `toast` | the admin's primitives as DOM elements |
| `pagination({ page, pageSize, total, onPage, labels, locale })` | numbered pages with the total under a list, like the admin's own lists; loads its own styles. `pageItems(page, pages)` gives the numbers alone |
| `icon(name)`, `iconMarkup(name)`, `ADMIN_ICONS`, `lineIconFor` | the admin's line icons, the same set the admin uses; `lineIconFor` maps a name or common emoji to one |

See [Look like the admin](https://github.com/JustFlows/justflows-ce/blob/main/docs/PLUGINS.md#look-like-the-admin) for an example and the icon names.

## Notes

- The iframe is **same-origin**: read the CSRF cookie yourself
  (`document.cookie` → `jf_csrf`, send it as `X-CSRF-Token`) and call your
  plugin's own `ctx.http` routes for data. Nothing is proxied through core.
- Messages are validated on both ends by `event.origin` **and** `event.source`.
- No dependencies. Ship it in your admin build (bundle it, or vendor
  `dist/index.js` beside your `index.html`).

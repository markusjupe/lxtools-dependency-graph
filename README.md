# LXTools Dependency Graph (iApps LX)

Object dependency explorer.

> **Disclaimer:** Independent community project. Not affiliated with, endorsed or supported by F5, Inc. BIG-IP®, TMOS®, iApps®, iRules® are trademarks of F5, Inc.

Read-only dependency and where-used view for BIG-IP LTM, packaged as an iApps LX RPM.
Companion to the TMOS sys db Explorer. Authored by Markus Jupe. For lab / debug use only. Not an F5 product.

## Screenshots

The screenshots use the fictional demo configuration from `test/demo-raw.js` (no customer data).

![Overview: object list, type filters and empty graph](docs/screenshots/overview.png)

*Overview: object list with the type counts, partition filter, and the "Hide objects with 0×" option.*

![Graph view with object details](docs/screenshots/graph-detail.png)

*Graph view: a virtual server traced down to profiles, iRules, pools, members, nodes and monitors. The detail panel lists the properties, the tmsh command and the uses.*

![Hide objects with 0× enabled](docs/screenshots/hide-zero-filter.png)

*With "Hide objects with 0×" enabled, non-virtual objects that nothing references are removed from the list and the type counts (here: Pool 9 → 7).*

![Unused and broken references](docs/screenshots/unused-broken.png)

*Unused & broken: unreferenced objects, broken references and pools without an available member.*

## What it shows

```
Virtual Server ─┬─ default / last-hop pool ── Pool ── Member ── Node ── Monitor
                ├─ iRules ──(code scan)──► pools, data groups, procs (call), snatpools, virtuals
                ├─ LTM policies ──(forward actions)──► pools / virtuals / snatpools
                ├─ profiles (with context) ──defaults-from──► parent profile
                ├─ persistence + fallback persistence
                └─ SNAT pool
Pool / Member / Node ── monitor rule (incl. "min n of {…}"), monitor defaults-from chain
```

- **Uses**: everything an object depends on (down to members, nodes, monitors).
- **Where-used**: every object that references it, up to the virtual servers.
- **Impact**: number of enabled VS reached by a change, with the shortest reference path; copy as Markdown table for change requests.
- **Unused & broken**: unreferenced pools, iRules, data groups, monitors, profiles, persistence profiles, policies, SNAT pools, nodes; references to missing objects; pools without a member in state `up`.
- Sidebar: "Hide objects with 0×" hides non-virtual objects that nothing references (the rows whose badge reads 0×). Virtual servers are never hidden.
- Exports: JSON graph, CSV relations, SVG of the current view, Mermaid flowchart (clipboard).

## Install

1. iApps › Package Management LX › Import › `lxtools-dependency-graph-1.0.0-0001.noarch.rpm`
   (or `POST /mgmt/shared/iapp/package-management-tasks` with `operation: INSTALL`).
2. Open `https://<mgmt-ip>/iapps/lxtools-dependency-graph/index.html`.
3. The worker registers an Applications LX entry `LXTools Dependency Graph` on start (`registerTemplate` in `config.json`), the same way the other LX apps on BIG-IP do. It should appear in the Applications LX list and open the UI.

Files land in `/var/config/rest/iapps/lxtools-dependency-graph/` (`nodejs/`, `presentation/`). The directory must match the RPM package name, otherwise the LX installer fails with `FileNotFoundException`.
Target: TMOS 14.1+. Worker and core are plain ES5 so they run on the older Node versions of restnoded.
Tested on BIG-IP 21.1.0.4: package install, worker endpoints, server-mode graph (`?action=graph`). The UI was rendered in a headless browser with the fictional demo data (see Screenshots). A browser test against the live device is not verified yet.

## Data source modes

| Mode | How | RBAC | Default |
|---|---|---|---|
| Direct | Browser reads `/mgmt/tm/ltm/...` with the user's session or a token from the sign-in dialog | Follows the user's role | yes |
| Server | Worker `GET /mgmt/shared/lxtools/dependency-graph?action=graph` collects via restjavad | Runs in admin context, bypasses the caller's role | **off** |

Enable server mode only if every user who can reach `/mgmt` may see the full LTM configuration including iRule code:
`/var/config/rest/iapps/lxtools-dependency-graph/nodejs/config.json` → `"allowServerMode": true`, then `bigstart restart restnoded`.
`config.json` is marked `%config(noreplace)` and survives upgrades of the package.

## API calls (all GET, read-only)

`/tm/sys/version`, `/tm/ltm/virtual?expandSubcollections=true`, `/tm/ltm/pool?expandSubcollections=true`, `/tm/ltm/node`, `/tm/ltm/rule`,
`/tm/ltm/snatpool`, `/tm/ltm/data-group/internal|external` (records are not read), `/tm/ltm/policy` + rules per policy,
`/tm/ltm/monitor|profile|persistence` + every sub-type (`$select` reduced). Concurrency 6. Approx. 80–120 requests on a typical system.

## Known limits

- iRule relations come from a static code scan. Names built at runtime (`pool $var`, `class match … $dg`) are not detected. A name match without a preceding keyword is shown as a dashed "name match only" edge and can be hidden.
- "Unused" only covers LTM references. APM, AFM, ASM, GTM/DNS, iRules LX, AS3 tenants and external automation can still use an object.
- Member and node state is the configuration status at read time, not live statistics.
- Built-in `/Common` objects are detected heuristically (no `defaults-from`, or well-known names such as `f5-tcp-progressive`).
- Very large configurations (several thousand VS) are read completely into the browser; the graph view always shows a sub-graph around the selected object.
- Route domains (`%n`) are kept as part of the name.

## Build

```
./build.sh          # runs tests, inlines core into index.html, builds RPM via rpmbuild
node test/core.test.js
node test/worker.test.js
```

Layout:

```
src/nodejs/depGraphWorker.js        restnoded worker (/mgmt/shared/lxtools/dependency-graph)
src/nodejs/lib/depgraph-core.js     shared collector, graph builder, iRule scanner, analysis (ES5, UMD)
src/nodejs/config.json              allowServerMode, registerTemplate, concurrency
src/presentation/index.src.html     UI template (no external resources, no CDN)
test/                               test fixture (fictional configuration, not shipped) and tests
```

## Uninstall

iApps › Package Management LX › select package › Uninstall. The worker removes nothing on uninstall; delete the entry `LXTools Dependency Graph` (and any old `DependencyGraphExplorer` template) via `/mgmt/shared/iapp/blocks` if it is still listed.

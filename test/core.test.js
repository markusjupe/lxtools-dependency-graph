'use strict';
var assert = require('assert');
var DG = require('../src/nodejs/lib/depgraph-core.js');
var demo = require('./demo-raw.js')();

var g = DG.build(demo);
var idx = DG.index(g);
function has(from, to, rel) {
  return g.edges.some(function (e) { return e.from === from && e.to === to && (!rel || e.rel === rel); });
}

// util
assert.strictEqual(DG._util.memberToNode('/Common/10.0.0.1:80'), '/Common/10.0.0.1');
assert.strictEqual(DG._util.memberToNode('/Common/2001:db8::1.443'), '/Common/2001:db8::1');
assert.strictEqual(DG._util.memberToNode('/Common/app.example.com:443'), '/Common/app.example.com');
assert.deepStrictEqual(DG._util.parseMonitorRule('min 1 of { /Common/http /Common/tcp }'), ['/Common/http', '/Common/tcp']);
assert.deepStrictEqual(DG._util.parseMonitorRule('default'), []);

// structural edges
assert(has('virtual:/Common/vs_web_https', 'pool:/Common/pool_web_prod', 'default-pool'));
assert(has('pool:/Common/pool_web_prod', 'monitor:/Common/mon_http_health', 'monitor'));
assert(has('member:/Common/pool_web_prod|/Common/10.10.1.11:80', 'node:/Common/10.10.1.11', 'node'));
assert(has('node:/Common/10.10.1.11', 'monitor:/Common/icmp', 'monitor'));
assert(has('member:/Common/pool_api_v2|/Common/10.10.3.31:9443', 'monitor:/Common/tcp', 'monitor'));
assert(has('virtual:/Common/vs_web_https', 'snatpool:/Common/snat_dmz', 'snatpool'));
assert(has('virtual:/Common/vs_web_https', 'persistence:/Common/src_addr_30m', 'fallback-persistence'));
assert(has('policy:/Common/pol_host_routing', 'pool:/Common/pool_portal', 'policy:pool'));
assert(has('profile:/Common/http_xff_hsts', 'profile:/Common/http_xff', 'inherits'));
assert(has('monitor:/Tenant_A/mon_shop_health', 'monitor:/Common/mon_https_api', 'inherits'));

// iRule scanning
assert(has('irule:/Common/irule_api_routing', 'pool:/Common/pool_api_v2', 'code:pool'));
assert(has('irule:/Common/irule_api_routing', 'pool:/Common/pool_api_v1', 'code:pool'));
assert(has('irule:/Common/irule_api_routing', 'datagroup:/Common/dg_api_paths', 'code:class'));
assert(has('irule:/Common/irule_api_routing', 'irule:/Common/lib_common', 'code:call'));
assert(has('irule:/Tenant_A/irule_shop_canary', 'datagroup:/Common/dg_blocklist', 'code:class'), 'partition fallback to /Common');
assert(has('irule:/Tenant_A/irule_shop_canary', 'pool:/Tenant_A/pool_shop_canary', 'code:pool'));
// comment must not create edges; unknown pool must not create a node (only known names are matched)
assert(!g.nodes.some(function (n) { return n.fullPath === '/Common/pool_does_not_exist'; }));

// impact: monitor mon_https_api -> pool_api_v1/v2 + Tenant_A monitor -> pools -> VS
var imp = DG.impactedVirtuals(idx, 'monitor:/Common/mon_https_api').map(function (n) { return n.fullPath; });
assert.deepStrictEqual(imp, ['/Common/vs_api_https', '/Tenant_A/vs_shop_https']);
var imp2 = DG.impactedVirtuals(idx, 'datagroup:/Common/dg_blocklist').map(function (n) { return n.fullPath; });
assert.deepStrictEqual(imp2, ['/Common/vs_api_https', '/Common/vs_web_https', '/Tenant_A/vs_shop_https']);
var imp3 = DG.impactedVirtuals(idx, 'node:/Common/10.10.3.31').map(function (n) { return n.fullPath; });
assert.deepStrictEqual(imp3, ['/Common/vs_api_https', '/Common/vs_portal_https']);

// report
var r = DG.report(g, idx);
var unused = r.unused.map(function (n) { return n.id; });
['irule:/Common/irule_orphan_test', 'datagroup:/Common/dg_unused_old', 'monitor:/Common/mon_legacy_unused',
  'profile:/Common/http_old_unused', 'policy:/Common/pol_unused', 'datagroup:/Common/dg_geo_ext'].forEach(function (id) {
  assert(unused.indexOf(id) >= 0, 'expected unused ' + id);
});
['monitor:/Common/http', 'profile:/Common/f5-tcp-progressive', 'datagroup:/Common/private_net', 'irule:/Common/_sys_https_redirect',
  'pool:/Common/pool_sorry', 'monitor:/Common/mon_legacy_unused_x'].forEach(function (id) {
  assert(unused.indexOf(id) < 0, 'not expected unused ' + id);
});
assert(r.poolsWithoutUpMembers.some(function (n) { return n.id === 'pool:/Common/pool_legacy'; }));

// subgraph
var sg = DG.subgraph(g, idx, 'pool:/Common/pool_api_v1', 'up', 3, {});
assert(sg.nodes.some(function (n) { return n.id === 'virtual:/Common/vs_api_https'; }));
assert(sg.nodes.some(function (n) { return n.id === 'irule:/Common/irule_api_routing'; }));

// collector with fake fetch
var calls = [];
DG.collect(function (p) {
  calls.push(p);
  if (p === '/tm/ltm/monitor') { return Promise.resolve({ items: [{ reference: { link: 'https://localhost/mgmt/tm/ltm/monitor/http?ver=17.1.2' } }] }); }
  if (p.indexOf('/tm/ltm/monitor/http') === 0) { return Promise.resolve({ items: [{ name: 'http', partition: 'Common', fullPath: '/Common/http', kind: 'tm:ltm:monitor:http:httpstate' }] }); }
  if (p === '/tm/ltm/profile') { return Promise.reject(new Error('HTTP 500')); }
  return Promise.resolve({ items: [] });
}, { fullInventory: true }).then(function (raw) {
  assert.strictEqual(raw.monitors.length, 1);
  assert(raw.warnings.some(function (w) { return /profiles/.test(w); }));
  assert(calls.indexOf('/tm/ltm/monitor/http?$select=name,partition,fullPath,defaultsFrom,kind,description') >= 0);
  console.log('OK - nodes:', g.nodes.length, 'edges:', g.edges.length, 'unused:', r.unused.length, 'missing:', r.missing.length);
}).catch(function (e) { console.error(e); process.exit(1); });

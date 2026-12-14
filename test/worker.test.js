'use strict';
var assert = require('assert'), fs = require('fs'), path = require('path');
var W = require('../src/nodejs/depGraphWorker.js');
var demo = require('./demo-raw.js')();
var cfgPath = path.join(__dirname, '../src/nodejs/config.json'), orig = fs.readFileSync(cfgPath, 'utf8');
function op(p) { var o = { status: 200, uri: require('url').parse('http://x/mgmt/shared/lxtools/dependency-graph/' + p, true),
  getUri: function () { return this.uri; }, setStatusCode: function (s) { this.status = s; }, setContentType: function () {}, setBody: function (b) { this.body = b; } }; return o; }
function worker() {
  var w = new W(); w.logger = { info: function () {}, warning: function () {}, severe: console.error };
  w.restOperationFactory = { createRestOperationInstance: function () { var o = { setUri: function (u) { o.u = u; return o; }, setIdentifiedDeviceRequest: function () { return o; }, setContentType: function () { return o; }, setBody: function () { return o; } }; return o; } };
  var map = { '/tm/ltm/virtual': { items: demo.virtuals }, '/tm/ltm/pool': { items: demo.pools }, '/tm/ltm/node': { items: demo.nodes }, '/tm/ltm/rule': { items: demo.rules } };
  w.restRequestSender = { sendGet: function (o) { var p = o.u.pathname.replace('/mgmt', ''); return Promise.resolve({ getBody: function () { return map[p] || { items: [] }; } }); } };
  return w;
}
function run(w, p) { return new Promise(function (res) { var o = op(p); w.completeRestOperation = function () { res(o); }; w.onGet(o); }); }
(async function () {
  var w = worker();
  var i = await run(w, 'info'); assert.strictEqual(i.status, 200); assert.strictEqual(i.body.serverMode, false);
  var gi = await run(w, '?action=info'); assert.strictEqual(gi.status, 200); assert.strictEqual(gi.body.serverMode, false);
  var g = await run(w, 'graph'); assert.strictEqual(g.status, 403);
  g = await run(w, '?action=graph'); assert.strictEqual(g.status, 403);
  fs.writeFileSync(cfgPath, JSON.stringify({ allowServerMode: true }));
  try { g = await run(w, 'graph'); assert.strictEqual(g.status, 200); assert(g.body.nodes.length > 30); assert.strictEqual(g.body.meta.source, 'server'); }
  finally { fs.writeFileSync(cfgPath, orig); }
  console.log('worker OK, server-mode nodes:', g.body.nodes.length);
})().catch(function (e) { fs.writeFileSync(cfgPath, orig); console.error(e); process.exit(1); });

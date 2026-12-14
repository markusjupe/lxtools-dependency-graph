/*
 * LXTools Dependency Graph - iControl LX worker (restnoded)
 *
 *   GET /mgmt/shared/lxtools/dependency-graph?action=info   -> version, mode, settings
 *   GET /mgmt/shared/lxtools/dependency-graph?action=graph  -> graph built server-side (only if enabled in config.json)
 *       &full=false   skip monitor/profile/persistence inventory
 *   (restnoded does not route /mgmt/shared/lxtools/dependency-graph/<sub> to the worker, hence the query form)
 *
 * Read-only. Never writes TMOS configuration.
 * Security: server-side collection runs in the restnoded (admin) context and would bypass the
 * caller's RBAC role. It is therefore DISABLED by default ("allowServerMode": false in config.json).
 * The UI's default "Direct" mode queries iControl REST in the browser with the user's own session.
 *
 * Authored by Markus Jupe - For lab / debug use only.
 */
'use strict';

var fs = require('fs');
var path = require('path');
var url = require('url');
var core = require('./lib/depgraph-core.js');

var BLOCK_NAME = 'LXTools Dependency Graph';  // display name of the Applications LX entry
var PKG_DIR = 'lxtools-dependency-graph';       // install dir = RPM package name (served under /iapps/<PKG_DIR>/)
var CONFIG_FILE = path.join(__dirname, 'config.json');

function readConfig() {
  var cfg = { allowServerMode: false, registerTemplate: true, concurrency: 6 };
  try {
    var c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    Object.keys(c).forEach(function (k) { cfg[k] = c[k]; });
  } catch (e) { /* defaults */ }
  return cfg;
}

function DepGraphWorker() {
  this.state = {};
}

DepGraphWorker.prototype.WORKER_URI_PATH = 'shared/lxtools/dependency-graph';
DepGraphWorker.prototype.isPublic = true;
DepGraphWorker.prototype.isSingleton = true;
DepGraphWorker.prototype.isPersisted = false;

DepGraphWorker.prototype.onStart = function (success) {
  this.logger.info('[DependencyGraphExplorer] worker starting, version ' + core.VERSION);
  success();
};

DepGraphWorker.prototype.onStartCompleted = function (success) {
  var self = this;
  var cfg = readConfig();
  if (cfg.registerTemplate) {
    // Best effort: register the Applications LX entry so the UI can be opened from
    // iApps > Application Services > Applications LX. Never blocks startup.
    self.registerTemplate().then(null, function (err) {
      self.logger.warning('[DependencyGraphExplorer] template registration skipped: ' + (err && err.message));
    });
  }
  success();
};

/* ------------------------------------------------------------------ */
/* local iControl REST access (restjavad on localhost)                 */
/* ------------------------------------------------------------------ */
DepGraphWorker.prototype.localUri = function (p) {
  return url.parse('http://localhost:8100/mgmt' + p);
};

DepGraphWorker.prototype.restCall = function (method, p, body) {
  var self = this;
  var op = self.restOperationFactory.createRestOperationInstance()
    .setUri(self.localUri(p))
    .setIdentifiedDeviceRequest(true)
    .setContentType('application/json');
  if (body !== undefined) { op.setBody(body); }
  return new Promise(function (resolve, reject) {
    var sender = self.restRequestSender;
    var fn = method === 'POST' ? sender.sendPost : sender.sendGet;
    fn.call(sender, op).then(function (resp) {
      var b = resp.getBody();
      if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { /* keep */ } }
      resolve(b);
    }, function (err) {
      reject(new Error((err && err.message) || ('REST ' + method + ' ' + p + ' failed')));
    });
  });
};

// Registers the "Applications LX" entry the GUI lists. Same shape as the other LX apps on BIG-IP
// (state BOUND, processors/noop, presentation link).
// restnoded starts the worker twice on install. A lock file makes only one start register;
// BOUND blocks cannot be deleted over REST, so a duplicate would stay in the GUI.
var REGISTER_LOCK = '/var/tmp/lxtools-dependency-graph.register.lock';
var LOCK_STALE_MS = 120000;

function acquireRegisterLock() {
  try { fs.closeSync(fs.openSync(REGISTER_LOCK, 'wx')); return true; } catch (e) { /* exists */ }
  try {
    if (Date.now() - fs.statSync(REGISTER_LOCK).mtime.getTime() > LOCK_STALE_MS) {
      fs.unlinkSync(REGISTER_LOCK);
      return acquireRegisterLock();
    }
  } catch (e) { /* removed meanwhile */ }
  return false;
}

function releaseRegisterLock() {
  try { fs.unlinkSync(REGISTER_LOCK); } catch (e) { /* already gone */ }
}

DepGraphWorker.prototype.registerTemplate = function () {
  var self = this;
  if (!acquireRegisterLock()) {
    self.logger.info('[DependencyGraphExplorer] another start is registering the Applications LX entry; skipping');
    return Promise.resolve();
  }
  return self.restCall('GET', '/shared/iapp/blocks').then(function (resp) {
    var exists = (resp && resp.items || []).some(function (b) { return b.name === BLOCK_NAME; });
    if (exists) { return; }
    return self.restCall('POST', '/shared/iapp/blocks', {
      name: BLOCK_NAME,
      state: 'BOUND',
      inputProperties: [],
      dataProperties: [],
      configurationProcessorReference: { link: 'https://localhost/mgmt/shared/iapp/processors/noop' },
      presentationHtmlReference: { link: 'https://localhost/iapps/' + PKG_DIR + '/index.html' }
    }).then(function () {
      self.logger.info('[DependencyGraphExplorer] Applications LX entry registered: ' + BLOCK_NAME);
    });
  }).then(function () { releaseRegisterLock(); }, function (err) { releaseRegisterLock(); throw err; });
};

/* ------------------------------------------------------------------ */
/* HTTP handlers                                                        */
/* ------------------------------------------------------------------ */
DepGraphWorker.prototype.reply = function (restOperation, status, body) {
  restOperation.setStatusCode(status);
  restOperation.setContentType('application/json');
  restOperation.setBody(body);
  this.completeRestOperation(restOperation);
};

DepGraphWorker.prototype.onGet = function (restOperation) {
  var self = this;
  var uri = restOperation.getUri();
  var pathname = uri.pathname || '';
  var query = uri.query || {};
  if (typeof query === 'string') { query = require('querystring').parse(query); }
  var cfg = readConfig();
  // restnoded does not dispatch sub-paths to this worker (they 404 before reaching onGet),
  // so the UI uses the base path with ?action=info|graph. The path form stays for tests/tools.
  var sub = pathname.replace(/^.*\/shared\/lxtools\/dependency-graph\/?/, '');
  if (!sub && query.action) { sub = String(query.action); }

  if (sub === '' || sub === 'info') {
    return self.reply(restOperation, 200, {
      name: 'LXTools Dependency Graph', version: core.VERSION, author: 'Markus Jupe',
      serverMode: !!cfg.allowServerMode, readOnly: true
    });
  }

  if (sub === 'graph') {
    if (!cfg.allowServerMode) {
      return self.reply(restOperation, 403, {
        code: 403,
        message: 'Server mode disabled. Use Direct mode in the UI, or set "allowServerMode": true in ' + CONFIG_FILE +
          ' (runs collection in admin context and bypasses the caller RBAC role).'
      });
    }
    var started = Date.now();
    var fetchJson = function (p) { return self.restCall('GET', p); };
    return core.collect(fetchJson, { fullInventory: query.full !== 'false', concurrency: cfg.concurrency || 6 })
      .then(function (raw) {
        raw.source = 'server';
        var g = core.build(raw);
        g.meta.durationMs = Date.now() - started;
        self.reply(restOperation, 200, g);
      })
      .then(null, function (err) {
        self.logger.severe('[DependencyGraphExplorer] graph build failed: ' + (err && err.stack || err));
        self.reply(restOperation, 500, { code: 500, message: String(err && err.message || err) });
      });
  }

  return self.reply(restOperation, 404, { code: 404, message: 'Unknown endpoint: ' + sub });
};

// Explicitly read-only
['onPost', 'onPut', 'onPatch', 'onDelete'].forEach(function (m) {
  DepGraphWorker.prototype[m] = function (restOperation) {
    this.reply(restOperation, 405, { code: 405, message: 'Read-only extension' });
  };
});

module.exports = DepGraphWorker;

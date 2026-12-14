/*
 * LXTools Dependency Graph - shared core
 * Collector (iControl REST, read-only) + graph builder + analysis.
 * ES5 on purpose: runs inside restnoded (Node 4.x/6.x/8.x on older TMOS) and in the browser.
 *
 * Authored by Markus Jupe - For lab / debug use only.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.DepGraph = factory(); }
}(this, function () {
  'use strict';

  var VERSION = '1.0.0';

  /* ------------------------------------------------------------------ */
  /* Object types: rank = column in the graph (left -> right)            */
  /* ------------------------------------------------------------------ */
  var TYPES = {
    virtual:     { label: 'Virtual Server', short: 'VS',   rank: 0 },
    policy:      { label: 'LTM Policy',     short: 'POL',  rank: 1 },
    irule:       { label: 'iRule',          short: 'RULE', rank: 1 },
    profile:     { label: 'Profile',        short: 'PROF', rank: 1 },
    persistence: { label: 'Persistence',    short: 'PERS', rank: 1 },
    pool:        { label: 'Pool',           short: 'POOL', rank: 2 },
    snatpool:    { label: 'SNAT Pool',      short: 'SNAT', rank: 2 },
    datagroup:   { label: 'Data Group',     short: 'DG',   rank: 2 },
    member:      { label: 'Pool Member',    short: 'MBR',  rank: 3 },
    node:        { label: 'Node',           short: 'NODE', rank: 4 },
    monitor:     { label: 'Monitor',        short: 'MON',  rank: 5 }
  };

  var REL_LABEL = {
    'default-pool': 'default pool',
    'irule': 'iRule',
    'profile': 'profile',
    'persistence': 'persistence',
    'fallback-persistence': 'fallback persistence',
    'policy': 'LTM policy',
    'snatpool': 'SNAT pool',
    'last-hop-pool': 'last-hop pool',
    'member': 'member',
    'node': 'node',
    'monitor': 'monitor',
    'inherits': 'defaults-from',
    'code:pool': 'iRule code: pool',
    'code:class': 'iRule code: class',
    'code:call': 'iRule code: call proc',
    'code:virtual': 'iRule code: virtual',
    'code:snatpool': 'iRule code: snatpool',
    'policy:pool': 'policy action: pool',
    'policy:virtual': 'policy action: virtual',
    'policy:snatpool': 'policy action: snatpool'
  };

  var SYSTEM_DG = { '/Common/private_net': 1, '/Common/images': 1, '/Common/aol': 1 };
  // Heuristic: well-known objects shipped with TMOS in /Common that derive from a base profile/monitor.
  var BUILTIN_RE = /^\/Common\/(f5-|wom-|apm-|splitsession-|mptcp-mobile-optimized|tcp-(lan|wan|mobile)-optimized|tcp-legacy|clientssl-(secure|insecure-compatible|quic)|serverssl-(secure|insecure-compatible)|http-(explicit|transparent|proxy-connect)|optimized-caching|http_head_f5|https_head_f5|https_443|gateway_icmp|udp_gtm_dns|udp_decrement_ttl|webacceleration|ipother)/;
  function isBuiltin(path, df) {
    if (partitionOf(path) !== 'Common') { return false; }
    return (!df || df === 'none') || BUILTIN_RE.test(path);
  }

  /* ------------------------------------------------------------------ */
  /* Helpers                                                              */
  /* ------------------------------------------------------------------ */
  function partitionOf(fullPath) {
    if (!fullPath || fullPath.charAt(0) !== '/') { return 'Common'; }
    return fullPath.split('/')[1] || 'Common';
  }
  function shortName(fullPath) {
    if (!fullPath) { return ''; }
    var p = fullPath.split('/');
    return p[p.length - 1];
  }
  function fp(obj) {
    if (!obj) { return ''; }
    if (obj.fullPath) { return obj.fullPath; }
    return '/' + (obj.partition || 'Common') + '/' + (obj.subPath ? obj.subPath + '/' : '') + obj.name;
  }
  function trim(s) { return (s || '').replace(/^\s+|\s+$/g, ''); }
  function items(resp) { return (resp && resp.items) ? resp.items : []; }
  function linkToPath(link) {
    return (link || '').replace(/^https?:\/\/[^\/]+\/mgmt/, '').split('?')[0];
  }
  function kindType(kind) {
    // tm:ltm:profile:http:httpstate -> http
    var p = (kind || '').split(':');
    return p.length > 3 ? p[3] : '';
  }
  function parseMonitorRule(str) {
    // "/Common/http and /Common/tcp" | "min 1 of { /Common/http /Common/tcp }" | "default" | "none"
    var out = [];
    var m = (str || '').match(/\/[^\s{}]+/g);
    if (m) { for (var i = 0; i < m.length; i++) { out.push(m[i]); } }
    return out;
  }
  function memberToNode(memberFullPath, partition) {
    // "/Common/10.0.0.1:80" -> "/Common/10.0.0.1";  "/Common/2001:db8::1.80" -> "/Common/2001:db8::1"
    var name = shortName(memberFullPath);
    var colons = (name.match(/:/g) || []).length;
    var sep = colons > 1 ? '.' : ':';
    var idx = name.lastIndexOf(sep);
    var nodeName = idx > 0 ? name.substring(0, idx) : name;
    var prefix = memberFullPath.substring(0, memberFullPath.length - name.length);
    if (!prefix) { prefix = '/' + (partition || 'Common') + '/'; }
    return prefix + nodeName;
  }
  function stripPartition(dest) {
    if (!dest) { return ''; }
    var s = shortName(dest);
    return s;
  }

  function mapLimit(list, limit, fn) {
    return new Promise(function (resolve) {
      var results = new Array(list.length);
      var next = 0, active = 0, done = 0;
      if (!list.length) { resolve(results); return; }
      function launch() {
        while (active < limit && next < list.length) {
          (function (i) {
            active++;
            Promise.resolve().then(function () { return fn(list[i], i); })
              .then(function (r) { results[i] = r; }, function (e) { results[i] = { __error: e }; })
              .then(function () {
                active--; done++;
                if (done === list.length) { resolve(results); } else { launch(); }
              });
          }(next++));
        }
      }
      launch();
    });
  }

  /* ------------------------------------------------------------------ */
  /* Collector                                                            */
  /* fetchJson(path) -> Promise<object>; path is relative to /mgmt        */
  /* ------------------------------------------------------------------ */
  function collect(fetchJson, opts, onProgress) {
    opts = opts || {};
    var full = opts.fullInventory !== false;
    var limit = opts.concurrency || 6;
    var raw = { collectedAt: new Date().toISOString(), fullInventory: full, warnings: [] };
    var step = 0;
    function progress(msg) { step++; if (onProgress) { try { onProgress(msg, step); } catch (e) { /* ignore */ } } }
    function get(path, key) {
      progress(key || path);
      return Promise.resolve().then(function () { return fetchJson(path); }).then(null, function (err) {
        raw.warnings.push((key || path) + ': ' + (err && err.message ? err.message : String(err)));
        return { items: [] };
      });
    }
    function typedCollection(listPath, select, key) {
      return get(listPath, key + ' (types)').then(function (resp) {
        var links = [];
        items(resp).forEach(function (it) {
          if (it.reference && it.reference.link) { links.push(linkToPath(it.reference.link)); }
        });
        return mapLimit(links, limit, function (p) {
          return get(p + '?$select=' + select, key + ' ' + shortName(p));
        });
      }).then(function (arr) {
        var out = [];
        arr.forEach(function (r) { items(r).forEach(function (x) { out.push(x); }); });
        return out;
      });
    }

    var jobs = [
      get('/tm/sys/version', 'sys version').then(function (r) {
        try {
          var e = r.entries; var k = Object.keys(e)[0]; var ne = e[k].nestedStats.entries;
          raw.version = (ne.Version && ne.Version.description) + ' ' + (ne.Build && ne.Build.description || '');
        } catch (x) { raw.version = 'unknown'; }
      }),
      get('/tm/ltm/virtual?expandSubcollections=true', 'virtual servers').then(function (r) { raw.virtuals = items(r); }),
      get('/tm/ltm/pool?expandSubcollections=true', 'pools').then(function (r) { raw.pools = items(r); }),
      get('/tm/ltm/node', 'nodes').then(function (r) { raw.nodes = items(r); }),
      get('/tm/ltm/rule', 'iRules').then(function (r) { raw.rules = items(r); }),
      get('/tm/ltm/snatpool', 'snat pools').then(function (r) { raw.snatpools = items(r); }),
      get('/tm/ltm/data-group/internal?$select=name,partition,fullPath,type,description', 'data groups internal').then(function (r) { raw.dgInternal = items(r); }),
      get('/tm/ltm/data-group/external?$select=name,partition,fullPath,type,externalFileName,description', 'data groups external').then(function (r) { raw.dgExternal = items(r); }),
      get('/tm/ltm/policy?$select=name,partition,fullPath,status,strategy,description', 'LTM policies').then(function (r) {
        var pols = items(r);
        return mapLimit(pols, limit, function (p) {
          var path = '/tm/ltm/policy/' + fp(p).replace(/\//g, '~') + '/rules?expandSubcollections=true';
          return get(path, 'policy rules ' + p.name).then(function (rr) { p.rules = items(rr); return p; });
        }).then(function () { raw.policies = pols; });
      })
    ];
    if (full) {
      jobs.push(typedCollection('/tm/ltm/monitor', 'name,partition,fullPath,defaultsFrom,kind,description', 'monitors').then(function (a) { raw.monitors = a; }));
      jobs.push(typedCollection('/tm/ltm/profile', 'name,partition,fullPath,defaultsFrom,kind,description', 'profiles').then(function (a) { raw.profiles = a; }));
      jobs.push(typedCollection('/tm/ltm/persistence', 'name,partition,fullPath,defaultsFrom,kind,description', 'persistence').then(function (a) { raw.persistence = a; }));
    }
    return Promise.all(jobs).then(function () { return raw; });
  }

  /* ------------------------------------------------------------------ */
  /* iRule code scanner (heuristic, read-only)                            */
  /* ------------------------------------------------------------------ */
  var KW = {
    pool: { kw: { 'pool': 2, 'active_members': 3, 'members': 3, 'LB::status': 3 }, rel: 'code:pool' },
    datagroup: { kw: { 'class': 6, 'matchclass': 4, 'findclass': 4 }, rel: 'code:class' },
    snatpool: { kw: { 'snatpool': 1 }, rel: 'code:snatpool' },
    virtual: { kw: { 'virtual': 1 }, rel: 'code:virtual' }
  };

  function scanIRule(code, rulePath, lookup) {
    var found = [];
    if (!code) { return found; }
    var clean = code.split('\n').map(function (l) {
      return /^\s*#/.test(l) ? '' : l;
    }).join('\n');
    var tokens = clean.match(/[A-Za-z0-9_.\-\/~:]+/g) || [];
    var part = partitionOf(rulePath);
    function resolve(type, tok) {
      var map = lookup[type];
      if (!map) { return null; }
      if (tok.charAt(0) === '/') { return map[tok] ? tok : null; }
      var c1 = '/' + part + '/' + tok, c2 = '/Common/' + tok;
      if (map[c1]) { return c1; }
      if (map[c2]) { return c2; }
      return null;
    }
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      // proc calls: call lib::proc  |  call /Common/lib::proc
      if (tok === 'call' && tokens[i + 1] && tokens[i + 1].indexOf('::') > 0) {
        var ruleRef = tokens[i + 1].split('::')[0];
        var target = resolve('irule', ruleRef);
        if (target && target !== rulePath) { found.push({ type: 'irule', path: target, rel: 'code:call', confidence: 'high' }); }
        continue;
      }
      if (tok.indexOf('::') >= 0 || tok.charAt(0) === '-') { continue; }
      for (var type in KW) {
        if (!KW.hasOwnProperty(type)) { continue; }
        var p = resolve(type, tok);
        if (!p) { continue; }
        var conf = 'low';
        var kws = KW[type].kw;
        for (var k in kws) {
          if (!kws.hasOwnProperty(k)) { continue; }
          for (var b = 1; b <= kws[k] && i - b >= 0; b++) {
            if (tokens[i - b] === k) { conf = 'high'; break; }
          }
          if (conf === 'high') { break; }
        }
        if (conf === 'low' && (shortName(p).length < 4 || type === 'virtual' || type === 'snatpool')) { continue; }
        found.push({ type: type, path: p, rel: KW[type].rel, confidence: conf });
      }
    }
    // dedupe, keep highest confidence
    var seen = {}, out = [];
    found.forEach(function (f) {
      var key = f.type + '|' + f.path + '|' + f.rel;
      if (!seen[key]) { seen[key] = f; out.push(f); }
      else if (f.confidence === 'high') { seen[key].confidence = 'high'; }
    });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Graph builder                                                        */
  /* ------------------------------------------------------------------ */
  function build(raw) {
    var nodes = {}, edges = [], edgeKeys = {};
    var inventoried = {
      virtual: true, pool: true, member: true, node: true, irule: true, snatpool: true,
      datagroup: true, policy: true,
      monitor: !!raw.monitors, profile: !!raw.profiles, persistence: !!raw.persistence
    };

    function add(type, path, attrs, extra) {
      var id = type + ':' + path;
      var n = nodes[id];
      if (!n) {
        n = nodes[id] = { id: id, type: type, fullPath: path, name: shortName(path), partition: partitionOf(path), attrs: {}, missing: false, system: false };
      }
      n.missing = false; n.placeholder = false;
      if (attrs) { for (var k in attrs) { if (attrs.hasOwnProperty(k) && attrs[k] !== undefined && attrs[k] !== '') { n.attrs[k] = attrs[k]; } } }
      if (extra) { for (var e in extra) { if (extra.hasOwnProperty(e)) { n[e] = extra[e]; } } }
      return n;
    }
    function ref(type, path) {
      var id = type + ':' + path;
      if (!nodes[id]) {
        nodes[id] = { id: id, type: type, fullPath: path, name: shortName(path), partition: partitionOf(path), attrs: {},
          placeholder: true, missing: !!inventoried[type], system: false };
      }
      return id;
    }
    function link(fromId, toId, rel, confidence, note) {
      var key = fromId + '>' + toId + '>' + rel;
      if (edgeKeys[key]) { return; }
      edgeKeys[key] = 1;
      edges.push({ from: fromId, to: toId, rel: rel, confidence: confidence || 'high', note: note || undefined });
    }

    // --- inventory first --------------------------------------------------
    (raw.monitors || []).forEach(function (m) {
      var df = trim(m.defaultsFrom);
      add('monitor', fp(m), { kind: kindType(m.kind), defaultsFrom: df, description: m.description },
        { system: isBuiltin(fp(m), df) });
    });
    (raw.profiles || []).forEach(function (p) {
      var df = trim(p.defaultsFrom);
      add('profile', fp(p), { kind: kindType(p.kind), defaultsFrom: df, description: p.description },
        { system: isBuiltin(fp(p), df) });
    });
    (raw.persistence || []).forEach(function (p) {
      var df = trim(p.defaultsFrom);
      add('persistence', fp(p), { kind: kindType(p.kind), defaultsFrom: df, description: p.description },
        { system: isBuiltin(fp(p), df) });
    });
    (raw.rules || []).forEach(function (r) {
      var path = fp(r);
      add('irule', path, { lines: (r.apiAnonymous || '').split('\n').length, description: r.description },
        { system: /^\/Common\/_sys_/.test(path), code: r.apiAnonymous || '' });
    });
    (raw.dgInternal || []).forEach(function (d) {
      var path = fp(d);
      add('datagroup', path, { dgType: d.type, storage: 'internal', description: d.description },
        { system: !!SYSTEM_DG[path] || /^\/Common\/sys_/.test(path) });
    });
    (raw.dgExternal || []).forEach(function (d) {
      add('datagroup', fp(d), { dgType: d.type, storage: 'external', file: d.externalFileName, description: d.description });
    });
    (raw.snatpools || []).forEach(function (s) {
      add('snatpool', fp(s), { members: (s.members || []).map(shortName).join(', ') });
    });
    (raw.nodes || []).forEach(function (n) {
      add('node', fp(n), {
        address: n.address === 'any6' && n.fqdn ? (n.fqdn.tmName || 'fqdn') : n.address,
        state: n.state, session: n.session, monitor: trim(n.monitor), description: n.description
      });
    });
    (raw.policies || []).forEach(function (p) {
      add('policy', fp(p), { status: p.status, strategy: shortName(p.strategy), rules: (p.rules || []).length, description: p.description },
        { draft: /\/Drafts\//.test(fp(p)) });
    });
    (raw.pools || []).forEach(function (p) {
      var mem = (p.membersReference && p.membersReference.items) || [];
      add('pool', fp(p), { lbMode: p.loadBalancingMode, monitor: trim(p.monitor), members: mem.length,
        minActiveMembers: p.minActiveMembers, description: p.description });
    });
    (raw.virtuals || []).forEach(function (v) {
      add('virtual', fp(v), { destination: stripPartition(v.destination), ipProtocol: v.ipProtocol,
        enabled: v.disabled ? 'disabled' : 'enabled', source: v.source, description: v.description });
    });

    // --- relations --------------------------------------------------------
    (raw.monitors || []).concat(raw.profiles || [], raw.persistence || []).forEach(function (o) {
      var df = trim(o.defaultsFrom);
      if (!df || df === 'none') { return; }
      var type = /:monitor:/.test(o.kind) ? 'monitor' : (/:persistence:/.test(o.kind) ? 'persistence' : 'profile');
      link(type + ':' + fp(o), ref(type, df), 'inherits');
    });

    (raw.nodes || []).forEach(function (n) {
      parseMonitorRule(n.monitor).forEach(function (m) { link('node:' + fp(n), ref('monitor', m), 'monitor'); });
    });

    (raw.pools || []).forEach(function (p) {
      var pid = 'pool:' + fp(p);
      parseMonitorRule(p.monitor).forEach(function (m) { link(pid, ref('monitor', m), 'monitor'); });
      var mem = (p.membersReference && p.membersReference.items) || [];
      mem.forEach(function (m) {
        var mpath = fp(m);
        var mid = 'member:' + fp(p) + '|' + mpath;
        nodes[mid] = { id: mid, type: 'member', fullPath: mpath, name: shortName(mpath), partition: partitionOf(mpath),
          pool: fp(p), attrs: { address: m.address, state: m.state, session: m.session, ratio: m.ratio,
            priorityGroup: m.priorityGroup, monitor: trim(m.monitor) }, missing: false, system: false };
        link(pid, mid, 'member');
        link(mid, ref('node', memberToNode(mpath, p.partition)), 'node');
        parseMonitorRule(m.monitor).forEach(function (mon) { link(mid, ref('monitor', mon), 'monitor'); });
      });
    });

    (raw.policies || []).forEach(function (p) {
      var pid = 'policy:' + fp(p);
      (p.rules || []).forEach(function (r) {
        var acts = (r.actionsReference && r.actionsReference.items) || [];
        acts.forEach(function (a) {
          if (a.pool) { link(pid, ref('pool', a.pool), 'policy:pool', 'high', r.name); }
          if (a.virtual) { link(pid, ref('virtual', a.virtual), 'policy:virtual', 'high', r.name); }
          if (a.snatpool) { link(pid, ref('snatpool', a.snatpool), 'policy:snatpool', 'high', r.name); }
        });
      });
    });

    (raw.virtuals || []).forEach(function (v) {
      var vid = 'virtual:' + fp(v);
      if (v.pool) { link(vid, ref('pool', v.pool), 'default-pool'); }
      if (v.lastHopPool) { link(vid, ref('pool', v.lastHopPool), 'last-hop-pool'); }
      (v.rules || []).forEach(function (r) { link(vid, ref('irule', r), 'irule'); });
      var pr = (v.profilesReference && v.profilesReference.items) || [];
      pr.forEach(function (p) {
        var id = ref('profile', fp(p));
        var n = nodes[id];
        if (n && !n.attrs.kind && p.nameReference) {
          var m = /\/profile\/([^\/]+)\//.exec(p.nameReference.link || '');
          if (m) { n.attrs.kind = m[1]; }
        }
        link(vid, id, 'profile', 'high', p.context);
      });
      var pol = (v.policiesReference && v.policiesReference.items) || [];
      pol.forEach(function (p) { link(vid, ref('policy', fp(p)), 'policy'); });
      (v.persist || []).forEach(function (p) { link(vid, ref('persistence', fp(p)), 'persistence'); });
      if (v.fallbackPersistence) { link(vid, ref('persistence', v.fallbackPersistence), 'fallback-persistence'); }
      var sat = v.sourceAddressTranslation;
      if (sat && sat.pool) { link(vid, ref('snatpool', sat.pool), 'snatpool'); }
    });

    // iRule code scan
    var lookup = { pool: {}, datagroup: {}, irule: {}, snatpool: {}, virtual: {} };
    Object.keys(nodes).forEach(function (id) {
      var n = nodes[id];
      if (lookup[n.type] && !n.placeholder) { lookup[n.type][n.fullPath] = 1; }
    });
    (raw.rules || []).forEach(function (r) {
      var rid = 'irule:' + fp(r);
      scanIRule(r.apiAnonymous, fp(r), lookup).forEach(function (f) {
        link(rid, ref(f.type, f.path), f.rel, f.confidence);
      });
    });

    var list = Object.keys(nodes).map(function (k) { return nodes[k]; });
    return {
      version: VERSION,
      meta: { collectedAt: raw.collectedAt, bigipVersion: raw.version, fullInventory: !!raw.fullInventory,
        warnings: raw.warnings || [], inventoried: inventoried, source: raw.source || 'direct' },
      nodes: list,
      edges: edges
    };
  }

  /* ------------------------------------------------------------------ */
  /* Analysis                                                             */
  /* ------------------------------------------------------------------ */
  function index(graph) {
    var byId = {}, out = {}, inc = {};
    graph.nodes.forEach(function (n) { byId[n.id] = n; out[n.id] = []; inc[n.id] = []; });
    graph.edges.forEach(function (e) {
      if (out[e.from]) { out[e.from].push(e); }
      if (inc[e.to]) { inc[e.to].push(e); }
    });
    return { byId: byId, out: out, inc: inc };
  }

  // direction: 'down' (uses), 'up' (used by / where-used), 'both'
  function subgraph(graph, idx, rootId, direction, depth, opts) {
    opts = opts || {};
    var keep = {}, dist = {}, kept = [];
    keep[rootId] = 1; dist[rootId] = 0;
    function walk(dir) {
      var frontier = [rootId], d = 0, seen = {}; seen[rootId] = 1;
      while (frontier.length && d < depth) {
        var nextF = [];
        frontier.forEach(function (id) {
          var list = dir === 'down' ? idx.out[id] : idx.inc[id];
          (list || []).forEach(function (e) {
            if (opts.hideLow && e.confidence === 'low') { return; }
            var other = dir === 'down' ? e.to : e.from;
            var on = idx.byId[other];
            if (!on || (opts.hideSystem && on.system)) { return; }
            if (opts.types && !opts.types[on.type]) { return; }
            if (!seen[other]) { seen[other] = 1; nextF.push(other); keep[other] = 1; if (dist[other] === undefined) { dist[other] = dir === 'down' ? d + 1 : -(d + 1); } }
          });
        });
        frontier = nextF; d++;
      }
    }
    if (direction === 'down' || direction === 'both') { walk('down'); }
    if (direction === 'up' || direction === 'both') { walk('up'); }
    Object.keys(keep).forEach(function (id) { kept.push(idx.byId[id]); });
    var es = graph.edges.filter(function (e) {
      return keep[e.from] && keep[e.to] && !(opts.hideLow && e.confidence === 'low');
    });
    return { nodes: kept, edges: es, dist: dist };
  }

  // all virtual servers that (transitively) depend on id  -> impact analysis
  function impactedVirtuals(idx, id) {
    var seen = {}, stack = [id], out = [];
    seen[id] = 1;
    while (stack.length) {
      var cur = stack.pop();
      var n = idx.byId[cur];
      if (n && n.type === 'virtual' && cur !== id) { out.push(n); }
      (idx.inc[cur] || []).forEach(function (e) {
        if (!seen[e.from]) { seen[e.from] = 1; stack.push(e.from); }
      });
    }
    return out.sort(function (a, b) { return a.fullPath < b.fullPath ? -1 : 1; });
  }

  function report(graph, idx) {
    var unused = [], missing = [], down = [];
    var check = { pool: 1, irule: 1, datagroup: 1, monitor: 1, profile: 1, persistence: 1, policy: 1, snatpool: 1, node: 1 };
    graph.nodes.forEach(function (n) {
      if (n.placeholder && n.missing && (idx.inc[n.id] || []).length) { missing.push(n); return; }
      if (n.placeholder || n.system || n.draft) { return; }
      if (check[n.type] && !(idx.inc[n.id] || []).length) { unused.push(n); }
      if (n.type === 'pool' && n.attrs.members) {
        var mem = (idx.out[n.id] || []).filter(function (e) { return e.rel === 'member'; });
        var up = mem.filter(function (e) { var m = idx.byId[e.to]; return m && m.attrs.state === 'up'; });
        if (mem.length && !up.length) { down.push(n); }
      }
    });
    return { unused: unused, missing: missing, poolsWithoutUpMembers: down };
  }

  return {
    VERSION: VERSION, TYPES: TYPES, REL_LABEL: REL_LABEL,
    collect: collect, build: build, index: index, subgraph: subgraph,
    impactedVirtuals: impactedVirtuals, report: report, scanIRule: scanIRule,
    _util: { memberToNode: memberToNode, parseMonitorRule: parseMonitorRule, linkToPath: linkToPath }
  };
}));

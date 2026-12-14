/* Fictional demo configuration (no customer data) in iControl REST shape. */
'use strict';
function mon(name, type, df) { return { kind: 'tm:ltm:monitor:' + type + ':' + type + 'state', name: name, partition: 'Common', fullPath: '/Common/' + name, defaultsFrom: df }; }
function mon2(p, name, type, df) { return { kind: 'tm:ltm:monitor:' + type + ':' + type + 'state', name: name, partition: p, fullPath: '/' + p + '/' + name, defaultsFrom: df }; }
function prof(p, name, type, df) { return { kind: 'tm:ltm:profile:' + type + ':' + type + 'state', name: name, partition: p, fullPath: '/' + p + '/' + name, defaultsFrom: df }; }
function pers(p, name, type, df) { return { kind: 'tm:ltm:persistence:' + type + ':' + type + 'state', name: name, partition: p, fullPath: '/' + p + '/' + name, defaultsFrom: df }; }
function pref(fullPath, type, context) {
  var p = fullPath.split('/');
  return { name: p[2], partition: p[1], fullPath: fullPath, context: context || 'all',
    nameReference: { link: 'https://localhost/mgmt/tm/ltm/profile/' + type + '/' + fullPath.replace(/\//g, '~') + '?ver=17.1.2' } };
}
function member(p, addr, port, state, session, monitor) {
  return { name: addr + ':' + port, partition: p, fullPath: '/' + p + '/' + addr + ':' + port, address: addr,
    state: state || 'up', session: session || 'monitor-enabled', ratio: 1, priorityGroup: 0, monitor: monitor || 'default' };
}
function pool(p, name, monitor, members, lb) {
  return { name: name, partition: p, fullPath: '/' + p + '/' + name, monitor: monitor, loadBalancingMode: lb || 'round-robin',
    minActiveMembers: 0, membersReference: { items: members } };
}
function node(p, addr, monitor, state) { return { name: addr, partition: p, fullPath: '/' + p + '/' + addr, address: addr, monitor: monitor || 'default', state: state || 'up', session: 'monitor-enabled' }; }
function vs(p, name, dest, o) {
  o = o || {};
  return { name: name, partition: p, fullPath: '/' + p + '/' + name, destination: '/' + p + '/' + dest, ipProtocol: 'tcp',
    pool: o.pool, rules: o.rules, persist: o.persist, fallbackPersistence: o.fallback, disabled: o.disabled,
    sourceAddressTranslation: o.snat ? { type: 'snat', pool: o.snat } : { type: 'automap' },
    profilesReference: { items: o.profiles || [] }, policiesReference: { items: o.policies || [] }, description: o.description };
}

module.exports = function demoRaw() {
  var T = 'Tenant_A';
  return {
    collectedAt: new Date().toISOString(), fullInventory: true, version: '17.1.2 0.0.8 (DEMO)', warnings: [], source: 'demo',
    monitors: [
      mon('http', 'http'), mon('https', 'https'), mon('tcp', 'tcp'), mon('icmp', 'icmp'), mon('gateway_icmp', 'gateway-icmp'),
      mon('http_head_f5', 'http', '/Common/http'),
      mon('mon_http_health', 'http', '/Common/http'),
      mon('mon_https_api', 'https', '/Common/https'),
      mon('mon_tcp_8443', 'tcp', '/Common/tcp'),
      mon('mon_legacy_unused', 'http', '/Common/http'),
      mon2(T, 'mon_shop_health', 'https', '/Common/mon_https_api')
    ],
    profiles: [
      prof('Common', 'http', 'http'), prof('Common', 'tcp', 'tcp'), prof('Common', 'clientssl', 'client-ssl'),
      prof('Common', 'serverssl', 'server-ssl'), prof('Common', 'oneconnect', 'one-connect'),
      prof('Common', 'f5-tcp-progressive', 'tcp', '/Common/tcp'),
      prof('Common', 'http_xff', 'http', '/Common/http'),
      prof('Common', 'http_xff_hsts', 'http', '/Common/http_xff'),
      prof('Common', 'cssl_wildcard_example', 'client-ssl', '/Common/clientssl'),
      prof('Common', 'cssl_portal_example', 'client-ssl', '/Common/clientssl'),
      prof('Common', 'sssl_backend', 'server-ssl', '/Common/serverssl'),
      prof('Common', 'tcp_wan_custom', 'tcp', '/Common/f5-tcp-progressive'),
      prof('Common', 'oc_32', 'one-connect', '/Common/oneconnect'),
      prof('Common', 'http_old_unused', 'http', '/Common/http'),
      prof(T, 'cssl_shop', 'client-ssl', '/Common/cssl_wildcard_example')
    ],
    persistence: [
      pers('Common', 'cookie', 'cookie'), pers('Common', 'source_addr', 'source-addr'),
      pers('Common', 'cookie_insert_app', 'cookie', '/Common/cookie'),
      pers('Common', 'src_addr_30m', 'source-addr', '/Common/source_addr')
    ],
    rules: [
      { name: 'irule_redirect_https', partition: 'Common', fullPath: '/Common/irule_redirect_https',
        apiAnonymous: 'when HTTP_REQUEST {\n  HTTP::redirect "https://[HTTP::host][HTTP::uri]"\n}' },
      { name: 'irule_api_routing', partition: 'Common', fullPath: '/Common/irule_api_routing',
        apiAnonymous: 'when HTTP_REQUEST {\n  # route API versions\n  if { [class match [HTTP::path] starts_with dg_api_paths] } {\n    pool pool_api_v2\n  } elseif { [active_members pool_api_v1] > 0 } {\n    pool pool_api_v1\n  }\n  call lib_common::log_request\n}' },
      { name: 'irule_block_ips', partition: 'Common', fullPath: '/Common/irule_block_ips',
        apiAnonymous: 'when CLIENT_ACCEPTED {\n  if { [class match [IP::client_addr] equals dg_blocklist] } {\n    reject\n  }\n}' },
      { name: 'lib_common', partition: 'Common', fullPath: '/Common/lib_common',
        apiAnonymous: 'proc log_request {} {\n  log local0. "[IP::client_addr] [HTTP::host]"\n}' },
      { name: 'irule_maintenance', partition: 'Common', fullPath: '/Common/irule_maintenance',
        apiAnonymous: 'when HTTP_REQUEST {\n  if { [active_members pool_web_prod] < 1 } {\n    pool pool_sorry\n  }\n}' },
      { name: 'irule_orphan_test', partition: 'Common', fullPath: '/Common/irule_orphan_test',
        apiAnonymous: 'when HTTP_REQUEST {\n  set lookup [class lookup [HTTP::host] dg_host_map]\n  pool pool_does_not_exist\n}' },
      { name: '_sys_https_redirect', partition: 'Common', fullPath: '/Common/_sys_https_redirect',
        apiAnonymous: 'when HTTP_REQUEST { HTTP::redirect https://[getfield [HTTP::host] ":" 1][HTTP::uri] }' },
      { name: 'irule_shop_canary', partition: T, fullPath: '/' + T + '/irule_shop_canary',
        apiAnonymous: 'when HTTP_REQUEST {\n  if { [HTTP::cookie exists canary] } { pool pool_shop_canary }\n  if { [class match [IP::client_addr] equals dg_blocklist] } { drop }\n}' }
    ],
    dgInternal: [
      { name: 'dg_api_paths', partition: 'Common', fullPath: '/Common/dg_api_paths', type: 'string' },
      { name: 'dg_blocklist', partition: 'Common', fullPath: '/Common/dg_blocklist', type: 'ip' },
      { name: 'dg_host_map', partition: 'Common', fullPath: '/Common/dg_host_map', type: 'string' },
      { name: 'dg_unused_old', partition: 'Common', fullPath: '/Common/dg_unused_old', type: 'string' },
      { name: 'private_net', partition: 'Common', fullPath: '/Common/private_net', type: 'ip' }
    ],
    dgExternal: [
      { name: 'dg_geo_ext', partition: 'Common', fullPath: '/Common/dg_geo_ext', type: 'ip', externalFileName: '/Common/geo_list' }
    ],
    snatpools: [
      { name: 'snat_dmz', partition: 'Common', fullPath: '/Common/snat_dmz', members: ['/Common/192.0.2.250', '/Common/192.0.2.251'] }
    ],
    policies: [
      { name: 'pol_host_routing', partition: 'Common', fullPath: '/Common/pol_host_routing', status: 'published', strategy: '/Common/first-match',
        rules: [
          { name: 'portal_host', actionsReference: { items: [{ name: '0', forward: true, pool: '/Common/pool_portal' }] } },
          { name: 'static_host', actionsReference: { items: [{ name: '0', forward: true, pool: '/Common/pool_static' }] } }
        ] },
      { name: 'pol_unused', partition: 'Common', fullPath: '/Common/pol_unused', status: 'published', strategy: '/Common/first-match', rules: [] }
    ],
    nodes: [
      node('Common', '10.10.1.11', '/Common/icmp '), node('Common', '10.10.1.12', '/Common/icmp '),
      node('Common', '10.10.1.13'), node('Common', '10.10.2.21'), node('Common', '10.10.2.22', 'default', 'down'),
      node('Common', '10.10.3.31'), node('Common', '10.10.3.32'), node('Common', '10.10.4.41'),
      node('Common', '10.10.5.51'), node('Common', '10.10.9.99'), node('Common', '10.10.6.61'),
      node(T, '172.16.10.5'), node(T, '172.16.10.6'), node(T, '172.16.10.9')
    ],
    pools: [
      pool('Common', 'pool_web_prod', '/Common/mon_http_health ', [
        member('Common', '10.10.1.11', 80), member('Common', '10.10.1.12', 80), member('Common', '10.10.1.13', 80, 'user-down', 'user-disabled')]),
      pool('Common', 'pool_sorry', '/Common/http ', [member('Common', '10.10.6.61', 80)]),
      pool('Common', 'pool_api_v1', '/Common/mon_https_api ', [member('Common', '10.10.2.21', 8443), member('Common', '10.10.2.22', 8443, 'down')]),
      pool('Common', 'pool_api_v2', 'min 1 of { /Common/mon_https_api /Common/mon_tcp_8443 }', [
        member('Common', '10.10.2.21', 9443), member('Common', '10.10.3.31', 9443, 'up', 'monitor-enabled', '/Common/tcp ')], 'least-connections-member'),
      pool('Common', 'pool_portal', '/Common/https ', [member('Common', '10.10.3.31', 443), member('Common', '10.10.3.32', 443)]),
      pool('Common', 'pool_static', '/Common/http ', [member('Common', '10.10.4.41', 80)]),
      pool('Common', 'pool_legacy', '/Common/http_head_f5 ', [member('Common', '10.10.5.51', 80, 'down'), member('Common', '10.10.9.99', 80, 'down')]),
      pool(T, 'pool_shop', '/' + T + '/mon_shop_health ', [member(T, '172.16.10.5', 443), member(T, '172.16.10.6', 443)]),
      pool(T, 'pool_shop_canary', '/' + T + '/mon_shop_health ', [member(T, '172.16.10.9', 443)])
    ],
    virtuals: [
      vs('Common', 'vs_web_http', '203.0.113.10:80', { rules: ['/Common/irule_redirect_https'], profiles: [pref('/Common/http', 'http'), pref('/Common/tcp', 'tcp')] }),
      vs('Common', 'vs_web_https', '203.0.113.10:443', { pool: '/Common/pool_web_prod', rules: ['/Common/irule_maintenance', '/Common/irule_block_ips'],
        persist: [{ name: 'cookie_insert_app', partition: 'Common', tmDefault: 'yes' }], fallback: '/Common/src_addr_30m', snat: '/Common/snat_dmz',
        profiles: [pref('/Common/http_xff_hsts', 'http'), pref('/Common/cssl_wildcard_example', 'client-ssl', 'clientside'), pref('/Common/tcp_wan_custom', 'tcp', 'clientside'), pref('/Common/tcp', 'tcp', 'serverside'), pref('/Common/oc_32', 'one-connect')] }),
      vs('Common', 'vs_api_https', '203.0.113.20:443', { pool: '/Common/pool_api_v1', rules: ['/Common/irule_api_routing', '/Common/irule_block_ips'],
        profiles: [pref('/Common/http_xff', 'http'), pref('/Common/cssl_wildcard_example', 'client-ssl', 'clientside'), pref('/Common/sssl_backend', 'server-ssl', 'serverside'), pref('/Common/f5-tcp-progressive', 'tcp')] }),
      vs('Common', 'vs_portal_https', '203.0.113.30:443', { policies: [{ name: 'pol_host_routing', partition: 'Common', fullPath: '/Common/pol_host_routing' }],
        persist: [{ name: 'cookie', partition: 'Common', tmDefault: 'yes' }],
        profiles: [pref('/Common/http_xff', 'http'), pref('/Common/cssl_portal_example', 'client-ssl', 'clientside'), pref('/Common/serverssl', 'server-ssl', 'serverside'), pref('/Common/tcp', 'tcp')] }),
      vs('Common', 'vs_legacy_app', '203.0.113.40:80', { pool: '/Common/pool_legacy', disabled: true, description: 'decommission planned',
        profiles: [pref('/Common/http', 'http'), pref('/Common/tcp', 'tcp')] }),
      vs(T, 'vs_shop_https', '198.51.100.50:443', { pool: '/' + T + '/pool_shop', rules: ['/' + T + '/irule_shop_canary'],
        persist: [{ name: 'src_addr_30m', partition: 'Common', tmDefault: 'yes' }],
        profiles: [pref('/Common/http_xff', 'http'), pref('/' + T + '/cssl_shop', 'client-ssl', 'clientside'), pref('/Common/f5-tcp-progressive', 'tcp')] })
    ]
  };
};

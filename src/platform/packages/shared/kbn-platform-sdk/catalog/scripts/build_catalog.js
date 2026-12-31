/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/*
 * Joins the typed catalog (registry.ts) with the SDK surface audit and writes catalog.json.
 *
 * Usage: node build_catalog.js --audit <dir> [--check] [--report <file>]
 *   <dir> holds the audit outputs sdk_surface_usage.csv, sdk_surface_apis.csv and
 *   sdk_surface_plugins.csv.
 *   --check   exit 1 when a plugin count in the catalog or in a JSDoc disagrees with the audit.
 *   --report  also write the validation and coverage details as JSON.
 *
 * Method, kept identical to the audit so the numbers compare:
 * - A plugin side uses an API when the audit records a contract usage (usage class core, plugin or
 *   typed). Imports are not contract usages. Whole-service handles (`core.setup.http`,
 *   `core.requestContext.x`, `initContext.x`) are not counted.
 * - Every Elasticsearch endpoint collapses to 1 unit, `type.ElasticsearchClient.*`.
 * - An API of kind `local_utility` is always covered, because it ships as a linked library.
 * - A catalog entry covers an API when it names it exactly, or names a family ending in `*` that
 *   is a prefix of it.
 * - A plugin side is fully covered when every API it uses is covered. "Within N" counts plugin
 *   sides with at most N uncovered units.
 */

require('@kbn/setup-node-env');

const Fs = require('fs');
const Path = require('path');

const CATALOG_DIR = Path.resolve(__dirname, '..');
const { catalogStructure } = require('../registry');

const ES_FAMILY = 'type.ElasticsearchClient.*';
const STATUS_ORDER = ['implemented', 'being_implemented', 'specified', 'redesign'];

function parseArgs(argv) {
  const args = { check: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--audit') args.audit = argv[++i];
    else if (argv[i] === '--report') args.report = argv[++i];
    else if (argv[i] === '--check') args.check = true;
  }
  if (!args.audit) throw new Error('--audit <dir> is required');
  return args;
}

/** Minimal RFC 4180 reader: quoted fields may hold commas, quotes are doubled. */
function readCsv(file) {
  const text = Fs.readFileSync(file, 'utf8');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows;
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

function isHandle(api) {
  const parts = api.split('.');
  if (parts[0] === 'core' && (parts[1] === 'setup' || parts[1] === 'start') && parts.length === 3)
    return true;
  if (parts[0] === 'core' && parts[1] === 'requestContext' && parts.length === 3) return true;
  if (parts[0] === 'initContext' && parts.length === 2) return true;
  return false;
}

const auditSide = (side) => (side === 'browser' ? 'public' : side);
const unitOf = (api) => (api.startsWith('type.ElasticsearchClient.') ? ES_FAMILY : api);

function loadAudit(dir) {
  const usage = readCsv(Path.join(dir, 'sdk_surface_usage.csv'));
  const apis = readCsv(Path.join(dir, 'sdk_surface_apis.csv'));
  const plugins = readCsv(Path.join(dir, 'sdk_surface_plugins.csv'));

  const kind = new Map(apis.map((r) => [`${r.side}|${r.api_path}`, r.kind]));
  const apiPaths = { server: [], public: [] };
  for (const r of apis) apiPaths[r.side].push(r.api_path);
  const disposition = new Map(apis.map((r) => [`${r.side}|${r.api_path}`, r.sdk_disposition]));
  const sides = { server: [], public: [] };
  for (const p of plugins)
    sides[p.side].push({ id: p.plugin, loc: Number(p.loc), distinct: Number(p.distinct_apis) });

  // All contract usages (handles included) for plugin counts; non-handle sets for coverage.
  const usersByApi = { server: new Map(), public: new Map() };
  const pluginApis = { server: new Map(), public: new Map() };
  for (const r of usage) {
    if (r.usage_class.startsWith('import')) continue;
    const users = usersByApi[r.side];
    if (!users.has(r.api_path)) users.set(r.api_path, new Set());
    users.get(r.api_path).add(r.plugin);
    if (isHandle(r.api_path)) continue;
    const set = pluginApis[r.side];
    if (!set.has(r.plugin)) set.set(r.plugin, new Set());
    set.get(r.plugin).add(r.api_path);
  }
  return { kind, disposition, sides, usersByApi, pluginApis, apiPaths };
}

/** Distinct plugins using an API, or any API of a family that ends in `*`. */
function pluginsUsing(audit, side, api) {
  const users = audit.usersByApi[auditSide(side)];
  if (!api.endsWith('*')) return users.get(api) ?? new Set();
  const prefix = api.slice(0, -1);
  const out = new Set();
  for (const [a, ps] of users) if (a.startsWith(prefix)) for (const p of ps) out.add(p);
  return out;
}

/** Every (entry, replaced API) pair of a module, tagged with what kind of entry it is. */
function entriesOf(module) {
  const out = [];
  const add = (role, e) => out.push({ role, ...e });
  for (const e of module.contributions) add('contribution', e);
  for (const e of module.hostCalls) add('hostCall', e);
  for (const e of module.callbacks) add('callback', e);
  for (const e of module.coveredWithoutOperation)
    add('coveredWithoutOperation', {
      name: e.api,
      summary: e.how,
      replaces: [e],
      redesign: e.redesign,
      status: e.status,
    });
  // An entry inherits the module status unless it says otherwise (e.g. a 1.1 op proposed on top
  // of an implemented module is `specified`).
  return out.map((e) => ({ ...e, status: e.status ?? module.status }));
}

function validateCounts(modules, audit) {
  const mismatches = [];
  const check = (module, where, r) => {
    const actual = pluginsUsing(audit, module.side, r.api).size;
    if (actual !== r.plugins)
      mismatches.push({
        module: module.name,
        where,
        api: r.api,
        declared: r.plugins,
        audit: actual,
      });
  };
  for (const m of modules) {
    for (const e of entriesOf(m)) for (const r of e.replaces) check(m, `${e.role}:${e.name}`, r);
    for (const r of m.omitted) check(m, 'omitted', r);
  }
  return mismatches;
}

/** Every "`api` ... (N plugins)" in the catalog sources, checked against the audit. */
function validateJsDoc(audit) {
  const files = [];
  for (const sub of ['server', 'browser']) {
    for (const f of Fs.readdirSync(Path.join(CATALOG_DIR, sub))) {
      if (f.endsWith('.ts')) files.push({ side: sub, file: Path.join(sub, f) });
    }
  }
  const pattern = /`([A-Za-z][\w.$*-]*)`[^`()]{0,80}?\((\d+) plugins?\)/g;
  const out = [];
  let checked = 0;
  for (const { side, file } of files) {
    const text = Fs.readFileSync(Path.join(CATALOG_DIR, file), 'utf8');
    for (const match of text.matchAll(pattern)) {
      const [, api, n] = match;
      if (!/^(core|plugin|initContext|type)\./.test(api)) continue;
      checked++;
      const actual = pluginsUsing(audit, side, api).size;
      if (actual !== Number(n)) out.push({ file, api, declared: Number(n), audit: actual });
    }
  }
  return { checked, mismatches: out };
}

/** A predicate that says whether a set of catalog entries covers an API. */
function coverer(apis) {
  const exact = new Set();
  const prefixes = [];
  for (const a of apis) {
    if (a.endsWith('*')) prefixes.push(a.slice(0, -1));
    else exact.add(a);
  }
  const hasEs = apis.has(ES_FAMILY) || prefixes.some((p) => ES_FAMILY.startsWith(p));
  return (api) => {
    if (exact.has(api)) return true;
    if (api === ES_FAMILY) return hasEs;
    return prefixes.some((p) => api.startsWith(p));
  };
}

/**
 * Every replaced API of the given modules, per audit side.
 * - `includeRedesign: false` drops redesign modules and redesign-tagged entries.
 * - `throughStatus` keeps only entries whose own status is at or before it in STATUS_ORDER.
 * - `exclude(module, entry, api)` drops entries, used for the never-fit rung of the ladder.
 */
function replacedApis(modules, { includeRedesign, throughStatus, exclude } = {}) {
  const out = { server: new Set(), public: new Set() };
  const limit = throughStatus ? STATUS_ORDER.indexOf(throughStatus) : STATUS_ORDER.length;
  for (const m of modules) {
    if (!includeRedesign && m.status === 'redesign') continue;
    for (const e of entriesOf(m)) {
      if (!includeRedesign && e.redesign) continue;
      if (STATUS_ORDER.indexOf(e.status) > limit) continue;
      for (const r of e.replaces) {
        if (exclude && exclude(m, e, r.api)) continue;
        out[auditSide(m.side)].add(r.api);
      }
    }
  }
  return out;
}

function uncoveredUnits(audit, side, plugin, covers) {
  const apis = audit.pluginApis[side].get(plugin) ?? new Set();
  const units = new Set();
  for (const a of apis) {
    if (audit.kind.get(`${side}|${a}`) === 'local_utility') continue;
    const u = unitOf(a);
    if (!covers(u)) units.add(u);
  }
  return units;
}

function coverage(audit, apiSets, { skip } = {}) {
  const result = {};
  for (const side of ['server', 'public']) {
    const covers = coverer(apiSets[side]);
    const plugins = audit.sides[side].filter((p) => !(skip && skip(side, p.id)));
    // LOC shares are always of the whole side, so rungs of the ladder compare.
    const totalLoc = audit.sides[side].reduce((s, p) => s + p.loc, 0) || 1;
    const buckets = { fully: [], within2: [], within5: [] };
    for (const p of plugins) {
      const n = uncoveredUnits(audit, side, p.id, covers).size;
      if (n === 0) buckets.fully.push(p);
      if (n <= 2) buckets.within2.push(p);
      if (n <= 5) buckets.within5.push(p);
    }
    const summarize = (ps) => ({
      plugins: ps.length,
      locSharePct: Math.round((1000 * ps.reduce((s, p) => s + p.loc, 0)) / totalLoc) / 10,
    });
    result[side] = {
      total: plugins.length,
      auditApisMatched: audit.apiPaths[side].filter((a) => covers(unitOf(a))).length,
      fully: summarize(buckets.fully),
      within2: summarize(buckets.within2),
      within5: summarize(buckets.within5),
      fullyPlugins: buckets.fully.map((p) => p.id).sort(),
    };
  }
  return result;
}

/**
 * Plugins whose setup, start or request context contract another plugin calls in process, from
 * the audit's `plugin.<id>.*` usages. Such a plugin is itself a platform service: extracting it
 * means its own contract must become an SDK module for its consumers.
 */
function contractProviders(audit) {
  const out = { server: new Map(), public: new Map() };
  for (const side of ['server', 'public']) {
    for (const [api, users] of audit.usersByApi[side]) {
      if (!api.startsWith('plugin.')) continue;
      const provider = api.split('.')[1];
      for (const u of users) {
        if (u === provider) continue;
        if (!out[side].has(provider)) out[side].set(provider, new Set());
        out[side].get(provider).add(u);
      }
    }
  }
  return out;
}

/** Entries the doc says can never fit: the expressions pipeline and read-only vis types. */
const NEVER_FIT = (module, entry, api) =>
  module.name === 'expressions.functions' || api.includes('registerReadOnlyVisType');

/**
 * The coverage ladder, most optimistic first:
 * 1. audit method;
 * 2. without the modules and entries the doc says can never fit;
 * 3. also without plugins that provide an in-process contract to other plugins;
 * 4. the source-verified census of rung 3 (verified_fit.json).
 */
function ladder(modules, audit, verified) {
  const providers = contractProviders(audit);
  const all = replacedApis(modules, { includeRedesign: true });
  const neverFit = replacedApis(modules, { includeRedesign: true, exclude: NEVER_FIT });
  const strip = (c) =>
    Object.fromEntries(
      Object.entries(c).map(([side, v]) => {
        const rest = { ...v };
        delete rest.fullyPlugins;
        return [side, rest];
      })
    );
  const rung1 = coverage(audit, all);
  const rung2 = coverage(audit, neverFit);
  const rung3 = coverage(audit, neverFit, { skip: (side, id) => providers[side].has(id) });
  const census = {};
  const problems = [];
  for (const side of ['server', 'public']) {
    const sideName = side === 'public' ? 'browser' : 'server';
    const bySide = new Map(verified.filter((v) => v.side === sideName).map((v) => [v.plugin, v]));
    const loc = new Map(audit.sides[side].map((p) => [p.id, p.loc]));
    const totalLoc = audit.sides[side].reduce((s, p) => s + p.loc, 0) || 1;
    const pct = (ids) =>
      Math.round((1000 * ids.reduce((s, id) => s + (loc.get(id) ?? 0), 0)) / totalLoc) / 10;
    const groups = { fits: [], fits_small_change: [], does_not_fit: [] };
    for (const id of rung3[side].fullyPlugins) {
      const v = bySide.get(id);
      if (!v) {
        problems.push(`${sideName} ${id} is in rung 3 but has no verdict in verified_fit.json`);
        continue;
      }
      groups[v.verdict].push(id);
    }
    const withCode = groups.fits.filter((id) => bySide.get(id).runtime === 'code');
    census[side] = {
      sideSize: audit.sides[side].length,
      read: rung3[side].fully.plugins,
      fits: { plugins: groups.fits.length, locSharePct: pct(groups.fits) },
      fitsWithCode: { plugins: withCode.length, locSharePct: pct(withCode) },
      fitsOrSmallChange: {
        plugins: groups.fits.length + groups.fits_small_change.length,
        locSharePct: pct([...groups.fits, ...groups.fits_small_change]),
      },
      doesNotFit: { plugins: groups.does_not_fit.length, locSharePct: pct(groups.does_not_fit) },
    };
  }
  const countProviders = (side) => providers[side].size;
  return {
    rungs: [
      { rung: 'audit method', ...strip(rung1) },
      { rung: 'without never-fit modules', ...strip(rung2) },
      { rung: 'without contract providers', ...strip(rung3) },
    ],
    census,
    contractProviders: { server: countProviders('server'), public: countProviders('public') },
    problems,
  };
}

function blockers(audit, apiSets, limit = 25) {
  const out = {};
  for (const side of ['server', 'public']) {
    const covers = coverer(apiSets[side]);
    const count = new Map();
    const only = new Map();
    for (const p of audit.sides[side]) {
      const units = [...uncoveredUnits(audit, side, p.id, covers)];
      for (const u of units) count.set(u, (count.get(u) ?? 0) + 1);
      if (units.length === 1) only.set(units[0], (only.get(units[0]) ?? 0) + 1);
    }
    out[side] = [...count.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([api, plugins]) => ({
        api,
        pluginsBlocked: plugins,
        onlyBlockerFor: only.get(api) ?? 0,
        disposition: audit.disposition.get(`${side}|${api}`) ?? '',
      }));
  }
  return out;
}

/** Coverage as modules are added in status order (implemented first, redesign last). */
function curve(modules, audit) {
  const points = [];
  for (let i = 0; i < STATUS_ORDER.length; i++) {
    const cov = coverage(
      audit,
      replacedApis(modules, { includeRedesign: true, throughStatus: STATUS_ORDER[i] })
    );
    for (const side of Object.keys(cov)) delete cov[side].fullyPlugins;
    points.push({
      through: STATUS_ORDER[i],
      modules: modules.filter((m) => STATUS_ORDER.indexOf(m.status) <= i).length,
      ...cov,
    });
  }
  return points;
}

/** Coverage with an empty catalog: plugins that use only linked libraries or no counted API. */
function baseline(audit) {
  const cov = coverage(audit, { server: new Set(), public: new Set() });
  for (const side of Object.keys(cov)) delete cov[side].fullyPlugins;
  return cov;
}

/** Greedy order per side: at each step add the module that fully covers the most new plugins. */
function greedyCurve(modules, audit) {
  const out = {};
  for (const side of ['server', 'public']) {
    const pool = modules.filter((m) => auditSide(m.side) === side);
    const chosen = [];
    const steps = [];
    while (pool.length) {
      let best = null;
      for (const m of pool) {
        const cov = coverage(audit, replacedApis([...chosen, m], { includeRedesign: true }))[side];
        const score = cov.fully.plugins * 1e6 + cov.within2.plugins;
        if (!best || score > best.score) best = { m, cov, score };
      }
      chosen.push(best.m);
      pool.splice(pool.indexOf(best.m), 1);
      steps.push({
        add: best.m.name,
        fully: best.cov.fully.plugins,
        within2: best.cov.within2.plugins,
        within5: best.cov.within5.plugins,
        fullyLocSharePct: best.cov.fully.locSharePct,
      });
    }
    out[side] = steps;
  }
  return out;
}

function sanity(audit) {
  // The coverage sets must reproduce the audit's per-plugin distinct API counts.
  const off = [];
  for (const side of ['server', 'public']) {
    for (const p of audit.sides[side]) {
      const n = (audit.pluginApis[side].get(p.id) ?? new Set()).size;
      if (n !== p.distinct) off.push({ side, plugin: p.id, audit: p.distinct, recomputed: n });
    }
  }
  return off;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const audit = loadAudit(Path.resolve(args.audit));
  const modules = catalogStructure();

  const countMismatches = validateCounts(modules, audit);
  const jsdoc = validateJsDoc(audit);
  const distinctOff = sanity(audit);

  const withRedesign = replacedApis(modules, { includeRedesign: true });
  const withoutRedesign = replacedApis(modules, { includeRedesign: false });
  const verified = JSON.parse(Fs.readFileSync(Path.join(CATALOG_DIR, 'verified_fit.json'), 'utf8'));
  const coverageLadder = ladder(modules, audit, verified);
  const plain = (c) => {
    for (const side of Object.keys(c)) delete c[side].fullyPlugins;
    return c;
  };

  const catalog = {
    catalogVersion: '1.0',
    description:
      'Platform SDK API surface catalog: module -> operations -> replaced Kibana APIs -> plugin counts. ' +
      'Generated by scripts/build_catalog.js from registry.ts and the SDK surface audit. Plugin counts ' +
      'are distinct plugins with a contract usage; a trailing * names an API family.',
    modules: modules.map((m) => {
      const users = new Set();
      for (const e of entriesOf(m))
        for (const r of e.replaces)
          for (const p of pluginsUsing(audit, m.side, r.api)) users.add(p);
      return {
        name: m.name,
        side: m.side,
        version: m.version,
        status: m.status,
        kinds: m.kinds,
        owner: m.owner,
        description: m.description,
        pluginsUsing: users.size,
        permissions: m.permissions,
        operations: entriesOf(m).map((e) => ({
          name: e.name,
          role: e.role,
          summary: e.summary,
          since: e.since ?? '1.0',
          ...(e.scope ? { scope: e.scope } : {}),
          ...(e.permission ? { permission: e.permission } : {}),
          ...(e.extensionPoint ? { extensionPoint: e.extensionPoint } : {}),
          ...(e.redesign ? { redesign: e.redesign } : {}),
          ...(e.status !== m.status ? { status: e.status } : {}),
          replaces: e.replaces.map((r) => ({ api: r.api, plugins: r.plugins })),
        })),
        omitted: m.omitted,
      };
    }),
    coverage: {
      method:
        'Audit method: contract usages, handles excluded, ES endpoints as 1 unit, local_utility always covered. ' +
        'An upper bound on "uses only catalog APIs". The ladder removes never-fit modules, then contract ' +
        'providers, and the census reports the source-verified verdicts (verified_fit.json) for what is left. ' +
        'See SURFACE.md.',
      ladder: {
        rungs: coverageLadder.rungs,
        census: coverageLadder.census,
        contractProviders: coverageLadder.contractProviders,
      },
      withRedesign: plain(coverage(audit, withRedesign)),
      withoutRedesign: plain(coverage(audit, withoutRedesign)),
      baseline: baseline(audit),
      byStatus: curve(modules, audit),
    },
  };

  Fs.writeFileSync(Path.join(CATALOG_DIR, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');

  const report = {
    countMismatches,
    jsdoc,
    ladderProblems: coverageLadder.problems,
    distinctOff: distinctOff.length,
    coverage: catalog.coverage,
    greedy: greedyCurve(modules, audit),
    blockersWithRedesign: blockers(audit, withRedesign),
    operations: modules.reduce(
      (s, m) => s + entriesOf(m).filter((e) => e.role !== 'coveredWithoutOperation').length,
      0
    ),
  };
  if (args.report) Fs.writeFileSync(args.report, JSON.stringify(report, null, 2) + '\n');

  process.stdout.write(
    JSON.stringify(
      {
        modules: modules.length,
        operations: report.operations,
        countMismatches: countMismatches.length,
        jsdocChecked: jsdoc.checked,
        jsdocMismatches: jsdoc.mismatches.length,
        distinctOff: distinctOff.length,
        ladderProblems: coverageLadder.problems,
        ladder: catalog.coverage.ladder,
        withoutRedesign: catalog.coverage.withoutRedesign,
        byStatus: catalog.coverage.byStatus.map((p) => ({
          through: p.through,
          server: p.server.fully.plugins,
          browser: p.public.fully.plugins,
        })),
      },
      null,
      2
    ) + '\n'
  );
  if (
    args.check &&
    (countMismatches.length || jsdoc.mismatches.length || coverageLadder.problems.length)
  )
    process.exitCode = 1;
}

main();

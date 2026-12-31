/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * The naming rule for names a plugin puts into Kibana-wide registries (saved object types, EBT
 * event types, feature flag keys, task ids). A name is in a plugin's namespace when it equals 1 of
 * the plugin's prefixes or starts with a prefix followed by `:`, `-`, `_` or `.`. The prefixes of
 * plugin id `nightshiftSources` are `nightshiftSources`, `nightshift-sources`,
 * `nightshift_sources` and `nightshiftsources`, so `nightshift-sources-daily-volume` and
 * `nightshiftSources:sourceVolumeTelemetry` are its names.
 *
 * Kibana refuses names outside the namespace for plugins without a Kibana plugin shell
 * (`platformSdkHost.remotes`). Plugins with a shell live in the Kibana repository and may keep
 * names that predate the SDK; the host logs them.
 */
export function namespacePrefixes(pluginId: string): string[] {
  const words = pluginId
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(' ');
  return [...new Set([pluginId, words.join('-'), words.join('_'), words.join('')])];
}

const SEPARATORS = [':', '-', '_', '.'];

/** The prefix of `pluginId` that `name` starts with, or undefined. */
export function namespacePrefixOf(pluginId: string, name: string): string | undefined {
  return namespacePrefixes(pluginId)
    .sort((a, b) => b.length - a.length)
    .find(
      (prefix) =>
        name === prefix ||
        (name.startsWith(prefix) && SEPARATORS.includes(name.charAt(prefix.length)))
    );
}

export function isInNamespace(pluginId: string, name: string): boolean {
  return namespacePrefixOf(pluginId, name) !== undefined;
}

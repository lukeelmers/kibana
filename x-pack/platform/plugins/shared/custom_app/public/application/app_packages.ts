/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { useCallback, useEffect, useState } from 'react';
import semverLt from 'semver/functions/lt';
import semverMajor from 'semver/functions/major';
import semverMinor from 'semver/functions/minor';
import type { HttpStart } from '@kbn/core/public';
import { CUSTOM_APP_SAVED_OBJECT_TYPE } from '../../common/constants';

/** The Fleet category of packages that add apps, which Integrations lists as "Kibana apps". */
export const APPS_CATEGORY = 'kibana_apps';

const FLEET_API_VERSION = '2023-10-31';
const PACKAGES_PATH = '/api/fleet/epm/packages';
const BULK_UPGRADE_POLL_MS = 2000;
const BULK_UPGRADE_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * The Kibana asset types that extend Kibana with content, as Fleet names them, both in a package's
 * `kibana/<type>/` folder and in the references of an installed package.
 */
const CONTENT_ASSET_TYPES = {
  apps: CUSTOM_APP_SAVED_OBJECT_TYPE,
  workflows: 'workflow',
  skills: 'skill',
  connectorTypes: 'connector',
} as const;

/** How many of each kind of content a package has. */
export type PackageContents = Record<keyof typeof CONTENT_ASSET_TYPES, number>;

const CONTENT_KINDS = Object.keys(CONTENT_ASSET_TYPES) as Array<keyof PackageContents>;

const countContents = (countOf: (type: string) => number): PackageContents =>
  Object.fromEntries(
    CONTENT_KINDS.map((kind) => [kind, countOf(CONTENT_ASSET_TYPES[kind])])
  ) as PackageContents;

/** What the page uses of an item of Fleet's package list. */
interface FleetPackage {
  name: string;
  title: string;
  version: string;
  latestVersion?: string;
  description?: string;
  icons?: Array<{ src: string; type?: string }>;
  owner?: { type?: 'elastic' | 'partner' | 'community' };
  categories?: string[];
  status?: string;
  installationInfo?: {
    version: string;
    installed_kibana?: Array<{ id: string; type: string }>;
    auto_update?: boolean;
  };
}

export interface AppPackage {
  name: string;
  title: string;
  description?: string;
  /** The path of the package's SVG icon, which Fleet serves. */
  iconPath?: string;
  owner: 'elastic' | 'partner' | 'community';
  /** The latest version Fleet can install, from the registry or bundled with Kibana. */
  latestVersion: string;
  /** Absent when the package is not installed. */
  installedVersion?: string;
  /** The ids of the apps the installed package added. */
  appIds: string[];
  /** What the installed package added. Absent when it is not installed: see `contents`. */
  contents?: PackageContents;
  hasUpdate: boolean;
  /** Whether Fleet installs the package's minor and patch updates by itself. */
  autoUpdate: boolean;
  /** Whether the update is a major one, which Fleet leaves for someone to review. */
  isMajorUpdate: boolean;
}

/** As Fleet tells them apart: before 1.0.0, a newer minor version is a major update. */
const isMajorBump = (installed: string, latest: string) =>
  semverMajor(latest) !== semverMajor(installed) ||
  (semverMajor(installed) === 0 && semverMinor(latest) !== semverMinor(installed));

const latestOf = (a: string, b?: string) => (b && semverLt(a, b) ? b : a);

/**
 * A package extends Kibana if it is in the apps category, or, once installed, if it added an app,
 * workflow, skill or connector type: a package uploaded or bundled with Kibana is not always
 * categorized. Fleet lists what a package has only once it is installed.
 */
const toAppPackage = (pkg: FleetPackage): AppPackage | undefined => {
  const refs = pkg.installationInfo?.installed_kibana ?? [];
  const appIds = refs
    .filter(({ type }) => type === CUSTOM_APP_SAVED_OBJECT_TYPE)
    .map(({ id }) => id);
  const installedContents = countContents(
    (assetType) => refs.filter(({ type }) => type === assetType).length
  );
  const hasContents = CONTENT_KINDS.some((kind) => installedContents[kind] > 0);
  if (!pkg.categories?.includes(APPS_CATEGORY) && !hasContents) return undefined;

  const installedVersion = pkg.status === 'installed' ? pkg.installationInfo?.version : undefined;
  const latestVersion = latestOf(pkg.version, pkg.latestVersion);
  const hasUpdate = installedVersion !== undefined && semverLt(installedVersion, latestVersion);
  const icon = pkg.icons?.find(({ type }) => type === 'image/svg+xml');
  return {
    name: pkg.name,
    title: pkg.title,
    description: pkg.description,
    iconPath: icon && `${PACKAGES_PATH}/${pkg.name}/${pkg.version}${icon.src}`,
    owner: pkg.owner?.type ?? 'community',
    latestVersion,
    installedVersion,
    appIds,
    contents: installedVersion !== undefined ? installedContents : undefined,
    hasUpdate,
    autoUpdate: pkg.installationInfo?.auto_update ?? false,
    isMajorUpdate:
      installedVersion !== undefined && hasUpdate && isMajorBump(installedVersion, latestVersion),
  };
};

/** Fleet's package API, as far as the Apps page needs it. */
export const createAppPackagesClient = (http: HttpStart) => {
  const options = { version: FLEET_API_VERSION } as const;
  const contentsCache = new Map<string, Promise<PackageContents>>();

  return {
    list: async (): Promise<AppPackage[]> => {
      const { items } = await http.get<{ items: FleetPackage[] }>(PACKAGES_PATH, {
        ...options,
        query: { prerelease: true },
      });
      return items
        .map(toAppPackage)
        .filter((pkg): pkg is AppPackage => pkg !== undefined)
        .sort((a, b) => a.title.localeCompare(b.title));
    },

    /**
     * What a package has, from the files in its `kibana/<type>/` folders, as Fleet's package info
     * groups them. Asked once per version; a skill is a folder, so files are counted by name. `full`
     * has Fleet read the package's archive: without it, a package bundled with Kibana and not
     * installed is described from its manifest only, which lists no files.
     */
    contents: ({
      name,
      latestVersion,
    }: Pick<AppPackage, 'name' | 'latestVersion'>): Promise<PackageContents> => {
      const key = `${name}@${latestVersion}`;
      let contents = contentsCache.get(key);
      if (!contents) {
        contents = http
          .get<{ item: { assets?: { kibana?: Record<string, Array<{ file: string }>> } } }>(
            `${PACKAGES_PATH}/${encodeURIComponent(name)}/${encodeURIComponent(latestVersion)}`,
            { ...options, query: { full: true } }
          )
          .then(({ item }) =>
            countContents(
              (assetType) =>
                new Set((item.assets?.kibana?.[assetType] ?? []).map(({ file }) => file)).size
            )
          );
        contents.catch(() => contentsCache.delete(key));
        contentsCache.set(key, contents);
      }
      return contents;
    },

    install: ({ name, latestVersion }: AppPackage) =>
      http.post(
        `${PACKAGES_PATH}/${encodeURIComponent(name)}/${encodeURIComponent(latestVersion)}`,
        {
          ...options,
          body: JSON.stringify({}),
        }
      ),

    /** Turns Fleet's automatic minor and patch updates of an installed package on or off. */
    setAutoUpdate: ({ name, installedVersion }: AppPackage, autoUpdate: boolean) =>
      http.put(
        `${PACKAGES_PATH}/${encodeURIComponent(name)}/${encodeURIComponent(
          installedVersion ?? ''
        )}`,
        { ...options, body: JSON.stringify({ autoUpdate }) }
      ),

    /**
     * Fleet upgrades in a background task, which is asked about until it is done. Resolves with the
     * names of the packages that could not be upgraded.
     */
    upgrade: async (packages: AppPackage[]): Promise<string[]> => {
      const { taskId } = await http.post<{ taskId: string }>(`${PACKAGES_PATH}/_bulk_upgrade`, {
        ...options,
        body: JSON.stringify({
          packages: packages.map(({ name, latestVersion }) => ({ name, version: latestVersion })),
        }),
      });

      const giveUpAt = Date.now() + BULK_UPGRADE_TIMEOUT_MS;
      while (Date.now() < giveUpAt) {
        await new Promise((resolve) => setTimeout(resolve, BULK_UPGRADE_POLL_MS));
        const { status, error, results } = await http.get<{
          status: string;
          error?: { message: string };
          results?: Array<{ name: string; success: boolean }>;
        }>(`${PACKAGES_PATH}/_bulk_upgrade/${encodeURIComponent(taskId)}`, options);
        if (status === 'pending') continue;
        if (error) throw new Error(error.message);
        return (results ?? []).filter(({ success }) => !success).map(({ name }) => name);
      }
      throw new Error('The update is taking longer than expected. Check Integrations later.');
    },
  };
};

export type AppPackagesClient = ReturnType<typeof createAppPackagesClient>;

export type AppPackagesState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'success'; packages: AppPackage[] };

/** The app packages, read again by `reload` after an install or an update. */
export const useAppPackages = (client: AppPackagesClient) => {
  const [state, setState] = useState<AppPackagesState>({ status: 'loading' });
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    client
      .list()
      .then((packages) => isCurrent && setState({ status: 'success', packages }))
      .catch(
        (error) =>
          isCurrent &&
          setState({
            status: 'error',
            message: error?.body?.message ?? (error instanceof Error ? error.message : `${error}`),
          })
      );
    return () => {
      isCurrent = false;
    };
  }, [client, reloads]);

  const reload = useCallback(() => setReloads((count) => count + 1), []);
  return { state, reload };
};

/** What a package has: from Fleet's list once it is installed, otherwise asked for. */
export const usePackageContents = (client: AppPackagesClient, pkg: AppPackage) => {
  const { name, latestVersion } = pkg;
  const key = `${name}@${latestVersion}`;
  const [fetched, setFetched] = useState<{ key: string; contents: PackageContents }>();
  const isInstalled = pkg.contents !== undefined;

  // Keyed by name and version: a reload of the list recreates the package objects.
  useEffect(() => {
    if (isInstalled) return;
    let isCurrent = true;
    client
      .contents({ name, latestVersion })
      .then((contents) => isCurrent && setFetched({ key, contents }))
      // Without them, the package is listed without its contents.
      .catch(() => {});
    return () => {
      isCurrent = false;
    };
  }, [client, name, latestVersion, key, isInstalled]);

  // A result for another version of the package is not shown.
  return pkg.contents ?? (fetched?.key === key ? fetched.contents : undefined);
};

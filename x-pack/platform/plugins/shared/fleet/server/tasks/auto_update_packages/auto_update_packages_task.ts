/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { DEFAULT_SPACE_ID } from '@kbn/core-spaces-common';
import type { CoreSetup, Logger, LoggerFactory, PubSubStart } from '@kbn/core/server';
import type {
  ConcreteTaskInstance,
  TaskManagerSetupContract,
  TaskManagerStartContract,
} from '@kbn/task-manager-plugin/server';
import { getDeleteTaskRunResult } from '@kbn/task-manager-plugin/server/task';

import { PACKAGES_SAVED_OBJECT_TYPE } from '../../constants';
import type { Installation } from '../../types';
import { appContextService } from '../../services';
import * as Registry from '../../services/epm/registry';
import { installPackage } from '../../services/epm/packages';
import { getPackageSavedObjects } from '../../services/epm/packages/get';
import { getPrereleaseFromSettings } from '../../services/epm/packages/get_prerelease_setting';

import { isAutoApplicableUpdate } from './is_auto_applicable_update';
import { packageUpgradedTopic, type PackageUpgradedData } from './package_upgraded_topic';

export const TYPE = 'fleet:auto-update-packages';
export const VERSION = '1.0.0';
const TITLE = 'Fleet Auto Update Packages Task';
const SCOPE = ['fleet'];
const DEFAULT_INTERVAL = '10m';
const TIMEOUT = '5m';
const LOG_PREFIX = '[AutoUpdatePackagesTask]';

export const AUTO_UPDATE_PACKAGES_TASK_ID = `${TYPE}:${VERSION}`;

interface AutoUpdatePackagesTaskSetupContract {
  core: CoreSetup;
  taskManager: TaskManagerSetupContract;
  logFactory: LoggerFactory;
  config: { interval?: string };
}

/**
 * Upgrades the installed packages that have `auto_update` on to their latest minor or patch
 * version, from the same sources as the package list (the registry and the bundled packages).
 * Major versions are left for someone to review. Each upgrade is published on the pubsub bus.
 */
export class AutoUpdatePackagesTask {
  private logger: Logger;
  private wasStarted = false;
  private interval: string;

  constructor({ core, taskManager, logFactory, config }: AutoUpdatePackagesTaskSetupContract) {
    this.logger = logFactory.get(AUTO_UPDATE_PACKAGES_TASK_ID);
    this.interval = config.interval ?? DEFAULT_INTERVAL;

    taskManager.registerTaskDefinitions({
      [TYPE]: {
        title: TITLE,
        timeout: TIMEOUT,
        createTaskRunner: ({ taskInstance }: { taskInstance: ConcreteTaskInstance }) => ({
          run: async () => this.runTask(taskInstance, core),
          cancel: async () => {},
        }),
      },
    });
  }

  public start = async ({ taskManager }: { taskManager: TaskManagerStartContract }) => {
    this.wasStarted = true;
    this.logger.info(`${LOG_PREFIX} Started with interval of [${this.interval}]`);

    try {
      await taskManager.ensureScheduled({
        id: AUTO_UPDATE_PACKAGES_TASK_ID,
        taskType: TYPE,
        scope: SCOPE,
        schedule: { interval: this.interval },
        state: {},
        params: { version: VERSION },
      });
    } catch (e) {
      this.logger.error(`${LOG_PREFIX} Error scheduling task: ${e.message}`, e);
    }
  };

  public runTask = async (taskInstance: ConcreteTaskInstance, core: CoreSetup) => {
    if (!this.wasStarted) {
      this.logger.debug(`${LOG_PREFIX} runTask aborted, task not started yet`);
      return;
    }
    if (taskInstance.id !== AUTO_UPDATE_PACKAGES_TASK_ID) {
      this.logger.debug(`${LOG_PREFIX} Outdated task version [${taskInstance.id}]`);
      return getDeleteTaskRunResult();
    }

    const [{ pubsub }] = await core.getStartServices();
    const soClient = appContextService.getInternalUserSOClientWithoutSpaceExtension();

    try {
      const prerelease = await getPrereleaseFromSettings(soClient);
      const { saved_objects: installations } = await getPackageSavedObjects(soClient, {
        filter: `${PACKAGES_SAVED_OBJECT_TYPE}.attributes.auto_update:true AND ${PACKAGES_SAVED_OBJECT_TYPE}.attributes.install_status:installed`,
      });

      for (const { attributes } of installations) {
        // One package that cannot be upgraded does not keep the others from it.
        try {
          await this.updatePackage(attributes, prerelease, pubsub);
        } catch (error) {
          this.logger.warn(`${LOG_PREFIX} Could not upgrade ${attributes.name}: ${error.message}`);
        }
      }
    } catch (error) {
      this.logger.error(`${LOG_PREFIX} error: ${error.message}`, { error });
    }
  };

  private async updatePackage(
    installation: Installation,
    prerelease: boolean,
    pubsub: PubSubStart
  ) {
    const { name, version: previousVersion } = installation;
    // A package someone rolled back stays where they put it.
    if (installation.rolled_back) return;

    const latest = await Registry.fetchFindLatestPackageOrUndefined(name, { prerelease });
    if (!latest || latest.version === previousVersion) return;
    if (!isAutoApplicableUpdate(previousVersion, latest.version)) {
      this.logger.debug(
        `${LOG_PREFIX} Leaving ${name} ${previousVersion} -> ${latest.version} for review: not a minor or patch update`
      );
      return;
    }

    const { version } = latest;
    const spaceId = installation.installed_kibana_space_id ?? DEFAULT_SPACE_ID;
    try {
      // With the options a bulk upgrade uses.
      const result = await installPackage({
        installSource: 'registry',
        pkgkey: `${name}-${version}`,
        spaceId,
        esClient: appContextService.getInternalUserESClient(),
        savedObjectsClient: appContextService.getInternalUserSOClientForSpaceId(spaceId),
        prerelease,
      });
      if (result.error) throw result.error;
    } catch (error) {
      this.logger.warn(`${LOG_PREFIX} Could not upgrade ${name} to ${version}: ${error.message}`);
      return;
    }

    this.logger.info(`${LOG_PREFIX} Upgraded ${name} from ${previousVersion} to ${version}`);
    const data: PackageUpgradedData = { name, version, previousVersion, spaceId };
    await pubsub
      .publish(packageUpgradedTopic, { id: `${name}:${version}`, data })
      .catch((error) => this.logger.warn(`${LOG_PREFIX} Could not publish ${name}: ${error}`));
  }
}

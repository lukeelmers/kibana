/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { PlatformSdkError } from '@kbn/platform-sdk';

export interface QuotaOptions {
  /** Host calls of 1 plugin running at once. */
  maxInFlight: number;
  /** Sustained host calls per second of 1 plugin (token bucket refill). */
  ratePerSecond: number;
  /** Bucket size: calls allowed in a burst above the rate. */
  burst: number;
}

interface Bucket {
  inFlight: number;
  tokens: number;
  refilledAt: number;
}

/**
 * Per-plugin host call quotas, so 1 plugin cannot take all of Kibana's capacity (event loop,
 * Elasticsearch connections) from the others. A call over a quota fails at once with
 * `429 rate_limited` and `details.retryAfterMs`; nothing queues.
 */
export class PluginQuotas {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly options: QuotaOptions,
    private readonly now: () => number = Date.now
  ) {}

  /** Takes 1 call from `pluginId`'s quotas. Call the returned function when the call ends. */
  acquire(pluginId: string): () => void {
    const bucket = this.bucket(pluginId);
    const now = this.now();
    bucket.tokens = Math.min(
      this.options.burst,
      bucket.tokens + ((now - bucket.refilledAt) / 1000) * this.options.ratePerSecond
    );
    bucket.refilledAt = now;
    if (bucket.inFlight >= this.options.maxInFlight) {
      throw rateLimited(
        `plugin "${pluginId}" has ${bucket.inFlight} host calls in flight (limit ${this.options.maxInFlight})`,
        // No way to know when 1 finishes; a short pause lets some complete.
        100
      );
    }
    if (bucket.tokens < 1) {
      const retryAfterMs = Math.ceil(((1 - bucket.tokens) / this.options.ratePerSecond) * 1000);
      throw rateLimited(
        `plugin "${pluginId}" is over its rate of ${this.options.ratePerSecond} host calls per second`,
        retryAfterMs
      );
    }
    bucket.tokens -= 1;
    bucket.inFlight++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      bucket.inFlight--;
    };
  }

  private bucket(pluginId: string) {
    let bucket = this.buckets.get(pluginId);
    if (!bucket) {
      bucket = { inFlight: 0, tokens: this.options.burst, refilledAt: this.now() };
      this.buckets.set(pluginId, bucket);
    }
    return bucket;
  }
}

function rateLimited(message: string, retryAfterMs: number) {
  return new PlatformSdkError('rate_limited', message, {
    details: { retryAfterMs: Math.max(1, retryAfterMs) },
  });
}

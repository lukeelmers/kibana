/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonValue } from '../types';
import type { None } from '../types';
import { defineModule } from '../types';

/**
 * http.outbound@1
 *
 * Outbound HTTP to third-party services, sent by Kibana on the plugin's behalf. Kibana keeps
 * enforcing what it enforces today for connectors: `xpack.actions.allowedHosts`, proxy settings,
 * per-host TLS settings (`xpack.actions.customHostSettings`), response size and timeout limits.
 * Inside a connector execution scope the host also records the request body bytes that
 * `ConnectorUsageCollector` records today, so usage telemetry needs no plugin code.
 *
 * Why proxy through Kibana rather than let the process call out itself: the allowlist and the
 * proxy credentials are operator policy. A plugin process that calls out directly would have to be
 * trusted to enforce them. Proxy mode keeps 1 enforcement point and keeps proxy credentials and
 * client certificates inside Kibana. A `direct` mode (the host hands out the policy and the plugin
 * enforces it) is deliberately deferred.
 *
 * Every HTTP response, including 4xx and 5xx, is data (`statusCode`, headers, body), the same rule
 * as `elasticsearch@1`. Transport failures are error envelopes: `forbidden` (host not allowed),
 * `timeout`, `upstream_error` (connection refused, TLS failure; `details.code` carries the system
 * error code), `bad_request` (invalid URL).
 *
 * Defaults, compared with today (`x-pack/platform/plugins/shared/actions/server/`):
 * - Allowlist. `xpack.actions.allowedHosts` defaults to `['*']` with no loopback denial
 *   (`config.ts:213-218`, `actions_config.ts:215-235`). A plugin process is less trusted than a
 *   connector in Kibana, so the host also denies loopback, link-local (including the cloud metadata
 *   address) and Kibana's own host and port unless the operator lists them explicitly. The manifest
 *   declares `outboundHosts` (proposed) so operators can review a plugin's targets. Teams today
 *   checks its webhook URL with `ensureUriAllowed` and nothing narrower.
 * - Timeout. Today the effective timeout is `Math.max(xpack.actions.responseTimeout, caller value)`
 *   (`lib/axios_utils.ts:110`), so `responseTimeout` (60s) is a floor. The host keeps that floor
 *   and caps only at the scope deadline.
 * - Redirects. Today axios follows up to 21 and strips secret headers on a cross-origin hop
 *   (`lib/before_redirect.ts:68-80`). The host follows at most 5, re-checks the allowlist on each
 *   hop and keeps the header rule.
 * - Response size. `xpack.actions.maxResponseContentLength` defaults to 1mb, as today.
 * - TLS and proxy. Per-call `sslOverrides` and `proxyOverrides` exist today. Here the plugin names
 *   a host and Kibana picks the settings. Streams and array buffers are not offered (see notes).
 *
 * Secrets trust model. A connector's decrypted secrets reach the plugin process in the execution
 * input, so the process sees them in memory. They can leak through plugin logs, error messages and
 * URLs that embed tokens (several connectors log the request URL). The host redacts
 * `secretHeaderNames` from its own logs. Proposed for 1.1: secret references (`{ secretRef:
 * "webhookUrl" }`) in URLs and headers, which the host substitutes, so the plugin never holds the
 * value.
 */

export type OutboundMethod = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head';

/**
 * - `json`: `body` is any JSON value, sent with `content-type: application/json`.
 * - `text`: `body` is a string sent as is (form bodies, XML).
 * - `base64`: `body` is base64; the host decodes and sends the bytes.
 */
export type OutboundBodyEncoding = 'json' | 'text' | 'base64';

export interface OutboundRequestParams {
  url: string;
  method: OutboundMethod;
  headers?: Record<string, string>;
  body?: JsonValue;
  bodyEncoding?: OutboundBodyEncoding;
  /** At least `xpack.actions.responseTimeout`, as today. Capped by the scope deadline. */
  timeoutMs?: number;
  /**
   * Header names that carry secrets. The host never forwards them on a redirect to another origin
   * and never logs them (same rule as `secretHeaderNames` in the actions axios helper).
   */
  secretHeaderNames?: string[];
  /** Follow redirects. Defaults to `true`, at most 5, re-checking the allowlist on each hop. */
  followRedirects?: boolean;
}

export interface OutboundResponse {
  statusCode: number;
  /** Lower-cased response headers. Multi-valued headers are joined with `, `. */
  headers: Record<string, string>;
  /** Parsed JSON when the response is JSON, a string for other text, base64 for binary. */
  body?: JsonValue;
  bodyEncoding: OutboundBodyEncoding;
  /** Bytes of the request body as sent, for usage accounting by the plugin if it wants it. */
  requestBodyBytes: number;
}

export interface CheckUrlParams {
  url: string;
}

export interface CheckUrlResult {
  allowed: boolean;
  /** Present when not allowed. Same text as `ensureUriAllowed` throws today. */
  reason?: string;
}

export interface HttpOutboundHostCalls {
  /**
   * Sends 1 HTTP request to a third-party service through Kibana.
   *
   * Replaces `plugin.actions.setup.getActionsConfigurationUtilities` (6 plugins), which plugins
   * use to read proxy, TLS and allowlist settings before calling out themselves, and the axios
   * `request` helper from `@kbn/actions-plugin/server/lib/axios_utils` (imported as a library, not
   * counted by the audit).
   */
  request(params: OutboundRequestParams): Promise<OutboundResponse>;
  /**
   * Checks a URL against the operator's allowlist without sending anything. Used by connector
   * config validation (e.g. Teams' `ensureUriAllowed(webhookUrl)`).
   *
   * Replaces `ensureUriAllowed` and `isUriAllowed` of the configuration utilities returned by
   * `plugin.actions.setup.getActionsConfigurationUtilities` (6 plugins).
   */
  checkUrl(params: CheckUrlParams): Promise<CheckUrlResult>;
}

export const HTTP_OUTBOUND_MODULE = defineModule<HttpOutboundHostCalls, None, None>({
  name: 'http.outbound',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['host_calls'],
  owner: '@elastic/response-ops',
  description:
    'Outbound HTTP to third parties through Kibana, enforcing the allowlist, proxy, TLS and response limits.',
  contributions: {},
  hostCalls: {
    request: {
      summary: 'Send 1 HTTP request through Kibana with operator policy applied.',
      replaces: [{ api: 'plugin.actions.setup.getActionsConfigurationUtilities', plugins: 6 }],
      since: '1.0',
      scope: 'any',
      permission: 'http.outbound',
    },
    checkUrl: {
      summary: 'Check a URL against the allowlist.',
      replaces: [{ api: 'plugin.actions.setup.getActionsConfigurationUtilities', plugins: 6 }],
      since: '1.0',
      scope: 'any',
    },
  },
  callbacks: {},
  permissions: [
    {
      name: 'http.outbound',
      summary:
        'Send requests to third-party hosts. The operator allowlist still applies; for plugins without a Kibana plugin shell the operator must also allow the permission.',
    },
  ],
  omitted: [],
  notes: [
    'Streaming responses (server-sent events from LLM providers) need streaming bodies, which protocol 1 does not carry. The gen AI connectors (openai, bedrock, gemini) wait for a streaming transport.',
    'Client certificates and proxy credentials stay in Kibana. The plugin names a host; Kibana picks the TLS and proxy settings for it.',
  ],
});

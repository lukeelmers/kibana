/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { errors } from '@elastic/elasticsearch';
import type { ResponseFactory, SdkResponse } from '@kbn/platform-sdk';

/**
 * Same behavior as `handleEsError` from `@kbn/es-ui-shared-plugin/server`, written against the
 * platform SDK response factory instead of Kibana's.
 */
export const handleEsError = ({
  error,
  response,
}: {
  error: errors.ElasticsearchClientError;
  response: ResponseFactory;
}): SdkResponse => {
  if (error.name === 'ResponseError') {
    const { statusCode, body } = error as errors.ResponseError;
    return response.customError({
      statusCode: statusCode!,
      body: {
        message:
          // We use || instead of ?? as the switch here because reason could be an empty string
          body?.error?.reason || body?.error?.caused_by?.reason || error.message || 'Unknown error',
        attributes: {
          // The full original ES error object
          error: body?.error,
          causes: body?.error?.caused_by ? getEsCause(body.error) : undefined,
        },
      },
    });
  }
  throw error;
};

const getEsCause = (obj: any = {}, causes: string[] = []): string[] => {
  const updated = [...causes];
  if (obj.caused_by) {
    updated.push(obj.caused_by.reason);
    return getEsCause(obj.caused_by, updated);
  }
  return updated.filter(Boolean);
};

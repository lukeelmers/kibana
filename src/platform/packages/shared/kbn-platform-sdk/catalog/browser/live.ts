/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Live objects in the browser catalog.
 *
 * A remote UI bundle runs in the same page as Kibana (see `@kbn/platform-sdk-browser` on the
 * remote UI branch). Host calls there are still plain data in and out, and the serializability
 * check applies to them. A short, explicit list of members must pass live objects, because they
 * are the DOM, the router and React. They live in `*Live` interfaces, which the check skips. Every
 * one of them would need a redesign if remotes moved into an iframe or a worker.
 *
 * This package imports nothing from React or the DOM library, so the live types are opaque
 * brands. The browser SDK package binds them to `HTMLElement`, `ScopedHistory` and `ReactNode`.
 */

declare const liveBrand: unique symbol;

/** A live object passed by reference within the page. Never serialized. */
export interface Live<Name extends string> {
  readonly [liveBrand]: Name;
}

/** The DOM element an app or a mount point renders into. */
export type LiveElement = Live<'HTMLElement'>;

/** history v4 scoped to the app, for react-router v5. */
export type LiveHistory = Live<'ScopedHistory'>;

/** A React node. Requires the remote and Kibana to share 1 React instance. */
export type LiveReactNode = Live<'ReactNode'>;

/** Unmounts what a mount call rendered. */
export type Unmount = () => void;

/** Stops a subscription. */
export type Unsubscribe = () => void;

/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

package platformsdk

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

// Environment variables of the process contract (plugin.openapi.yaml).
const (
	EnvSecret       = "KBN_SDK_SECRET"
	EnvListenHost   = "KBN_SDK_LISTEN_HOST"
	EnvListenPort   = "KBN_SDK_LISTEN_PORT"
	EnvParentWatch  = "KBN_SDK_PARENT_WATCH"
	EnvLogTransport = "KBN_SDK_LOG_TRANSPORT"
)

// ReadyLine is the readiness line printed on stdout once the listener is up.
type ReadyLine struct {
	Type     string `json:"type"`
	PluginID string `json:"pluginId"`
	Protocol int    `json:"protocol"`
	Port     int    `json:"port"`
}

// Run serves the plugin until SIGTERM or SIGINT (or end of stdin with KBN_SDK_PARENT_WATCH=stdin),
// then closes the listener and returns nil. It is the whole process contract: environment,
// readiness line, logs, graceful shutdown. It works the same when Kibana spawns the binary
// (child_process with `command`) and when an operator runs it (url placement, remotes).
func Run(plugin *Plugin) error {
	secret := os.Getenv(EnvSecret)
	if len(secret) < 32 {
		return fmt.Errorf("%s must be set to at least 32 characters", EnvSecret)
	}
	host := os.Getenv(EnvListenHost)
	if host == "" {
		host = "127.0.0.1"
	}
	port := 0
	if p := os.Getenv(EnvListenPort); p != "" {
		var err error
		if port, err = strconv.Atoi(p); err != nil || port < 0 || port > 65535 {
			return fmt.Errorf("%s=%q is not a port", EnvListenPort, p)
		}
	}
	server, err := NewServer(plugin, secret, Options{
		Stdout:       os.Stdout,
		Stderr:       os.Stderr,
		LogTransport: os.Getenv(EnvLogTransport),
	})
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	if os.Getenv(EnvParentWatch) == "stdin" {
		ctx = watchReader(ctx, os.Stdin)
	}
	return Serve(ctx, server, net.JoinHostPort(host, strconv.Itoa(port)))
}

// idleTimeout of plugin server connections (the contract asks for at least 5 s).
const idleTimeout = 2 * time.Minute

// Serve listens on addr, prints the readiness line and serves until ctx ends, then drains
// in-flight callbacks for up to 5 s.
func Serve(ctx context.Context, server *Server, addr string) error {
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	httpServer := &http.Server{
		Handler:           server,
		ReadHeaderTimeout: 10 * time.Second,
		// No ReadTimeout: it would also cancel long callbacks. Bodies get a per-request read deadline
		// (Server.bodyTimeout) once the caller is authenticated.
		// Idle keep-alive connections must stay open at least 5 s: Kibana reuses a connection idle
		// for less than 4 s, and never re-sends a non-idempotent callback once bytes were written.
		IdleTimeout: idleTimeout,
	}
	m := server.plugin.Manifest
	server.logs.writeLine(ReadyLine{Type: "ready", PluginID: m.ID, Protocol: m.Protocol, Port: listener.Addr().(*net.TCPAddr).Port})
	server.log.Info(fmt.Sprintf("listening on %s", listener.Addr()))
	if hash, err := ManifestHash(m.Raw); err == nil {
		// The same hash Kibana shows for the manifest it loaded (introspection route).
		server.log.Info(fmt.Sprintf("serving manifest %s@%s %s", m.ID, m.Version, hash))
	}

	errCh := make(chan error, 1)
	go func() { errCh <- httpServer.Serve(listener) }()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
	}
	server.log.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		_ = httpServer.Close()
	}
	if err := <-errCh; err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// watchReader returns a context that ends when r reaches end of file.
func watchReader(parent context.Context, r io.Reader) context.Context {
	ctx, cancel := context.WithCancel(parent)
	go func() {
		_, _ = io.Copy(io.Discard, r)
		cancel()
	}()
	return ctx
}

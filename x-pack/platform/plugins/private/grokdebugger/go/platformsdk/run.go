/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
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
	EnvSecret      = "KBN_SDK_SECRET"
	EnvListenHost  = "KBN_SDK_LISTEN_HOST"
	EnvListenPort  = "KBN_SDK_LISTEN_PORT"
	EnvParentWatch = "KBN_SDK_PARENT_WATCH"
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
// readiness line, logs, graceful shutdown.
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
	watchStdin := os.Getenv(EnvParentWatch) == "stdin"
	// When Kibana spawned us it reads stdout; otherwise (url placement) ship logs to the host too.
	server, err := NewServer(plugin, secret, os.Stdout, !watchStdin)
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	if watchStdin {
		ctx = watchReader(ctx, os.Stdin)
	}
	return Serve(ctx, server, net.JoinHostPort(host, strconv.Itoa(port)))
}

// Serve listens on addr, prints the readiness line and serves until ctx ends.
func Serve(ctx context.Context, server *Server, addr string) error {
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	httpServer := &http.Server{
		Handler:           server,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}
	m := server.plugin.Manifest
	server.logs.writeLine(ReadyLine{Type: "ready", PluginID: m.ID, Protocol: m.Protocol, Port: listener.Addr().(*net.TCPAddr).Port})
	server.log.Info(fmt.Sprintf("listening on %s", listener.Addr()))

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

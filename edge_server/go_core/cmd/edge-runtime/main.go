package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"edge_server/go_core/internal/cliinput"
	"edge_server/go_core/internal/cloud"
	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/edgeconfig"
	"edge_server/go_core/internal/runtimeapp"
	"edge_server/go_core/internal/state"
)

func main() {
	interactive := cliinput.IsInteractive(os.Stdin)
	configPathFlag := flag.String("config", "", "Path to operator-provided runtime config YAML")
	flag.Parse()

	configPath, err := cliinput.ResolveConfigPath(
		firstNonEmpty(*configPathFlag, os.Getenv("EDGE_CONFIG_PATH")),
		interactive,
		os.Stdin,
		os.Stdout,
		"Enter edge runtime config path: ",
		"edge runtime requires --config or EDGE_CONFIG_PATH to construct the cloud transport",
	)
	if err != nil {
		exitWithError(interactive, "edge runtime config path failed: %v", err)
		return
	}

	raw, err := os.ReadFile(configPath)
	if err != nil {
		exitWithError(interactive, "edge runtime config read failed: %v", err)
		return
	}

	validated, err := edgeconfig.ValidateConfig(raw)
	if err != nil {
		exitWithError(interactive, "edge runtime config validation failed: %v", err)
		return
	}
	cfg := validated.Config

	transport, err := cloud.NewWebSocketTransport(buildWebSocketTransportConfig(cfg))
	if err != nil {
		exitWithError(interactive, "edge runtime transport setup failed: %v", err)
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	credentialStore := state.NewCredentialStore(cfg.Runtime.StateDir)
	credential, exists, err := credentialStore.Load()
	if err != nil {
		exitWithError(interactive, "edge runtime credential load failed: %v", err)
		return
	}
	if !exists {
		exitWithError(interactive, "edge runtime credential load failed: credential.json not found")
		return
	}

	process, err := runtimeapp.New(ctx, cfg, configPath, validated.Revision, transport, credential.CredentialSecret)
	if err != nil {
		exitWithError(interactive, "edge runtime app setup failed: %v", err)
		return
	}
	if err := process.Runner.Run(ctx); err != nil {
		exitWithError(interactive, "edge runtime failed: %v", err)
		return
	}
}

func buildWebSocketTransportConfig(cfg config.Config) cloud.WebSocketTransportConfig {
	return cloud.WebSocketTransportConfig{
		CloudURL:       cfg.Cloud.URL,
		Namespace:      cfg.Cloud.Namespace,
		ConnectTimeout: time.Duration(cfg.Cloud.ConnectTimeoutMs) * time.Millisecond,
	}
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed != "" {
			return trimmed
		}
	}

	return ""
}

func exitWithError(interactive bool, format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	if interactive {
		cliinput.Pause(os.Stdin, os.Stdout)
	}
	os.Exit(1)
}

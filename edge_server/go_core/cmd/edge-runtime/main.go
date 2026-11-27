package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"edge_server/go_core/internal/cliinput"
	"edge_server/go_core/internal/cloud"
	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/edgeconfig"
	"edge_server/go_core/internal/runtime"
	"edge_server/go_core/internal/runtimeapp"
	"edge_server/go_core/internal/state"
	"edge_server/go_core/internal/supervisor"
)

const (
	supervisorCloudNamespace    = "/edge"
	supervisorConnectTimeout    = 10 * time.Second
	supervisorReconnectBaseMs   = 1000
	supervisorReconnectMaxMs    = 30000
	supervisorReconnectAttempts = 0
)

type supervisorTransportFactory func(cloud.WebSocketTransportConfig) (cloud.Transport, error)

type supervisorProcessLauncher func(
	ctx context.Context,
	edgeID string,
	cfg config.BusinessConfig,
	reconnectCfg config.ReconnectConfig,
	configRevision string,
	transport cloud.Transport,
	sessionToken string,
	pollingEnabled bool,
) (*runtimeapp.Process, error)

type supervisorTokenRefresherFactory func(edgeID string) runtime.SessionTokenRefresher

func main() {
	interactive := cliinput.IsInteractive(os.Stdin)
	configPathFlag := flag.String("config", "", "Path to operator-provided runtime config YAML")
	flag.Parse()

	vpsNodeID := os.Getenv("VPS_NODE_ID")
	if vpsNodeID != "" {
		infraToken := os.Getenv("INFRA_TOKEN")
		if infraToken == "" {
			exitWithError(interactive, "edge runtime requires INFRA_TOKEN when VPS_NODE_ID is set")
			return
		}
		cloudURL := os.Getenv("CLOUD_URL")
		if cloudURL == "" {
			exitWithError(interactive, "edge runtime requires CLOUD_URL when VPS_NODE_ID is set")
			return
		}

		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()

		cloudClient := supervisor.NewHTTPCloudClient(cloudURL)
		var activeRunners sync.WaitGroup
		spawner := newSupervisorSpawnerWithRefresherAndWaitGroup(cloudURL, cloudClient, vpsNodeID, infraToken, &activeRunners)

		sup := supervisor.New(cloudClient, vpsNodeID, infraToken, spawner)
		if err := sup.Start(ctx); err != nil {
			exitWithError(interactive, "edge runtime supervisor start failed: %v", err)
			return
		}

		<-ctx.Done()
		sup.Stop()
		waitForWaitGroupWithTimeout(&activeRunners, 5*time.Second)
		return
	}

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

	process, err := runtimeapp.New(ctx, cfg, configPath, validated.Revision, transport, credential.CredentialSecret, true)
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

func buildSupervisorWebSocketTransportConfig(cloudURL string) cloud.WebSocketTransportConfig {
	return cloud.WebSocketTransportConfig{
		CloudURL:       strings.TrimSpace(cloudURL),
		Namespace:      supervisorCloudNamespace,
		ConnectTimeout: supervisorConnectTimeout,
	}
}

func supervisorReconnectConfig() config.ReconnectConfig {
	return config.ReconnectConfig{
		BaseDelayMs: supervisorReconnectBaseMs,
		MaxDelayMs:  supervisorReconnectMaxMs,
		MaxAttempts: supervisorReconnectAttempts,
	}
}

func newSupervisorSpawner(cloudURL string) supervisor.ProcessSpawner {
	return newSupervisorSpawnerWithDeps(
		cloudURL,
		func(cfg cloud.WebSocketTransportConfig) (cloud.Transport, error) {
			return cloud.NewWebSocketTransport(cfg)
		},
		runtimeapp.NewManaged,
	)
}

func newSupervisorSpawnerWithRefresher(
	cloudURL string,
	cloudClient supervisor.CloudClient,
	vpsNodeID string,
	infraToken string,
) supervisor.ProcessSpawner {
	return newSupervisorSpawnerWithRefresherAndWaitGroup(cloudURL, cloudClient, vpsNodeID, infraToken, nil)
}

func newSupervisorSpawnerWithRefresherAndWaitGroup(
	cloudURL string,
	cloudClient supervisor.CloudClient,
	vpsNodeID string,
	infraToken string,
	wg *sync.WaitGroup,
) supervisor.ProcessSpawner {
	return newSupervisorSpawnerWithWaitGroup(
		cloudURL,
		func(cfg cloud.WebSocketTransportConfig) (cloud.Transport, error) {
			return cloud.NewWebSocketTransport(cfg)
		},
		runtimeapp.NewManaged,
		newSupervisorTokenRefresherFactory(cloudClient, vpsNodeID, infraToken),
		wg,
	)
}

func newSupervisorTokenRefresherFactory(
	cloudClient supervisor.CloudClient,
	vpsNodeID string,
	infraToken string,
) supervisorTokenRefresherFactory {
	if cloudClient == nil {
		return nil
	}
	return func(edgeID string) runtime.SessionTokenRefresher {
		return func(ctx context.Context) (string, error) {
			token, err := cloudClient.RefreshSessionToken(ctx, vpsNodeID, infraToken, edgeID)
			if err != nil {
				if errors.Is(err, supervisor.ErrEdgeBlocked) {
					return "", fmt.Errorf("%w: %v", runtime.ErrEdgeBlocked, err)
				}
				if errors.Is(err, supervisor.ErrEdgeNotFound) {
					return "", fmt.Errorf("%w: %v", runtime.ErrEdgeNotFound, err)
				}
				return "", err
			}
			return token, nil
		}
	}
}

func newSupervisorSpawnerWithDeps(
	cloudURL string,
	newTransport supervisorTransportFactory,
	launchProcess supervisorProcessLauncher,
) supervisor.ProcessSpawner {
	return newSupervisorSpawnerWithAllDeps(cloudURL, newTransport, launchProcess, nil)
}

func newSupervisorSpawnerWithAllDeps(
	cloudURL string,
	newTransport supervisorTransportFactory,
	launchProcess supervisorProcessLauncher,
	makeRefresher supervisorTokenRefresherFactory,
) supervisor.ProcessSpawner {
	return newSupervisorSpawnerWithWaitGroup(cloudURL, newTransport, launchProcess, makeRefresher, nil)
}

func newSupervisorSpawnerWithWaitGroup(
	cloudURL string,
	newTransport supervisorTransportFactory,
	launchProcess supervisorProcessLauncher,
	makeRefresher supervisorTokenRefresherFactory,
	wg *sync.WaitGroup,
) supervisor.ProcessSpawner {
	return func(spawnCtx context.Context, cfgRaw []byte, edgeID, sessionToken string, pollingEnabled bool) (context.CancelFunc, error) {
		validated, err := edgeconfig.ValidateBusinessConfig(cfgRaw)
		if err != nil {
			return nil, fmt.Errorf("validate config: %w", err)
		}

		transport, err := newTransport(buildSupervisorWebSocketTransportConfig(cloudURL))
		if err != nil {
			return nil, fmt.Errorf("setup transport: %w", err)
		}

		appCtx, appCancel := context.WithCancel(spawnCtx)
		process, err := launchProcess(
			appCtx,
			edgeID,
			validated.Config,
			supervisorReconnectConfig(),
			validated.Revision,
			transport,
			sessionToken,
			pollingEnabled,
		)
		if err != nil {
			appCancel()
			return nil, fmt.Errorf("setup runtime app: %w", err)
		}
		if makeRefresher != nil && process != nil && process.Runner != nil {
			if refresher := makeRefresher(edgeID); refresher != nil {
				if err := process.Runner.BindSessionTokenRefresher(refresher); err != nil {
					appCancel()
					return nil, fmt.Errorf("bind session token refresher: %w", err)
				}
			}
		}

		if wg != nil {
			wg.Add(1)
		}
		go func() {
			if wg != nil {
				defer wg.Done()
			}
			if err := process.Runner.Run(appCtx); err != nil {
				fmt.Fprintf(os.Stderr, "runtimeapp for edgeId %q failed: %v\n", edgeID, err)
			}
		}()

		return appCancel, nil
	}
}

func waitForWaitGroupWithTimeout(wg *sync.WaitGroup, timeout time.Duration) {
	if wg == nil {
		return
	}
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(timeout):
		fmt.Fprintf(os.Stderr, "edge runtime: timed out waiting %s for managed runners to stop\n", timeout)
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

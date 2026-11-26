package main

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"edge_server/go_core/internal/cloud"
	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/runtimeapp"
)

func TestBuildWebSocketTransportConfigUsesCloudConnectTimeout(t *testing.T) {
	cfg := config.Config{
		Cloud: config.CloudConfig{
			URL:              "https://cloud.example.test",
			Namespace:        "/edge",
			ConnectTimeoutMs: 1234,
		},
	}

	transportConfig := buildWebSocketTransportConfig(cfg)

	if transportConfig.CloudURL != cfg.Cloud.URL {
		t.Fatalf("unexpected cloud url: %q", transportConfig.CloudURL)
	}
	if transportConfig.Namespace != cfg.Cloud.Namespace {
		t.Fatalf("unexpected namespace: %q", transportConfig.Namespace)
	}
	if transportConfig.ConnectTimeout != 1234*time.Millisecond {
		t.Fatalf("unexpected connect timeout: %s", transportConfig.ConnectTimeout)
	}
}

func TestBuildSupervisorWebSocketTransportConfigUsesEnvURLAndDefaults(t *testing.T) {
	transportConfig := buildSupervisorWebSocketTransportConfig("  https://supervisor-cloud.example.test  ")

	if transportConfig.CloudURL != "https://supervisor-cloud.example.test" {
		t.Fatalf("unexpected supervisor cloud url: %q", transportConfig.CloudURL)
	}
	if transportConfig.Namespace != "/edge" {
		t.Fatalf("unexpected supervisor namespace: %q", transportConfig.Namespace)
	}
	if transportConfig.ConnectTimeout != 10*time.Second {
		t.Fatalf("unexpected supervisor connect timeout: %s", transportConfig.ConnectTimeout)
	}
}

func TestNewSupervisorSpawner_WiresCloudURLAndManagedRuntime(t *testing.T) {
	workDir := t.TempDir()
	t.Chdir(workDir)

	businessYAML := []byte(`batch:
  intervalMs: 250
  maxReadings: 25
sources:
  - sourceId: "src-1"
    adapterKind: "mock"
    enabled: true
    pollIntervalMs: 100
    devices:
      - deviceId: "dev-1"
        metrics:
          - metric: "temp"
            valueType: "number"
`)

	var capturedTransportCfg cloud.WebSocketTransportConfig
	var capturedEdgeID string
	var capturedCfg config.BusinessConfig
	var capturedReconnect config.ReconnectConfig
	var capturedRevision string
	var capturedToken string
	var capturedPolling bool

	spawner := newSupervisorSpawnerWithDeps(
		"https://env-cloud.example.test",
		func(cfg cloud.WebSocketTransportConfig) (cloud.Transport, error) {
			capturedTransportCfg = cfg
			return nil, errors.New("stop after capturing transport")
		},
		func(ctx context.Context, edgeID string, cfg config.BusinessConfig, reconnectCfg config.ReconnectConfig, revision string, transport cloud.Transport, sessionToken string, pollingEnabled bool) (*runtimeapp.Process, error) {
			capturedEdgeID = edgeID
			capturedCfg = cfg
			capturedReconnect = reconnectCfg
			capturedRevision = revision
			capturedToken = sessionToken
			capturedPolling = pollingEnabled
			return nil, nil
		},
	)

	_, err := spawner(context.Background(), businessYAML, "edge-42", "session-tok-42", false)
	if err == nil || !strings.Contains(err.Error(), "stop after capturing transport") {
		t.Fatalf("expected transport sentinel error, got %v", err)
	}
	if capturedTransportCfg.CloudURL != "https://env-cloud.example.test" {
		t.Fatalf("expected CloudURL from env argument, got %q", capturedTransportCfg.CloudURL)
	}
	if capturedTransportCfg.Namespace != "/edge" {
		t.Fatalf("expected Namespace=/edge, got %q", capturedTransportCfg.Namespace)
	}
	if capturedTransportCfg.ConnectTimeout != 10*time.Second {
		t.Fatalf("expected ConnectTimeout=10s, got %s", capturedTransportCfg.ConnectTimeout)
	}

	// Verify full wiring through spawner into process launcher when transport succeeds.
	realSpawner := newSupervisorSpawner("https://env-cloud.example.test")
	cancel, err := realSpawner(context.Background(), businessYAML, "edge-42", "session-tok-42", false)
	if err != nil {
		t.Fatalf("expected real supervisor spawner to succeed on pure business YAML, got %v", err)
	}
	cancel()

	// Verify launcher receives expected Supervisor edgeID, BusinessConfig, and bootstrap reconnect defaults.
	stubSpawner := newSupervisorSpawnerWithDeps(
		"https://env-cloud.example.test",
		func(cfg cloud.WebSocketTransportConfig) (cloud.Transport, error) {
			return cloud.NewWebSocketTransport(cfg)
		},
		func(ctx context.Context, edgeID string, cfg config.BusinessConfig, reconnectCfg config.ReconnectConfig, revision string, transport cloud.Transport, sessionToken string, pollingEnabled bool) (*runtimeapp.Process, error) {
			capturedEdgeID = edgeID
			capturedCfg = cfg
			capturedReconnect = reconnectCfg
			capturedRevision = revision
			capturedToken = sessionToken
			capturedPolling = pollingEnabled
			return runtimeapp.NewManaged(ctx, edgeID, cfg, reconnectCfg, revision, transport, sessionToken, pollingEnabled)
		},
	)
	cancel2, err := stubSpawner(context.Background(), businessYAML, "edge-42", "session-tok-42", false)
	if err != nil {
		t.Fatalf("expected stubbed supervisor spawner to succeed, got %v", err)
	}
	cancel2()

	if capturedEdgeID != "edge-42" {
		t.Fatalf("expected edgeID=edge-42, got %q", capturedEdgeID)
	}
	if capturedCfg.Batch.IntervalMs != 250 || len(capturedCfg.Sources) != 1 || capturedCfg.Sources[0].SourceID != "src-1" {
		t.Fatalf("unexpected BusinessConfig passed to NewManaged: %+v", capturedCfg)
	}
	if capturedReconnect != (config.ReconnectConfig{BaseDelayMs: 1000, MaxDelayMs: 30000, MaxAttempts: 0}) {
		t.Fatalf("unexpected Supervisor reconnect defaults: %+v", capturedReconnect)
	}
	if capturedRevision == "" {
		t.Fatal("expected non-empty config revision")
	}
	if capturedToken != "session-tok-42" {
		t.Fatalf("expected sessionToken=session-tok-42, got %q", capturedToken)
	}
	if capturedPolling {
		t.Fatal("expected pollingEnabled=false to be forwarded")
	}
}

func TestNewSupervisorSpawner_RejectsLegacyRuntimeOrCloudAndMissingEnvURL(t *testing.T) {
	validBusinessYAML := []byte(`sources:
  - sourceId: "src-1"
    adapterKind: "mock"
    enabled: true
    pollIntervalMs: 100
    devices:
      - deviceId: "dev-1"
        metrics:
          - metric: "temp"
            valueType: "number"
`)
	legacyYAML := []byte(`runtime:
  edgeId: "edge-yaml"
  stateDir: "./state"
cloud:
  url: "http://127.0.0.1:4000"
  namespace: "/edge"
  connectTimeoutMs: 5000
  reconnect:
    baseDelayMs: 1000
    maxDelayMs: 30000
sources:
  - sourceId: "src-1"
    adapterKind: "mock"
    enabled: true
    pollIntervalMs: 100
    devices:
      - deviceId: "dev-1"
        metrics:
          - metric: "temp"
            valueType: "number"
`)

	spawner := newSupervisorSpawner("https://env-cloud.example.test")
	if _, err := spawner(context.Background(), legacyYAML, "edge-42", "tok", true); err == nil {
		t.Fatal("expected supervisor spawner to reject YAML containing runtime/cloud sections")
	}

	missingURLSpawner := newSupervisorSpawner("")
	if _, err := missingURLSpawner(context.Background(), validBusinessYAML, "edge-42", "tok", true); err == nil {
		t.Fatal("expected supervisor spawner to fail when CLOUD_URL is empty")
	}
}

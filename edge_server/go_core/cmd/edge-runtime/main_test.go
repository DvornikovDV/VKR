package main

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"edge_server/go_core/internal/cloud"
	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/runtime"
	"edge_server/go_core/internal/runtimeapp"
	"edge_server/go_core/internal/supervisor"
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

type spawnerFakeTransport struct {
	mu           sync.Mutex
	connectAuths chan cloud.HandshakeAuth
	failFirst    bool
	connected    bool
	onConnectErr func(error)
}

func (f *spawnerFakeTransport) Connect(ctx context.Context, auth cloud.HandshakeAuth) error {
	f.mu.Lock()
	fail := f.failFirst
	if fail {
		f.failFirst = false
	}
	onErr := f.onConnectErr
	f.mu.Unlock()

	select {
	case f.connectAuths <- auth:
	default:
	}

	if fail {
		err := cloud.ConnectError{Code: cloud.ConnectErrorInvalidCredential}
		if onErr != nil {
			onErr(err)
		}
		return err
	}

	f.mu.Lock()
	f.connected = true
	f.mu.Unlock()
	return nil
}

func (f *spawnerFakeTransport) Disconnect() error                    { return nil }
func (f *spawnerFakeTransport) Emit(event string, payload any) error { return nil }
func (f *spawnerFakeTransport) OnEdgeDisconnect(handler func(any))   {}
func (f *spawnerFakeTransport) OnExecuteCommand(handler func(any))   {}
func (f *spawnerFakeTransport) OnConfigValidate(handler func(any))   {}
func (f *spawnerFakeTransport) OnConfigStage(handler func(any))      {}
func (f *spawnerFakeTransport) OnConnect(handler func() error)       {}
func (f *spawnerFakeTransport) OnConnectError(handler func(error)) {
	f.mu.Lock()
	f.onConnectErr = handler
	f.mu.Unlock()
}
func (f *spawnerFakeTransport) OnDisconnect(handler func(string)) {}

func TestNewSupervisorSpawnerWithRefresher_BindsSessionTokenRefresher(t *testing.T) {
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

	type refreshCall struct {
		vpsNodeID  string
		infraToken string
		edgeID     string
	}
	refreshCalls := make(chan refreshCall, 4)
	mockCloud := &supervisor.MockCloudClient{
		RefreshSessionTokenFunc: func(ctx context.Context, vpsNodeID string, infraToken string, edgeID string) (string, error) {
			refreshCalls <- refreshCall{vpsNodeID: vpsNodeID, infraToken: infraToken, edgeID: edgeID}
			return "refreshed-session-tok-42", nil
		},
	}

	// Verify production spawner constructor with CloudClient succeeds without error.
	prodSpawner := newSupervisorSpawnerWithRefresher("https://env-cloud.example.test", mockCloud, "vps-node-1", "secret-infra-token")
	prodCancel, err := prodSpawner(context.Background(), businessYAML, "edge-42", "initial-tok-42", false)
	if err != nil {
		t.Fatalf("expected newSupervisorSpawnerWithRefresher to succeed, got %v", err)
	}
	prodCancel()

	// Verify Runner receives SessionTokenRefresher bound to CloudClient.RefreshSessionToken and never sends INFRA_TOKEN in handshakes.
	fakeTr := &spawnerFakeTransport{
		connectAuths: make(chan cloud.HandshakeAuth, 8),
		failFirst:    true,
	}
	spawner := newSupervisorSpawnerWithAllDeps(
		"https://env-cloud.example.test",
		func(cfg cloud.WebSocketTransportConfig) (cloud.Transport, error) {
			return fakeTr, nil
		},
		runtimeapp.NewManaged,
		newSupervisorTokenRefresherFactory(mockCloud, "vps-node-1", "secret-infra-token"),
	)

	cancel, err := spawner(context.Background(), businessYAML, "edge-42", "initial-tok-42", false)
	if err != nil {
		t.Fatalf("expected spawner with refresher to succeed, got %v", err)
	}
	defer cancel()

	var firstAuth cloud.HandshakeAuth
	select {
	case firstAuth = <-fakeTr.connectAuths:
	case <-time.After(2 * time.Second):
		t.Fatal("timeout waiting for initial handshake")
	}
	if firstAuth.SessionToken != "initial-tok-42" || firstAuth.CredentialSecret != "" {
		t.Fatalf("unexpected initial handshake auth: %+v", firstAuth)
	}

	var call refreshCall
	select {
	case call = <-refreshCalls:
	case <-time.After(3 * time.Second):
		t.Fatal("timeout waiting for bound SessionTokenRefresher to invoke RefreshSessionToken")
	}
	if call.vpsNodeID != "vps-node-1" || call.infraToken != "secret-infra-token" || call.edgeID != "edge-42" {
		t.Fatalf("unexpected RefreshSessionToken call arguments: %+v", call)
	}

	var secondAuth cloud.HandshakeAuth
	select {
	case secondAuth = <-fakeTr.connectAuths:
	case <-time.After(3 * time.Second):
		t.Fatal("timeout waiting for retry handshake after token refresh")
	}
	if secondAuth.SessionToken != "refreshed-session-tok-42" {
		t.Fatalf("expected retry handshake to use refreshed token, got %q", secondAuth.SessionToken)
	}
	if secondAuth.CredentialSecret == "secret-infra-token" || secondAuth.SessionToken == "secret-infra-token" {
		t.Fatal("INFRA_TOKEN must never be sent in /edge Socket.IO handshake")
	}
}

func TestNewSupervisorTokenRefresherFactory_MapsTerminalErrors(t *testing.T) {
	cases := []struct {
		name    string
		mockErr error
		wantErr error
	}{
		{
			name:    "blocked",
			mockErr: supervisor.ErrEdgeBlocked,
			wantErr: runtime.ErrEdgeBlocked,
		},
		{
			name:    "edge_not_found",
			mockErr: supervisor.ErrEdgeNotFound,
			wantErr: runtime.ErrEdgeNotFound,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			mockCloud := &supervisor.MockCloudClient{
				RefreshSessionTokenFunc: func(ctx context.Context, vpsNodeID, infraToken, edgeID string) (string, error) {
					return "", tc.mockErr
				},
			}
			factory := newSupervisorTokenRefresherFactory(mockCloud, "vps-node-1", "secret-infra-token")
			refresher := factory("edge-42")
			_, err := refresher(context.Background())
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("expected errors.Is(err, %v), got %v", tc.wantErr, err)
			}
		})
	}
}

func TestWaitForWaitGroupWithTimeout_WaitsForCompletion(t *testing.T) {
	var wg sync.WaitGroup
	wg.Add(1)
	finished := false
	go func() {
		time.Sleep(20 * time.Millisecond)
		finished = true
		wg.Done()
	}()

	waitForWaitGroupWithTimeout(&wg, time.Second)
	if !finished {
		t.Fatal("expected waitForWaitGroupWithTimeout to wait until WaitGroup finishes")
	}
}

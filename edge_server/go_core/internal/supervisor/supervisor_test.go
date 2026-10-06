package supervisor_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"gopkg.in/yaml.v3"

	"edge_server/go_core/internal/cloud"
	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/runtimeapp"
	"edge_server/go_core/internal/source"
	"edge_server/go_core/internal/supervisor"
)

type mockTransport struct {
	mu        sync.Mutex
	telemetry []cloud.TelemetryReading
	edgeID    string
	onConnect func() error
}

func (m *mockTransport) Emit(event string, payload any) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if event == "telemetry" {
		if tp, ok := payload.(cloud.TelemetryPayload); ok {
			m.telemetry = append(m.telemetry, tp.Readings...)
		}
	}
	return nil
}

func (m *mockTransport) Connect(ctx context.Context, auth cloud.HandshakeAuth) error {
	m.mu.Lock()
	cb := m.onConnect
	m.mu.Unlock()
	if cb != nil {
		go cb()
	}
	return nil
}
func (m *mockTransport) Disconnect() error                  { return nil }
func (m *mockTransport) OnEdgeDisconnect(handler func(any)) {}
func (m *mockTransport) OnExecuteCommand(handler func(any)) {}
func (m *mockTransport) OnConfigValidate(handler func(any)) {}
func (m *mockTransport) OnConfigStage(handler func(any))    {}
func (m *mockTransport) OnConnect(handler func() error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onConnect = handler
}
func (m *mockTransport) OnConnectError(handler func(error)) {}
func (m *mockTransport) OnDisconnect(handler func(string))  {}

type mockAdapter struct {
	deviceID string
	metric   string
	value    float64
}

func (m *mockAdapter) Connect(ctx context.Context) error { return nil }
func (m *mockAdapter) Disconnect() error                 { return nil }
func (m *mockAdapter) Close() error                      { return nil }
func (m *mockAdapter) ApplyDefinition(def source.Definition, sink source.Sink) error {
	go func() {
		for i := 0; i < 10; i++ {
			sink.PublishReading(source.RawReading{
				SourceID: def.SourceID,
				DeviceID: m.deviceID,
				Metric:   m.metric,
				Value:    m.value,
				TS:       time.Now().UnixMilli(),
			})
			time.Sleep(10 * time.Millisecond)
		}
	}()
	return nil
}
func (m *mockAdapter) ReadRegisters(ctx context.Context, address uint16, quantity uint16, isInput bool) ([]uint16, error) {
	return []uint16{uint16(m.value)}, nil
}
func (m *mockAdapter) WriteSingleRegister(ctx context.Context, address uint16, value uint16) error {
	return nil
}

type mockCloudClient struct {
	resp *supervisor.NodeConfigsResponseDTO
	err  error
}

func (m *mockCloudClient) FetchConfigs(ctx context.Context, vpsNodeID string, infraToken string) (*supervisor.NodeConfigsResponseDTO, error) {
	return m.resp, m.err
}

func TestSupervisor_SpawnMultipleContexts(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	cfg1 := config.Config{
		Runtime: config.RuntimeConfig{
			EdgeID:   "edge-1",
			StateDir: t.TempDir(),
		},
		Cloud: config.CloudConfig{
			URL:       "http://mock",
			Namespace: "/edge",
			Reconnect: config.ReconnectConfig{
				BaseDelayMs: 100,
				MaxDelayMs:  1000,
			},
		},
		Batch: config.BatchConfig{
			IntervalMs:  10,
			MaxReadings: 100,
		},
		Sources: []config.PollingSourceDefinition{
			{
				SourceID:       "src-1",
				AdapterKind:    "mock1",
				Enabled:        true,
				PollIntervalMs: 10,
				Devices: []config.LocalDeviceDefinition{
					{
						DeviceID: "dev-1",
						Metrics: []config.MetricDefinition{
							{Metric: "val", ValueType: "number", Mapping: map[string]any{"address": 0, "registerType": "holding"}},
						},
					},
				},
			},
		},
	}
	cfg2 := config.Config{
		Runtime: config.RuntimeConfig{
			EdgeID:   "edge-2",
			StateDir: t.TempDir(),
		},
		Cloud: config.CloudConfig{
			URL:       "http://mock",
			Namespace: "/edge",
			Reconnect: config.ReconnectConfig{
				BaseDelayMs: 100,
				MaxDelayMs:  1000,
			},
		},
		Batch: config.BatchConfig{
			IntervalMs:  10,
			MaxReadings: 100,
		},
		Sources: []config.PollingSourceDefinition{
			{
				SourceID:       "src-2",
				AdapterKind:    "mock2",
				Enabled:        true,
				PollIntervalMs: 10,
				Devices: []config.LocalDeviceDefinition{
					{
						DeviceID: "dev-2",
						Metrics: []config.MetricDefinition{
							{Metric: "val", ValueType: "number", Mapping: map[string]any{"address": 0, "registerType": "holding"}},
						},
					},
				},
			},
		},
	}

	cfgRaw1, _ := json.Marshal(cfg1)
	cfgRaw2, _ := json.Marshal(cfg2)

	cloudResp := &supervisor.NodeConfigsResponseDTO{
		Configs: []supervisor.EdgeConfigDTO{
			{NodeID: "vps-1", EdgeID: "edge-1", Config: string(cfgRaw1)},
			{NodeID: "vps-1", EdgeID: "edge-2", Config: string(cfgRaw2)},
		},
		Tokens: map[string]string{
			"edge-1": "token-1",
			"edge-2": "token-2",
		},
	}

	mockCloud := &mockCloudClient{resp: cloudResp}
	transports := map[string]*mockTransport{
		"edge-1": {edgeID: "edge-1"},
		"edge-2": {edgeID: "edge-2"},
	}

	spawner := func(ctx context.Context, cfgRaw []byte, edgeID, sessionToken string, pollingEnabled bool) (context.CancelFunc, error) {
		var cfg config.Config
		if err := json.Unmarshal(cfgRaw, &cfg); err != nil {
			return nil, err
		}

		tr := transports[edgeID]

		mockFactories := source.FactoryRegistry{
			"mock1": func() (source.Adapter, error) {
				return &mockAdapter{deviceID: "dev-1", metric: "val", value: 42.0}, nil
			},
			"mock2": func() (source.Adapter, error) {
				return &mockAdapter{deviceID: "dev-2", metric: "val", value: 84.0}, nil
			},
		}

		appCtx, appCancel := context.WithCancel(ctx)
		process, err := runtimeapp.NewWithSourceFactoriesForTest(appCtx, cfg, "", "", tr, mockFactories, sessionToken, true)
		if err != nil {
			appCancel()
			return nil, err
		}

		go process.Runner.Run(appCtx)

		return appCancel, nil
	}

	sup := supervisor.New(mockCloud, "vps-1", "secret", spawner)
	err := sup.Start(ctx)
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}

	// Wait for telemetry to be generated by both isolated apps
	for i := 0; i < 20; i++ {
		tr1 := transports["edge-1"]
		tr1.mu.Lock()
		count1 := len(tr1.telemetry)
		tr1.mu.Unlock()

		tr2 := transports["edge-2"]
		tr2.mu.Lock()
		count2 := len(tr2.telemetry)
		tr2.mu.Unlock()

		if count1 > 0 && count2 > 0 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}

	sup.Stop()

	// Verify telemetry
	tr1 := transports["edge-1"]
	tr1.mu.Lock()
	count1 := len(tr1.telemetry)
	tr1.mu.Unlock()

	tr2 := transports["edge-2"]
	tr2.mu.Lock()
	count2 := len(tr2.telemetry)
	tr2.mu.Unlock()

	if count1 == 0 {
		t.Errorf("Expected telemetry from edge-1, got none")
	} else {
		foundDev1 := false
		tr1.mu.Lock()
		for _, r := range tr1.telemetry {
			if r.DeviceID == "dev-1" {
				foundDev1 = true
				break
			}
		}
		tr1.mu.Unlock()
		if !foundDev1 {
			t.Errorf("Expected telemetry from dev-1 in edge-1")
		}
	}

	if count2 == 0 {
		t.Errorf("Expected telemetry from edge-2, got none")
	} else {
		foundDev2 := false
		tr2.mu.Lock()
		for _, r := range tr2.telemetry {
			if r.DeviceID == "dev-2" {
				foundDev2 = true
				break
			}
		}
		tr2.mu.Unlock()
		if !foundDev2 {
			t.Errorf("Expected telemetry from dev-2 in edge-2")
		}
	}

	// Verify no interference (dev-2 should not appear in edge-1 and vice versa)
	tr1.mu.Lock()
	for _, r := range tr1.telemetry {
		if r.DeviceID == "dev-2" {
			t.Errorf("Interference: edge-1 received telemetry for dev-2")
		}
	}
	tr1.mu.Unlock()

	tr2.mu.Lock()
	for _, r := range tr2.telemetry {
		if r.DeviceID == "dev-1" {
			t.Errorf("Interference: edge-2 received telemetry for dev-1")
		}
	}
	tr2.mu.Unlock()
}

func TestSupervisor_InternalStopAPI(t *testing.T) {
	os.Setenv("SUPERVISOR_INTERNAL_PORT", "18081")
	defer os.Unsetenv("SUPERVISOR_INTERNAL_PORT")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	cloudResp := &supervisor.NodeConfigsResponseDTO{
		Configs: []supervisor.EdgeConfigDTO{
			{NodeID: "vps-1", EdgeID: "edge-1", Config: "{}"},
		},
		Tokens: map[string]string{
			"edge-1": "token-1",
		},
	}

	mockCloud := &mockCloudClient{resp: cloudResp}

	spawnerCancelCalled := false
	spawner := func(ctx context.Context, cfgRaw []byte, edgeID, sessionToken string, pollingEnabled bool) (context.CancelFunc, error) {
		return func() {
			spawnerCancelCalled = true
		}, nil
	}

	sup := supervisor.New(mockCloud, "vps-1", "secret", spawner)
	err := sup.Start(ctx)
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	defer sup.Stop()

	time.Sleep(100 * time.Millisecond)

	req, err := http.NewRequest(http.MethodDelete, "http://localhost:18081/api/internal/supervisor/stop/edge-1", nil)
	if err != nil {
		t.Fatalf("Failed to create request: %v", err)
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Failed to make request: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Errorf("Expected status OK, got %d", resp.StatusCode)
	}

	if !spawnerCancelCalled {
		t.Errorf("Expected spawner cancel to be called")
	}
}

func TestSupervisor_InternalApplyAPI(t *testing.T) {
	os.Setenv("SUPERVISOR_INTERNAL_PORT", "18082")
	defer os.Unsetenv("SUPERVISOR_INTERNAL_PORT")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	mockCloud := &mockCloudClient{
		resp: &supervisor.NodeConfigsResponseDTO{
			Tokens: map[string]string{"edge-1": "token-1"},
		},
	}

	spawnerCancelCalled := false
	spawnerCalledCount := 0
	spawner := func(ctx context.Context, cfgRaw []byte, edgeID, sessionToken string, pollingEnabled bool) (context.CancelFunc, error) {
		spawnerCalledCount++
		return func() {
			spawnerCancelCalled = true
		}, nil
	}

	sup := supervisor.New(mockCloud, "vps-1", "secret", spawner)
	err := sup.Start(ctx)
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	defer sup.Stop()

	time.Sleep(100 * time.Millisecond)

	cfg := config.Config{
		Runtime: config.RuntimeConfig{
			EdgeID:   "edge-1",
			StateDir: t.TempDir(),
		},
		Cloud: config.CloudConfig{
			URL:              "http://mock",
			Namespace:        "/edge",
			ConnectTimeoutMs: 5000,
			Reconnect: config.ReconnectConfig{
				BaseDelayMs: 100,
				MaxDelayMs:  1000,
			},
		},
		Batch: config.BatchConfig{
			IntervalMs:  10,
			MaxReadings: 100,
		},
		Sources: []config.PollingSourceDefinition{
			{
				SourceID:       "src-1",
				AdapterKind:    "mock1",
				Enabled:        true,
				PollIntervalMs: 10,
				Devices: []config.LocalDeviceDefinition{
					{
						DeviceID: "dev-1",
						Metrics: []config.MetricDefinition{
							{Metric: "val", ValueType: "number", Mapping: map[string]any{"address": 0, "registerType": "holding"}},
						},
					},
				},
			},
		},
	}
	cfgRaw, err := yaml.Marshal(cfg)
	if err != nil {
		t.Fatalf("Failed to marshal config: %v", err)
	}

	req, err := http.NewRequest(http.MethodPost, "http://localhost:18082/api/internal/supervisor/apply/edge-1", strings.NewReader(string(cfgRaw)))
	if err != nil {
		t.Fatalf("Failed to create request: %v", err)
	}
	req.Header.Set("X-Session-Token", "token-1")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Failed to make request: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(resp.Body)
		t.Errorf("Expected status OK, got %d. Body: %s", resp.StatusCode, string(b))
	}

	if spawnerCalledCount != 1 {
		t.Errorf("Expected spawner to be called 1 time, got %d", spawnerCalledCount)
	}
	
	if spawnerCancelCalled {
		t.Logf("Spawner cancel was called")
	}
}

func TestSupervisor_InternalApplyAPI_Negative(t *testing.T) {
	os.Setenv("SUPERVISOR_INTERNAL_PORT", "18083")
	defer os.Unsetenv("SUPERVISOR_INTERNAL_PORT")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	mockCloud := &mockCloudClient{
		resp: &supervisor.NodeConfigsResponseDTO{
			Tokens: map[string]string{"edge-1": "token-1"},
		},
	}

	spawnerCalledCount := 0
	spawner := func(ctx context.Context, cfgRaw []byte, edgeID, sessionToken string, pollingEnabled bool) (context.CancelFunc, error) {
		spawnerCalledCount++
		return func() {}, nil
	}

	sup := supervisor.New(mockCloud, "vps-1", "secret", spawner)
	err := sup.Start(ctx)
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	defer sup.Stop()

	time.Sleep(100 * time.Millisecond)

	t.Run("MissingToken", func(t *testing.T) {
		cfg := config.Config{
			Runtime: config.RuntimeConfig{
				EdgeID:   "edge-1",
				StateDir: t.TempDir(),
			},
			Cloud: config.CloudConfig{
				URL:              "http://mock",
				Namespace:        "/edge",
				ConnectTimeoutMs: 5000,
				Reconnect: config.ReconnectConfig{
					BaseDelayMs: 100,
					MaxDelayMs:  1000,
				},
			},
			Batch: config.BatchConfig{
				IntervalMs:  10,
				MaxReadings: 100,
			},
			Sources: []config.PollingSourceDefinition{},
		}
		cfgRaw, err := yaml.Marshal(cfg)
		if err != nil {
			t.Fatalf("Failed to marshal config: %v", err)
		}

		req, err := http.NewRequest(http.MethodPost, "http://localhost:18083/api/internal/supervisor/apply/edge-1", strings.NewReader(string(cfgRaw)))
		if err != nil {
			t.Fatalf("Failed to create request: %v", err)
		}
		// Intentionally omitting X-Session-Token header

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("Failed to make request: %v", err)
		}
		defer resp.Body.Close()

		if resp.StatusCode != http.StatusBadRequest {
			b, _ := io.ReadAll(resp.Body)
			t.Errorf("Expected status Bad Request, got %d. Body: %s", resp.StatusCode, string(b))
		}
	})

	t.Run("InvalidConfig", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodPost, "http://localhost:18083/api/internal/supervisor/apply/edge-1", strings.NewReader(`invalid yaml: - - -`))
		if err != nil {
			t.Fatalf("Failed to create request: %v", err)
		}
		req.Header.Set("X-Session-Token", "token-1")

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("Failed to make request: %v", err)
		}
		defer resp.Body.Close()

		if resp.StatusCode != http.StatusBadRequest {
			b, _ := io.ReadAll(resp.Body)
			t.Errorf("Expected status Bad Request, got %d. Body: %s", resp.StatusCode, string(b))
		}
	})

	if spawnerCalledCount != 0 {
		t.Errorf("Expected spawner not to be called, got %d", spawnerCalledCount)
	}
}

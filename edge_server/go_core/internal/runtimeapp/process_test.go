package runtimeapp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"edge_server/go_core/internal/cloud"
	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/mockadapter"
	"edge_server/go_core/internal/operator"
	"edge_server/go_core/internal/runtime"
	"edge_server/go_core/internal/source"
	"edge_server/go_core/internal/state"
)

type noopTransport struct{}

func (noopTransport) Connect(context.Context, cloud.HandshakeAuth) error { return nil }
func (noopTransport) Disconnect() error                                  { return nil }
func (noopTransport) Emit(string, any) error                             { return nil }
func (noopTransport) OnEdgeDisconnect(func(any))                         {}
func (noopTransport) OnExecuteCommand(func(any))                         {}
func (noopTransport) OnConfigValidate(func(any))                         {}
func (noopTransport) OnConfigStage(func(any))                            {}
func (noopTransport) OnConnect(func() error)                             {}
func (noopTransport) OnConnectError(func(error))                         {}
func (noopTransport) OnDisconnect(func(string))                          {}

var _ cloud.Transport = noopTransport{}

type failingRuntimeStateSaver struct{}

func (failingRuntimeStateSaver) Save(state.RuntimeState) error {
	return errors.New("synthetic runtime status persistence failure")
}

type fakeTransport struct {
	noopTransport
	executeCommand func(any)
	configValidate func(any)
	emitted        []struct {
		Event   string
		Payload any
	}
	connected bool
}

var _ cloud.Transport = (*fakeTransport)(nil)

func (t *fakeTransport) Connect(_ context.Context, _ cloud.HandshakeAuth) error {
	t.connected = true
	return nil
}

func (t *fakeTransport) Disconnect() error {
	t.connected = false
	return nil
}

func (t *fakeTransport) Emit(event string, payload any) error {
	if !t.connected {
		return errors.New("transport is not connected")
	}
	t.emitted = append(t.emitted, struct {
		Event   string
		Payload any
	}{event, payload})
	return nil
}

func (t *fakeTransport) OnExecuteCommand(handler func(any)) {
	t.executeCommand = handler
}

func (t *fakeTransport) InjectExecuteCommand(payload any) {
	if t.executeCommand != nil {
		t.executeCommand(payload)
	}
}

func (t *fakeTransport) OnConfigValidate(handler func(any)) {
	t.configValidate = handler
}

func (t *fakeTransport) InjectConfigValidate(payload any) {
	if t.configValidate != nil {
		t.configValidate(payload)
	}
}

type startupRetryTransport struct {
	noopTransport
	attempts chan int
	mu       sync.Mutex
	count    int
}

var _ cloud.Transport = (*startupRetryTransport)(nil)

func newStartupRetryTransport() *startupRetryTransport {
	return &startupRetryTransport{attempts: make(chan int, 4)}
}

func (t *startupRetryTransport) Connect(ctx context.Context, _ cloud.HandshakeAuth) error {
	t.mu.Lock()
	t.count++
	attempt := t.count
	t.mu.Unlock()

	select {
	case t.attempts <- attempt:
	default:
	}
	if attempt == 1 {
		return errors.New("cloud temporarily unavailable")
	}
	<-ctx.Done()
	return ctx.Err()
}

const pollingProofAdapterKind = "polling-proof"

type pollingProofAdapter struct {
	mu     sync.Mutex
	cancel context.CancelFunc
}

var _ source.Adapter = (*pollingProofAdapter)(nil)

func (a *pollingProofAdapter) ApplyDefinition(definition source.Definition, sink source.Sink) error {
	if sink == nil {
		return errors.New("polling proof sink is required")
	}
	if len(definition.Devices) == 0 || len(definition.Devices[0].Metrics) == 0 {
		return errors.New("polling proof definition requires a device metric")
	}

	interval := time.Duration(definition.PollIntervalMs) * time.Millisecond
	if interval <= 0 {
		interval = time.Millisecond
	}
	deviceID := definition.Devices[0].DeviceID
	metric := definition.Devices[0].Metrics[0].Metric

	ctx, cancel := context.WithCancel(context.Background())
	a.mu.Lock()
	if a.cancel != nil {
		a.cancel()
	}
	a.cancel = cancel
	a.mu.Unlock()

	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		var sequence int64 = 3000
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				sequence++
				sink.PublishReading(source.RawReading{
					DeviceID: deviceID,
					Metric:   metric,
					Value:    float64(sequence),
					TS:       sequence,
				})
			}
		}
	}()

	return nil
}

func (a *pollingProofAdapter) Close() error {
	a.mu.Lock()
	defer a.mu.Unlock()

	if a.cancel != nil {
		a.cancel()
		a.cancel = nil
	}
	return nil
}

func TestNewInitializesRuntimeStateAndStatusFiles(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	_, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}

	for _, fileName := range []string{"runtime-state.json", "status.json"} {
		path := filepath.Join(stateDir, fileName)
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("expected %s to be initialized during startup, got %v", fileName, err)
		}
	}
}

func TestNewRejectsCredentialPathBoundaryViolation(t *testing.T) {
	stateDir := t.TempDir()
	credentialPath := filepath.Join(stateDir, "credential.json")
	if err := os.Mkdir(credentialPath, 0o700); err != nil {
		t.Fatalf("create invalid credential path boundary: %v", err)
	}

	cfg := runtimeConfigFixture(stateDir)
	_, err := New(context.Background(), cfg, "", "", noopTransport{}, "mock-token", true)
	if err == nil {
		t.Fatal("expected startup to reject invalid credential path boundary")
	}
	if !strings.Contains(err.Error(), "credential.json") {
		t.Fatalf("expected credential boundary error, got %v", err)
	}
}

func disabled_TestReloadInstalledCredentialRequiresReplacementAfterSupersession(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeCredentialVersionFixture(t, stateDir, cfg.Runtime.EdgeID, "persistent-secret-v1", 3, "register")

	process, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}
	if err := process.Runner.ActivateTrustedSession(cfg.Runtime.EdgeID, "persistent-secret-v1"); err != nil {
		t.Fatalf("activate trusted session: %v", err)
	}
	if err := process.Runner.MarkUntrusted("credential_rotated", true); err != nil {
		t.Fatalf("mark credential rotated: %v", err)
	}

	writeCredentialVersionFixture(t, stateDir, cfg.Runtime.EdgeID, "persistent-secret-v1", 3, "register")
	err = process.ReloadInstalledCredential()
	if err == nil {
		t.Fatal("expected reload of old superseded credential to be rejected")
	}
	if strings.Contains(strings.ToLower(err.Error()), "onboarding") {
		t.Fatalf("old credential rejection must not mention onboarding, got %v", err)
	}

	snapshot := process.Runner.StateSnapshot()
	if snapshot.PersistentCredentialSecret != nil {
		t.Fatalf("expected rejected old credential reload to keep in-memory secret cleared, got %v", snapshot.PersistentCredentialSecret)
	}
	if snapshot.CredentialStatus != state.CredentialStatusSuperseded {
		t.Fatalf("expected rejected old credential reload to preserve superseded status, got %q", snapshot.CredentialStatus)
	}

	writeCredentialVersionFixture(t, stateDir, cfg.Runtime.EdgeID, "persistent-secret-v2", 4, "rotate")
	if err := process.ReloadInstalledCredential(); err != nil {
		t.Fatalf("reload replaced credential: %v", err)
	}

	recovered := process.Runner.StateSnapshot()
	if recovered.CredentialVersion == nil || *recovered.CredentialVersion != 4 {
		t.Fatalf("expected reloaded credential version 4, got %+v", recovered.CredentialVersion)
	}
	if recovered.PersistentCredentialSecret == nil || *recovered.PersistentCredentialSecret != "persistent-secret-v2" {
		t.Fatalf("expected reload to install replacement secret, got %v", recovered.PersistentCredentialSecret)
	}
}

func disabled_TestNewRejectsOldCredentialAfterSupersededRuntimeState(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeCredentialVersionFixture(t, stateDir, cfg.Runtime.EdgeID, "persistent-secret-v1", 3, "register")
	writeSupersededRuntimeStateFixture(t, stateDir, cfg.Runtime.EdgeID, 3)

	_, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err == nil {
		t.Fatal("expected startup to reject old credential after superseded runtime-state")
	}
	if !strings.Contains(err.Error(), "does not replace superseded credential") {
		t.Fatalf("expected superseded credential replacement error, got %v", err)
	}

	persisted, exists, loadErr := state.NewRuntimeStateStore(stateDir).Load()
	if loadErr != nil {
		t.Fatalf("load runtime-state after rejected startup: %v", loadErr)
	}
	if !exists {
		t.Fatal("expected superseded runtime-state to remain after rejected startup")
	}
	if persisted.CredentialStatus != state.CredentialStatusSuperseded {
		t.Fatalf("expected rejected startup to preserve credentialStatus=superseded, got %q", persisted.CredentialStatus)
	}
}

func disabled_TestNewAcceptsReplacedCredentialAfterSupersededRuntimeState(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeSupersededRuntimeStateFixture(t, stateDir, cfg.Runtime.EdgeID, 3)
	writeCredentialVersionFixture(t, stateDir, cfg.Runtime.EdgeID, "persistent-secret-v2", 4, "rotate")

	process, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("expected startup with replaced credential to succeed: %v", err)
	}

	snapshot := process.Runner.StateSnapshot()
	if snapshot.CredentialVersion == nil || *snapshot.CredentialVersion != 4 {
		t.Fatalf("expected replaced credential version 4 to load, got %+v", snapshot.CredentialVersion)
	}
	if snapshot.CredentialStatus != state.CredentialStatusLoaded {
		t.Fatalf("expected credentialStatus=loaded after replaced startup, got %q", snapshot.CredentialStatus)
	}
	if snapshot.PersistentCredentialSecret == nil || *snapshot.PersistentCredentialSecret != "persistent-secret-v2" {
		t.Fatalf("expected replaced credential secret to load, got %v", snapshot.PersistentCredentialSecret)
	}
}

func disabled_TestNewRejectsOldCredentialAfterBlockedRuntimeState(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeCredentialVersionFixture(t, stateDir, cfg.Runtime.EdgeID, "persistent-secret-v1", 3, "register")
	writeBlockedRuntimeStateFixture(t, stateDir, cfg.Runtime.EdgeID, 3)

	_, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err == nil {
		t.Fatal("expected startup to reject old credential after blocked runtime-state")
	}
	if !strings.Contains(err.Error(), "does not replace blocked credential") {
		t.Fatalf("expected blocked credential replacement error, got %v", err)
	}
}

func disabled_TestNewAcceptsFreshCredentialAfterBlockedRuntimeState(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeBlockedRuntimeStateFixture(t, stateDir, cfg.Runtime.EdgeID, 3)
	writeCredentialVersionFixture(t, stateDir, cfg.Runtime.EdgeID, "persistent-secret-v2", 4, "unblock")

	process, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("expected startup with fresh unblock credential to succeed: %v", err)
	}

	snapshot := process.Runner.StateSnapshot()
	if snapshot.CredentialVersion == nil || *snapshot.CredentialVersion != 4 {
		t.Fatalf("expected fresh unblock credential version 4 to load, got %+v", snapshot.CredentialVersion)
	}
	if snapshot.CredentialStatus != state.CredentialStatusLoaded {
		t.Fatalf("expected credentialStatus=loaded after fresh unblock startup, got %q", snapshot.CredentialStatus)
	}
	if snapshot.PersistentCredentialSecret == nil || *snapshot.PersistentCredentialSecret != "persistent-secret-v2" {
		t.Fatalf("expected fresh unblock credential secret to load, got %v", snapshot.PersistentCredentialSecret)
	}
}

func disabled_TestNewConsumesCredentialInstalledByEdgeCredentialCommand(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	configPath := writeCredentialCommandRuntimeConfig(t, stateDir, cfg.Runtime.EdgeID)
	const secret = "cloud-issued-runtime-secret"
	payload := `{
  "status": "success",
  "data": {
    "edge": {
      "_id": "507f1f77bcf86cd799439011",
      "name": "Line A Edge",
      "lifecycleState": "Active"
    },
    "persistentCredential": {
      "edgeId": "507f1f77bcf86cd799439011",
      "credentialSecret": "` + secret + `",
      "version": 11,
      "issuedAt": "2026-04-15T12:10:00Z",
      "instructions": "presentation-only"
    }
  }
}`

	moduleRoot, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatalf("resolve module root: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "go", "run", "./cmd/edge-credential", "install", "--config", configPath, "--from-stdin")
	cmd.Dir = moduleRoot
	cmd.Stdin = strings.NewReader(payload)
	var stdout bytes.Buffer
	var stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		t.Fatalf("run edge-credential install command: %v\nstdout=%s\nstderr=%s", err, stdout.String(), stderr.String())
	}
	if strings.Contains(stdout.String(), secret) || strings.Contains(stderr.String(), secret) {
		t.Fatalf("command output must not disclose credential secret, stdout=%q stderr=%q", stdout.String(), stderr.String())
	}

	raw, err := os.ReadFile(filepath.Join(stateDir, "credential.json"))
	if err != nil {
		t.Fatalf("read installed credential.json: %v", err)
	}
	var persisted map[string]any
	if err := json.Unmarshal(raw, &persisted); err != nil {
		t.Fatalf("parse installed credential.json: %v", err)
	}
	for _, legacyKey := range []string{"credentialMode", "lifecycleState"} {
		if _, exists := persisted[legacyKey]; exists {
			t.Fatalf("installed credential.json must not contain legacy key %q: %s", legacyKey, string(raw))
		}
	}

	process, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("runtime startup must consume command-installed credential: %v", err)
	}
	snapshot := process.Runner.StateSnapshot()
	if snapshot.CredentialVersion == nil || *snapshot.CredentialVersion != 11 {
		t.Fatalf("expected startup to load credential version 11, got %+v", snapshot.CredentialVersion)
	}
	if snapshot.PersistentCredentialSecret == nil || *snapshot.PersistentCredentialSecret != secret {
		t.Fatalf("expected startup to load command-installed secret")
	}
	if snapshot.CredentialStatus != state.CredentialStatusLoaded {
		t.Fatalf("expected startup credentialStatus=loaded, got %q", snapshot.CredentialStatus)
	}
}

func disabled_TestRuntimeTrustLossUpdatesOperatorStatus(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeCredentialVersionFixture(t, stateDir, cfg.Runtime.EdgeID, "persistent-secret-v1", 3, "register")

	process, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}
	if err := process.Runner.ActivateTrustedSession(cfg.Runtime.EdgeID, "persistent-secret-v1"); err != nil {
		t.Fatalf("activate trusted session: %v", err)
	}
	if err := process.Runner.MarkUntrusted("credential_rotated", true); err != nil {
		t.Fatalf("mark credential rotated: %v", err)
	}

	status, exists, err := state.NewStatusStore(stateDir).Load()
	if err != nil {
		t.Fatalf("load operator status after credential rotation: %v", err)
	}
	if !exists {
		t.Fatal("expected status.json to exist after credential rotation")
	}
	if status.RuntimeStatus != "waiting_for_credential" {
		t.Fatalf("expected runtimeStatus=waiting_for_credential, got %q", status.RuntimeStatus)
	}
	if status.CloudConnection != "rejected" {
		t.Fatalf("expected cloudConnection=rejected, got %q", status.CloudConnection)
	}
	if status.AuthSummary != "credential_replaced" {
		t.Fatalf("expected authSummary=credential_replaced, got %q", status.AuthSummary)
	}
	if status.RetryEligible {
		t.Fatal("expected operator status retryEligible=false after credential rotation")
	}
	if status.LoadedCredentialVersion == nil || *status.LoadedCredentialVersion != 3 {
		t.Fatalf("expected loadedCredentialVersion=3 after credential rotation, got %+v", status.LoadedCredentialVersion)
	}
}

func TestSourceHealthProjectionFixturesAreStatusSchemaCompatible(t *testing.T) {
	for _, fixture := range sourceHealthToOperatorSummaryFixtures() {
		t.Run(fixture.name, func(t *testing.T) {
			if len(fixture.sourceHealth) == 0 {
				t.Fatal("source health fixture must include source.Manager health input")
			}

			summary, err := projectSourceSummary(fixture.sourceHealth)
			if err != nil {
				t.Fatalf("project source summary fixture: %v", err)
			}
			if summary != fixture.wantSourceSummary {
				t.Fatalf("expected sourceSummary=%q, got %q", fixture.wantSourceSummary, summary)
			}

			status, err := operator.ProjectStatusSnapshot(operator.StatusProjectionInput{
				RuntimeState:  trustedRuntimeStateFixture(),
				SourceSummary: summary,
			})
			if err != nil {
				t.Fatalf("project status snapshot fixture: %v", err)
			}
			if status.SourceSummary != fixture.wantSourceSummary {
				t.Fatalf("expected persisted sourceSummary=%q, got %q", fixture.wantSourceSummary, status.SourceSummary)
			}
			if status.RuntimeStatus != fixture.wantRuntimeStatus {
				t.Fatalf("expected runtimeStatus=%q, got %q", fixture.wantRuntimeStatus, status.RuntimeStatus)
			}
			if status.CloudConnection != "trusted" {
				t.Fatalf("source-local health must not change cloudConnection, got %q", status.CloudConnection)
			}
		})
	}
}

func TestRuntimeStatusPersistsDegradedOrFailedSourceWithoutCloudLifecycleChange(t *testing.T) {
	tests := []struct {
		name              string
		severity          source.FaultSeverity
		wantSourceSummary string
	}{
		{
			name:              "warning persists degraded source",
			severity:          source.SeverityWarning,
			wantSourceSummary: "degraded",
		},
		{
			name:              "error persists failed source",
			severity:          source.SeverityError,
			wantSourceSummary: "failed",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			stateDir := t.TempDir()
			cfg := runtimeConfigFixture(stateDir)
			writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()

			process, err := NewWithSourceFactoriesForTest(ctx, cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
			if err != nil {
				t.Fatalf("construct runtime process: %v", err)
			}
			defer process.Sources.ApplyDefinitions(nil)

			if err := process.Runner.ActivateTrustedSession(cfg.Runtime.EdgeID, "persistent-secret-fixture-valid"); err != nil {
				t.Fatalf("activate trusted session: %v", err)
			}
			cloudLifecycle := process.Runner.StateSnapshot()

			control, err := process.Sources.MockControl("mock-source-1")
			if err != nil {
				t.Fatalf("get mock source control: %v", err)
			}
			if err := control.EmitFault(source.Fault{
				Severity: tc.severity,
				Code:     "modbus_read_failed",
				Message:  "equipment unavailable",
				TS:       sourceHealthProjectionFaultTS,
			}); err != nil {
				t.Fatalf("emit source fault: %v", err)
			}

			status := waitForStatusSummary(t, stateDir, tc.wantSourceSummary, "degraded")
			if status.SourceSummary != tc.wantSourceSummary {
				t.Fatalf("expected sourceSummary=%q, got %q", tc.wantSourceSummary, status.SourceSummary)
			}
			if status.RuntimeStatus != "degraded" {
				t.Fatalf("expected runtimeStatus=degraded, got %q", status.RuntimeStatus)
			}
			if status.CloudConnection != "trusted" || status.AuthSummary != "ok" {
				t.Fatalf("source fault must keep trusted Cloud status, got %+v", status)
			}
			assertCloudLifecycleUnchanged(t, cloudLifecycle, process.Runner.StateSnapshot())
		})
	}
}

func TestRuntimeStatusReturnsToHealthyAfterAcceptedSourceReadingWithoutCloudLifecycleChange(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	process, err := NewWithSourceFactoriesForTest(ctx, cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}
	defer process.Sources.ApplyDefinitions(nil)

	if err := process.Runner.ActivateTrustedSession(cfg.Runtime.EdgeID, "persistent-secret-fixture-valid"); err != nil {
		t.Fatalf("activate trusted session: %v", err)
	}
	cloudLifecycle := process.Runner.StateSnapshot()

	control, err := process.Sources.MockControl("mock-source-1")
	if err != nil {
		t.Fatalf("get mock source control: %v", err)
	}
	if err := control.EmitFault(source.Fault{
		Severity: source.SeverityError,
		Code:     "modbus_read_failed",
		Message:  "equipment unavailable",
		TS:       sourceHealthProjectionFaultTS,
	}); err != nil {
		t.Fatalf("emit source fault: %v", err)
	}

	degraded := waitForStatusSummary(t, stateDir, "failed", "degraded")
	if degraded.SourceSummary != "failed" || degraded.RuntimeStatus != "degraded" {
		t.Fatalf("expected persisted failed/degraded status before recovery, got %+v", degraded)
	}

	if err := control.EmitReading(source.RawReading{
		DeviceID: "pump-01",
		Metric:   "pressure",
		Value:    42.5,
		TS:       sourceHealthProjectionReadingTS,
	}); err != nil {
		t.Fatalf("emit recovered source reading: %v", err)
	}
	if health := process.Sources.HealthSnapshot()["mock-source-1"]; health.State != source.SourceHealthRunning {
		t.Fatalf("expected accepted reading to recover source health, got %+v", health)
	}

	recovered := waitForStatusSummary(t, stateDir, "healthy", "trusted")
	if recovered.SourceSummary != "healthy" || recovered.RuntimeStatus != "trusted" {
		t.Fatalf("expected healthy/trusted status after accepted reading, got %+v", recovered)
	}
	if recovered.CloudConnection != "trusted" || recovered.AuthSummary != "ok" {
		t.Fatalf("source recovery must keep trusted Cloud status, got %+v", recovered)
	}
	assertCloudLifecycleUnchanged(t, cloudLifecycle, process.Runner.StateSnapshot())
}

func TestRuntimeStatusPersistenceFailureDoesNotBlockReadingDispatch(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	cfg.Batch.MaxReadings = 1
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	process, err := NewWithSourceFactoriesForTest(ctx, cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}
	defer process.Sources.ApplyDefinitions(nil)

	runDone := make(chan error, 1)
	go func() {
		runDone <- process.Runner.Run(ctx)
	}()
	waitForRuntimeSessionState(t, process.Runner, state.SessionStateTrusted, time.Second)

	proofReadings, err := process.ReadingDispatcher.AddConsumer("status-failure-dispatch-proof", 4)
	if err != nil {
		t.Fatalf("add reading dispatch proof consumer: %v", err)
	}
	if err := process.Runner.BindRuntimeStateStore(failingRuntimeStateSaver{}); err != nil {
		t.Fatalf("bind failing runtime state saver: %v", err)
	}

	control, err := process.Sources.MockControl("mock-source-1")
	if err != nil {
		t.Fatalf("get mock source control: %v", err)
	}
	if err := control.EmitFault(source.Fault{
		Severity: source.SeverityError,
		Code:     "modbus_read_failed",
		Message:  "equipment unavailable",
		TS:       sourceHealthProjectionFaultTS,
	}); err != nil {
		t.Fatalf("emit source fault: %v", err)
	}

	select {
	case err := <-runDone:
		if err == nil || !strings.Contains(err.Error(), "refresh runtime status after source fault") {
			t.Fatalf("expected runtime to observe status refresh persistence failure, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("runtime did not observe status refresh persistence failure")
	}

	emitDone := make(chan error, 1)
	go func() {
		for sequence := int64(1); sequence <= 3; sequence++ {
			if err := control.EmitReading(source.RawReading{
				DeviceID: "pump-01",
				Metric:   "pressure",
				Value:    float64(sequence),
				TS:       sourceHealthProjectionReadingTS + sequence,
			}); err != nil {
				emitDone <- err
				return
			}
		}
		emitDone <- nil
	}()

	for sequence := int64(1); sequence <= 3; sequence++ {
		select {
		case reading := <-proofReadings:
			if reading.TS != sourceHealthProjectionReadingTS+sequence {
				t.Fatalf("unexpected reading after status persistence failure: %+v", reading)
			}
		case <-time.After(time.Second):
			t.Fatal("runtime status persistence failure blocked reading dispatch")
		}
	}

	select {
	case err := <-emitDone:
		if err != nil {
			t.Fatalf("emit readings after status persistence failure: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("source reading publication blocked after status persistence failure")
	}
}

func waitForStatusSummary(t *testing.T, stateDir string, sourceSummary string, runtimeStatus string) state.StatusSnapshot {
	t.Helper()

	store := state.NewStatusStore(stateDir)
	time.Sleep(25 * time.Millisecond)
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		snapshot, exists, err := store.Load()
		if err != nil {
			t.Fatalf("load status snapshot: %v", err)
		}
		if exists && snapshot.SourceSummary == sourceSummary && snapshot.RuntimeStatus == runtimeStatus {
			return snapshot
		}
		time.Sleep(10 * time.Millisecond)
	}

	snapshot, _, err := store.Load()
	if err != nil {
		t.Fatalf("load final status snapshot: %v", err)
	}
	t.Fatalf(
		"timeout waiting for sourceSummary=%q runtimeStatus=%q, got %+v",
		sourceSummary,
		runtimeStatus,
		snapshot,
	)
	return state.StatusSnapshot{}
}

func assertCloudLifecycleUnchanged(t *testing.T, before runtime.SessionStateSnapshot, after runtime.SessionStateSnapshot) {
	t.Helper()

	if !reflect.DeepEqual(after, before) {
		t.Fatalf("source health projection changed runtime, credential, or Cloud lifecycle state: before=%+v after=%+v", before, after)
	}
}


func mockSourceFactories() source.FactoryRegistry {
	return source.FactoryRegistry{
		mockadapter.Kind: func() (source.Adapter, error) {
			return mockadapter.New(), nil
		},
	}
}

func writeCredentialCommandRuntimeConfig(t *testing.T, stateDir string, edgeID string) string {
	t.Helper()

	configPath := filepath.Join(t.TempDir(), "edge-runtime.yaml")
	payload := `runtime:
  edgeId: "` + edgeID + `"
  stateDir: "` + filepath.ToSlash(stateDir) + `"
cloud:
  url: "http://127.0.0.1:8080"
  connectTimeoutMs: 1000
  reconnect:
    baseDelayMs: 100
    maxDelayMs: 1000
    maxAttempts: 1
sources:
  - sourceId: "mock-source-1"
    adapterKind: "mock"
    enabled: true
    pollIntervalMs: 1000
    connection:
      port: "COM1"
    devices:
      - deviceId: "pump-01"
        address:
          slaveId: 1
        metrics:
          - metric: "pressure"
            valueType: "number"
            mapping:
              address: 1
              registerType: "holding"
`
	if err := os.WriteFile(configPath, []byte(payload), 0o600); err != nil {
		t.Fatalf("write runtime config for credential command: %v", err)
	}
	return configPath
}

func runtimeConfigFixture(stateDir string) config.Config {
	return config.Config{
		Runtime: config.RuntimeConfig{
			EdgeID:   "507f1f77bcf86cd799439011",
			StateDir: stateDir,
		},
		Cloud: config.CloudConfig{
			URL:              "http://127.0.0.1:4000",
			Namespace:        "/edge",
			ConnectTimeoutMs: 1000,
			Reconnect: config.ReconnectConfig{
				BaseDelayMs: 1000,
				MaxDelayMs:  30000,
				MaxAttempts: 0,
			},
		},
		Batch: config.BatchConfig{
			IntervalMs:  1000,
			MaxReadings: 100,
		},
		Logging: config.LoggingConfig{
			Level: "info",
		},
		Sources: []config.PollingSourceDefinition{
			{
				SourceID:       "mock-source-1",
				AdapterKind:    "mock",
				Enabled:        true,
				PollIntervalMs: 1000,
				Connection: map[string]any{
					"port": "COM1",
				},
				Devices: []config.LocalDeviceDefinition{
					{
						DeviceID: "pump-01",
						Address: map[string]any{
							"slaveId": 1,
						},
						Metrics: []config.MetricDefinition{
							{
								Metric:    "pressure",
								ValueType: "number",
								Mapping: map[string]any{
									"register": 40001,
								},
							},
						},
					},
				},
			},
		},
	}
}

const (
	sourceHealthProjectionHealthyID  = "source-status-healthy"
	sourceHealthProjectionDegradedID = "source-status-degraded"
	sourceHealthProjectionFailedID   = "source-status-failed"
	sourceHealthProjectionReadingTS  = int64(1715000000100)
	sourceHealthProjectionFaultTS    = int64(1715000000200)
)

type sourceHealthToOperatorSummaryFixture struct {
	name              string
	sourceHealth      map[string]source.SourceHealthSnapshot
	wantSourceSummary string
	wantRuntimeStatus string
}

func sourceHealthToOperatorSummaryFixtures() []sourceHealthToOperatorSummaryFixture {
	return []sourceHealthToOperatorSummaryFixture{
		{
			name: "healthy source keeps trusted runtime status",
			sourceHealth: map[string]source.SourceHealthSnapshot{
				sourceHealthProjectionHealthyID: sourceHealthSnapshotFixture(sourceHealthProjectionHealthyID, source.SourceHealthRunning),
			},
			wantSourceSummary: "healthy",
			wantRuntimeStatus: "trusted",
		},
		{
			name: "degraded source degrades trusted runtime status",
			sourceHealth: map[string]source.SourceHealthSnapshot{
				sourceHealthProjectionDegradedID: sourceHealthSnapshotFixture(sourceHealthProjectionDegradedID, source.SourceHealthDegraded),
			},
			wantSourceSummary: "degraded",
			wantRuntimeStatus: "degraded",
		},
		{
			name: "failed source fails source summary without cloud trust loss",
			sourceHealth: map[string]source.SourceHealthSnapshot{
				sourceHealthProjectionHealthyID: sourceHealthSnapshotFixture(sourceHealthProjectionHealthyID, source.SourceHealthRunning),
				sourceHealthProjectionFailedID:  sourceHealthSnapshotFixture(sourceHealthProjectionFailedID, source.SourceHealthFailed),
			},
			wantSourceSummary: "failed",
			wantRuntimeStatus: "degraded",
		},
	}
}

func sourceHealthSnapshotFixture(sourceID string, health source.SourceHealthState) source.SourceHealthSnapshot {
	snapshot := source.SourceHealthSnapshot{
		SourceID:      sourceID,
		State:         health,
		LastReadingAt: sourceHealthProjectionReadingTS,
	}
	if health == source.SourceHealthDegraded || health == source.SourceHealthFailed {
		snapshot.LastFaultCode = "modbus_read_failed"
		snapshot.LastFaultAt = sourceHealthProjectionFaultTS
		snapshot.ConsecutiveFaults = 1
	}
	return snapshot
}

func trustedRuntimeStateFixture() state.RuntimeState {
	credentialVersion := 3
	return state.RuntimeState{
		EdgeID:               "507f1f77bcf86cd799439011",
		CredentialVersion:    &credentialVersion,
		CredentialStatus:     state.CredentialStatusLoaded,
		SessionState:         state.SessionStateTrusted,
		AuthOutcome:          state.AuthOutcomeAccepted,
		RetryEligible:        true,
		SourceConfigRevision: "rev-source-health-fixture",
		UpdatedAt:            time.Date(2026, 5, 6, 10, 0, 0, 0, time.UTC),
	}
}

func writeCredentialFixture(t *testing.T, stateDir string, edgeID string) {
	t.Helper()

	writeCredentialVersionFixture(t, stateDir, edgeID, "persistent-secret-fixture-valid", 3, "register")
}

func writeCredentialVersionFixture(t *testing.T, stateDir string, edgeID string, secret string, version int, sourceName string) {
	t.Helper()

	issuedAt := time.Date(2026, 4, 19, 8, 20, 0, 0, time.UTC)
	credential := state.Credential{
		EdgeID:           edgeID,
		CredentialSecret: secret,
		Version:          version,
		IssuedAt:         issuedAt,
		Source:           sourceName,
		InstalledAt:      issuedAt.Add(5 * time.Minute),
	}
	if err := state.NewCredentialStore(stateDir).Save(credential); err != nil {
		t.Fatalf("write credential fixture: %v", err)
	}
}

func writeSupersededRuntimeStateFixture(t *testing.T, stateDir string, edgeID string, version int) {
	t.Helper()

	now := time.Date(2026, 4, 19, 9, 0, 0, 0, time.UTC)
	if err := state.NewRuntimeStateStore(stateDir).Save(state.RuntimeState{
		EdgeID:               edgeID,
		CredentialVersion:    &version,
		CredentialStatus:     state.CredentialStatusSuperseded,
		SessionState:         state.SessionStateOperatorActionRequired,
		AuthOutcome:          state.AuthOutcomeCredentialRotated,
		RetryEligible:        false,
		SourceConfigRevision: "rev-existing",
		UpdatedAt:            now,
	}); err != nil {
		t.Fatalf("write superseded runtime-state fixture: %v", err)
	}
}

func writeBlockedRuntimeStateFixture(t *testing.T, stateDir string, edgeID string, version int) {
	t.Helper()

	now := time.Date(2026, 4, 19, 9, 0, 0, 0, time.UTC)
	if err := state.NewRuntimeStateStore(stateDir).Save(state.RuntimeState{
		EdgeID:               edgeID,
		CredentialVersion:    &version,
		CredentialStatus:     state.CredentialStatusBlocked,
		SessionState:         state.SessionStateOperatorActionRequired,
		AuthOutcome:          state.AuthOutcomeBlocked,
		RetryEligible:        false,
		SourceConfigRevision: "rev-existing",
		UpdatedAt:            now,
	}); err != nil {
		t.Fatalf("write blocked runtime-state fixture: %v", err)
	}
}

// ---------------------------------------------------------------------------
// T012: Happy path runtime proof helpers
// ---------------------------------------------------------------------------

// commandCallRecord stores the arguments received by a single ExecuteCommand call.
type commandCallRecord struct {
	DeviceID string
	Command  string
	Value    any
}

// commandCapableTestAdapter implements source.Adapter and source.CommandCapable.
// It records every ExecuteCommand call and applies fail-fast validation:
// if the incoming request does not match the expected pump-01/set_bool/true
// arguments it returns a failed result so that the proof cannot pass on
// a mis-routed or mis-parsed command.
type commandCapableTestAdapter struct {
	mu    sync.Mutex
	calls []commandCallRecord
}

func (a *commandCapableTestAdapter) ApplyDefinition(_ source.Definition, _ source.Sink) error {
	return nil
}

func (a *commandCapableTestAdapter) Close() error { return nil }

func (a *commandCapableTestAdapter) ExecuteCommand(_ context.Context, req source.CommandRequest) (source.CommandResult, error) {
	a.mu.Lock()
	a.calls = append(a.calls, commandCallRecord{
		DeviceID: req.DeviceID,
		Command:  req.Command,
		Value:    req.Value,
	})
	a.mu.Unlock()

	// Fail-fast: return failed for any mis-routed or mis-parsed input so the
	// proof cannot pass on a wrong deviceId, commandType, or payload.value.
	if req.DeviceID != "pump-01" || req.Command != "set_bool" || req.Value != true {
		return source.CommandResult{
			DeviceID: req.DeviceID,
			Command:  req.Command,
			Status:   source.CommandStatusFailed,
			Reason:   "unexpected command arguments in T012 proof adapter",
		}, nil
	}

	return source.CommandResult{
		DeviceID: req.DeviceID,
		Command:  req.Command,
		Status:   source.CommandStatusConfirmed,
	}, nil
}

func (a *commandCapableTestAdapter) Calls() []commandCallRecord {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]commandCallRecord, len(a.calls))
	copy(out, a.calls)
	return out
}

// signalingTransport extends fakeTransport with a channel that receives a copy
// of every successfully emitted event so tests can synchronize without sleeps.
type signalingTransport struct {
	fakeTransport
	resultCh chan emittedEvent
	onEmit   func(event string, payload any)
}

type emittedEvent struct {
	Event   string
	Payload any
}

func newSignalingTransport() *signalingTransport {
	return &signalingTransport{resultCh: make(chan emittedEvent, 8)}
}

func (t *signalingTransport) Emit(event string, payload any) error {
	if err := t.fakeTransport.Emit(event, payload); err != nil {
		return err
	}
	if t.onEmit != nil {
		t.onEmit(event, payload)
	}
	select {
	case t.resultCh <- emittedEvent{Event: event, Payload: payload}:
	default:
	}
	return nil
}

// newCommandCapableSetup constructs a shared commandCapableTestAdapter and the
// source.FactoryRegistry that produces it. The adapter pointer is returned so
// the test can inspect recorded calls after the proof completes.
func newCommandCapableSetup() (*commandCapableTestAdapter, source.FactoryRegistry) {
	adapter := &commandCapableTestAdapter{}
	factories := source.FactoryRegistry{
		"mock-cmd": func() (source.Adapter, error) {
			return adapter, nil
		},
	}
	return adapter, factories
}

// commandCapableRuntimeConfig returns a Config whose single source exposes
// device "pump-01" with a set_bool command, allowing source.Manager to route
// execute_command through the commandCapableTestAdapter via the registered
// deviceId + commandType mapping.
func commandCapableRuntimeConfig(stateDir string) config.Config {
	return config.Config{
		Runtime: config.RuntimeConfig{
			EdgeID:   "507f1f77bcf86cd799439011",
			StateDir: stateDir,
		},
		Cloud: config.CloudConfig{
			URL:              "http://127.0.0.1:4000",
			Namespace:        "/edge",
			ConnectTimeoutMs: 1000,
			Reconnect: config.ReconnectConfig{
				BaseDelayMs: 1000,
				MaxDelayMs:  30000,
				MaxAttempts: 0,
			},
		},
		Batch: config.BatchConfig{
			IntervalMs:  1000,
			MaxReadings: 100,
		},
		Logging: config.LoggingConfig{
			Level: "info",
		},
		Sources: []config.PollingSourceDefinition{
			{
				SourceID:       "mock-cmd-source",
				AdapterKind:    "mock-cmd",
				Enabled:        true,
				PollIntervalMs: 1000,
				Connection:     map[string]any{"port": "COM1"},
				Devices: []config.LocalDeviceDefinition{
					{
						DeviceID: "pump-01",
						Address:  map[string]any{"slaveId": 1},
						Metrics: []config.MetricDefinition{
							{Metric: "status", ValueType: "boolean"},
						},
						Commands: []config.CommandDefinition{
							{Command: "set_bool", ReportedMetric: "status"},
						},
					},
				},
			},
		},
	}
}

// TestExecuteCommandHappyPath_EmitsConfirmedResult is the T012 happy path proof.
//
// It proves the complete runtime-owned execution chain:
//
//	execute_command (fake transport) →
//	  SocketIOClient handler →
//	  Runner.Run dispatch →
//	  CommandBridge →
//	  sourceManagerExecutor →
//	  source.Manager.ExecuteCommand (deviceId+commandType mapping) →
//	  commandCapableTestAdapter.ExecuteCommand →
//	  command_result (Cloud contract shape)
//
// Assertions:
//   - adapter called exactly once with DeviceID "pump-01", Command "set_bool", Value true
//   - event name is "command_result"
//   - status: "confirmed"
//   - requestId echoed
//   - edgeId matches config
//   - completedAt parses as RFC3339
//   - "failureReason" key absent in raw JSON map (Cloud contract shape)
func TestExecuteCommandHappyPath_EmitsConfirmedResult(t *testing.T) {
	stateDir := t.TempDir()
	cfg := commandCapableRuntimeConfig(stateDir)
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	adapter, factories := newCommandCapableSetup()
	transport := newSignalingTransport()

	process, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", transport, factories, "mock-token", true)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- process.Runner.Run(ctx)
	}()

	// Wait until transport is connected: Runner.Run calls client.Connect which
	// sets fakeTransport.connected = true before entering the inner select loop.
	deadline := time.Now().Add(2 * time.Second)
	for !transport.connected {
		if time.Now().After(deadline) {
			t.Fatal("timeout waiting for transport to connect")
		}
		time.Sleep(5 * time.Millisecond)
	}

	const testRequestID = "req-happy-001"
	transport.InjectExecuteCommand(map[string]any{
		"requestId":   testRequestID,
		"edgeId":      cfg.Runtime.EdgeID,
		"deviceId":    "pump-01",
		"commandType": "set_bool",
		"payload":     map[string]any{"value": true},
	})

	emitted := waitForEmittedEvent(t, transport.resultCh, "command_result", 3*time.Second)

	// --- assert event name ---
	if emitted.Event != "command_result" {
		t.Fatalf("expected event %q, got %q", "command_result", emitted.Event)
	}

	// --- assert source manager path: adapter called exactly once with correct args ---
	calls := adapter.Calls()
	if len(calls) != 1 {
		t.Errorf("expected adapter.ExecuteCommand called exactly once, got %d", len(calls))
	} else {
		c := calls[0]
		if c.DeviceID != "pump-01" {
			t.Errorf("expected DeviceID %q reaching adapter, got %q", "pump-01", c.DeviceID)
		}
		if c.Command != "set_bool" {
			t.Errorf("expected Command %q reaching adapter, got %q", "set_bool", c.Command)
		}
		if c.Value != true {
			t.Errorf("expected Value true reaching adapter, got %v", c.Value)
		}
	}

	// --- assert Cloud contract shape: marshal to map to check key presence ---
	raw, marshalErr := json.Marshal(emitted.Payload)
	if marshalErr != nil {
		t.Fatalf("marshal command_result payload: %v", marshalErr)
	}

	// Check failureReason key absence at the JSON map level (not Go zero-value).
	var payloadMap map[string]any
	if err := json.Unmarshal(raw, &payloadMap); err != nil {
		t.Fatalf("unmarshal command_result to map: %v", err)
	}
	if _, exists := payloadMap["failureReason"]; exists {
		t.Errorf("expected failureReason key to be omitted for confirmed, got %v", payloadMap["failureReason"])
	}

	// Decode into typed struct for remaining field assertions.
	var result cloud.CommandResult
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatalf("unmarshal command_result to struct: %v", err)
	}

	if result.Status != cloud.CommandStatusConfirmed {
		t.Errorf("expected status %q, got %q", cloud.CommandStatusConfirmed, result.Status)
	}
	if result.RequestID != testRequestID {
		t.Errorf("expected requestId %q, got %q", testRequestID, result.RequestID)
	}
	if result.EdgeID != cfg.Runtime.EdgeID {
		t.Errorf("expected edgeId %q, got %q", cfg.Runtime.EdgeID, result.EdgeID)
	}
	if _, parseErr := time.Parse(time.RFC3339, result.CompletedAt); parseErr != nil {
		t.Errorf("expected completedAt to be RFC3339, got %q: %v", result.CompletedAt, parseErr)
	}

	cancel()
	select {
	case <-runDone:
	case <-time.After(2 * time.Second):
		t.Error("Runner.Run did not exit after context cancellation")
	}
}

// ---------------------------------------------------------------------------
// T013: Negative runtime proof
// ---------------------------------------------------------------------------

type hangingCommandAdapter struct {
	mu      sync.Mutex
	calls   int
	blockCh chan struct{}
}

func (a *hangingCommandAdapter) ApplyDefinition(_ source.Definition, _ source.Sink) error { return nil }
func (a *hangingCommandAdapter) Close() error                                             { return nil }
func (a *hangingCommandAdapter) ExecuteCommand(ctx context.Context, req source.CommandRequest) (source.CommandResult, error) {
	a.mu.Lock()
	a.calls++
	a.mu.Unlock()

	select {
	case <-ctx.Done():
		return source.CommandResult{}, ctx.Err()
	case <-a.blockCh:
		return source.CommandResult{
			DeviceID: req.DeviceID,
			Command:  req.Command,
			Status:   source.CommandStatusFailed,
			Reason:   "unblocked as failed",
		}, nil
	}
}

func TestExecuteCommand_TimeoutAndDuplicateSuppression(t *testing.T) {
	stateDir := t.TempDir()
	cfg := commandCapableRuntimeConfig(stateDir)
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	adapter := &hangingCommandAdapter{blockCh: make(chan struct{})}
	factories := source.FactoryRegistry{
		"mock-cmd": func() (source.Adapter, error) {
			return adapter, nil
		},
	}
	transport := newSignalingTransport()

	// Short bridge timeout override (50ms)
	shortTimeout := 50 * time.Millisecond
	process, err := NewWithSourceFactoriesForTest(
		context.Background(),
		cfg,
		"",
		"",
		transport,
		factories,
		"mock-token", true,
		runtime.WithCommandBridgeTimeout(shortTimeout),
	)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- process.Runner.Run(ctx)
	}()

	deadline := time.Now().Add(2 * time.Second)
	for !transport.connected {
		if time.Now().After(deadline) {
			t.Fatal("timeout waiting for transport to connect")
		}
		time.Sleep(5 * time.Millisecond)
	}

	const testRequestID = "req-neg-001"
	payload := map[string]any{
		"requestId":   testRequestID,
		"edgeId":      cfg.Runtime.EdgeID,
		"deviceId":    "pump-01",
		"commandType": "set_bool",
		"payload":     map[string]any{"value": true},
	}

	// Inject duplicate events to prove at-most-once behavior
	transport.InjectExecuteCommand(payload)
	transport.InjectExecuteCommand(payload)
	transport.InjectExecuteCommand(payload)

	emitted := waitForEmittedEvent(t, transport.resultCh, "command_result", 1*time.Second)

	// Ensure duplicate suppression means we only get one result
	assertNoEmittedEvent(t, transport.resultCh, "command_result", 100*time.Millisecond)

	// Assert Cloud contract shape for timeout
	raw, _ := json.Marshal(emitted.Payload)
	var result cloud.CommandResult
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatalf("unmarshal command_result to struct: %v", err)
	}

	if result.Status != cloud.CommandStatusTimeout {
		t.Errorf("expected status %q, got %q", cloud.CommandStatusTimeout, result.Status)
	}
	if result.FailureReason == "" || result.FailureReason != cloud.CommandFailureReasonEdgeTimeout {
		t.Errorf("expected failureReason %q, got %q", cloud.CommandFailureReasonEdgeTimeout, result.FailureReason)
	}
	if result.RequestID != testRequestID {
		t.Errorf("expected requestId %q, got %q", testRequestID, result.RequestID)
	}

	// Now check adapter calls to verify duplicate suppression at the executor boundary
	adapter.mu.Lock()
	calls := adapter.calls
	adapter.mu.Unlock()
	if calls != 1 {
		t.Errorf("expected duplicate suppression to pass exactly 1 call to adapter, got %d", calls)
	}

	cancel()
	<-runDone
}

// ---------------------------------------------------------------------------
// T018: Mismatched EdgeID validation
// ---------------------------------------------------------------------------

func TestExecuteCommand_MismatchedEdgeIDEmitFailed(t *testing.T) {
	stateDir := t.TempDir()
	cfg := commandCapableRuntimeConfig(stateDir)
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	adapter := &hangingCommandAdapter{blockCh: make(chan struct{})}
	factories := source.FactoryRegistry{
		"mock-cmd": func() (source.Adapter, error) {
			return adapter, nil
		},
	}
	transport := newSignalingTransport()

	process, err := NewWithSourceFactoriesForTest(
		context.Background(),
		cfg,
		"",
		"",
		transport,
		factories,
		"mock-token", true,
	)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- process.Runner.Run(ctx)
	}()

	deadline := time.Now().Add(2 * time.Second)
	for !transport.connected {
		if time.Now().After(deadline) {
			t.Fatal("timeout waiting for transport to connect")
		}
		time.Sleep(5 * time.Millisecond)
	}

	const testRequestID = "req-edge-mismatch-001"
	payload := map[string]any{
		"requestId":   testRequestID,
		"edgeId":      "wrong-edge-id",
		"deviceId":    "pump-01",
		"commandType": "set_bool",
		"payload":     map[string]any{"value": true},
	}

	transport.InjectExecuteCommand(payload)
	transport.InjectExecuteCommand(payload)

	emitted := waitForEmittedEvent(t, transport.resultCh, "command_result", 1*time.Second)

	assertNoEmittedEvent(t, transport.resultCh, "command_result", 100*time.Millisecond)

	raw, _ := json.Marshal(emitted.Payload)
	var result cloud.CommandResult
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatalf("unmarshal command_result to struct: %v", err)
	}

	if result.Status != cloud.CommandStatusFailed {
		t.Errorf("expected status %q, got %q", cloud.CommandStatusFailed, result.Status)
	}
	if result.FailureReason != cloud.CommandFailureReasonEdgeFailed {
		t.Errorf("expected failureReason %q, got %q", cloud.CommandFailureReasonEdgeFailed, result.FailureReason)
	}
	if result.EdgeID != cfg.Runtime.EdgeID {
		t.Errorf("expected edgeId in response to be configured edgeId %q, got %q", cfg.Runtime.EdgeID, result.EdgeID)
	}

	adapter.mu.Lock()
	calls := adapter.calls
	adapter.mu.Unlock()
	if calls != 0 {
		t.Errorf("expected executor not to be called, got %d calls", calls)
	}

	cancel()
	<-runDone
}

func TestRuntimeStartup_EmitsCapabilitiesCatalogAfterConnect(t *testing.T) {
	stateDir := t.TempDir()
	cfg := commandCapableRuntimeConfig(stateDir)
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	_, factories := newCommandCapableSetup()
	transport := newSignalingTransport()

	process, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", transport, factories, "mock-token", true)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}
	catalogEmitState := make(chan runtime.SessionStateSnapshot, 1)
	transport.onEmit = func(event string, payload any) {
		if event != string(cloud.EdgeEventCapabilitiesCatalog) {
			return
		}
		select {
		case catalogEmitState <- process.Runner.StateSnapshot():
		default:
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- process.Runner.Run(ctx)
	}()

	emitted := waitForEmittedEvent(t, transport.resultCh, string(cloud.EdgeEventCapabilitiesCatalog), 3*time.Second)
	if !transport.connected {
		t.Fatal("expected capabilities catalog to be emitted after transport connect")
	}
	var snapshotAtEmit runtime.SessionStateSnapshot
	select {
	case snapshotAtEmit = <-catalogEmitState:
	default:
		t.Fatal("expected capabilities catalog emit to capture runtime state")
	}
	if snapshotAtEmit.Trusted || snapshotAtEmit.Connected || snapshotAtEmit.SessionEpoch != 0 {
		t.Fatalf("expected catalog emit before trusted telemetry state resumes, got %+v", snapshotAtEmit)
	}

	catalog, ok := emitted.Payload.(cloud.EdgeCapabilitiesCatalog)
	if !ok {
		t.Fatalf("expected EdgeCapabilitiesCatalog payload, got %T", emitted.Payload)
	}
	if catalog.EdgeServerID != cfg.Runtime.EdgeID {
		t.Fatalf("expected edgeServerId %q, got %q", cfg.Runtime.EdgeID, catalog.EdgeServerID)
	}
	if len(catalog.Telemetry) != 1 {
		t.Fatalf("expected one telemetry metric, got %+v", catalog.Telemetry)
	}
	metric := catalog.Telemetry[0]
	if metric.DeviceID != "pump-01" || metric.Metric != "status" || metric.ValueType != cloud.CatalogValueTypeBoolean {
		t.Fatalf("unexpected telemetry metric: %+v", metric)
	}
	if len(catalog.Commands) != 1 {
		t.Fatalf("expected one command capability, got %+v", catalog.Commands)
	}
	command := catalog.Commands[0]
	if command.DeviceID != "pump-01" ||
		command.CommandType != cloud.CommandTypeSetBool ||
		command.ValueType != cloud.CatalogValueTypeBoolean ||
		command.ReportedMetric != "status" {
		t.Fatalf("unexpected command capability: %+v", command)
	}

	assertNoEmittedEvent(t, transport.resultCh, string(cloud.EdgeEventCapabilitiesCatalog), 100*time.Millisecond)

	cancel()
	select {
	case <-runDone:
	case <-time.After(2 * time.Second):
		t.Error("Runner.Run did not exit after context cancellation")
	}
}

func TestProcessWiresConfiguredAlarmsThroughTrustedRuntimePath(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	enabled := true
	trigger := 30.0
	clear := 28.0
	cfg.Alarms = []config.AlarmRuleDefinition{
		{
			RuleID:           "pressure_high_warning",
			Enabled:          &enabled,
			SourceID:         "mock-source-1",
			DeviceID:         "pump-01",
			Metric:           "pressure",
			ConditionType:    "high",
			TriggerThreshold: &trigger,
			ClearThreshold:   &clear,
			Severity:         "warning",
			Label:            "High pressure",
		},
	}

	transport := newSignalingTransport()
	process, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", transport, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}
	if process.AlarmDetector == nil {
		t.Fatal("expected configured alarms to bind an alarm detector")
	}

	control, err := process.Sources.MockControl("mock-source-1")
	if err != nil {
		t.Fatalf("get mock source control: %v", err)
	}

	if err := control.EmitReading(source.RawReading{DeviceID: "pump-01", Metric: "pressure", Value: 30.0, TS: 1000}); err != nil {
		t.Fatalf("emit pre-trust alarm reading: %v", err)
	}
	assertNoEmittedEvent(t, transport.resultCh, string(cloud.EdgeEventAlarmEvent), 100*time.Millisecond)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- process.Runner.Run(ctx)
	}()
	waitForTrustedRuntimeState(t, process.Runner, 2*time.Second)

	if err := control.EmitReading(source.RawReading{DeviceID: "pump-01", Metric: "pressure", Value: 30.0, TS: 1001}); err != nil {
		t.Fatalf("emit active alarm reading: %v", err)
	}
	active := waitForEmittedEvent(t, transport.resultCh, string(cloud.EdgeEventAlarmEvent), 2*time.Second)
	activePayload, ok := active.Payload.(cloud.AlarmPayload)
	if !ok {
		t.Fatalf("expected alarm payload, got %T", active.Payload)
	}
	if activePayload.EventType != cloud.AlarmEventTypeActive {
		t.Fatalf("expected active alarm event, got %+v", activePayload)
	}
	if activePayload.EdgeID != cfg.Runtime.EdgeID ||
		activePayload.SourceID != "mock-source-1" ||
		activePayload.DeviceID != "pump-01" ||
		activePayload.Metric != "pressure" ||
		activePayload.Value != 30.0 ||
		activePayload.TS != 1001 {
		t.Fatalf("unexpected active alarm payload identity/value: %+v", activePayload)
	}
	if activePayload.Rule.RuleID != "pressure_high_warning" ||
		activePayload.Rule.RuleRevision == "" ||
		activePayload.Rule.Severity != cloud.AlarmSeverityWarning ||
		activePayload.Rule.TriggerThreshold == nil ||
		*activePayload.Rule.TriggerThreshold != trigger ||
		activePayload.Rule.ClearThreshold == nil ||
		*activePayload.Rule.ClearThreshold != clear {
		t.Fatalf("unexpected active alarm rule snapshot: %+v", activePayload.Rule)
	}

	if err := control.EmitReading(source.RawReading{DeviceID: "pump-01", Metric: "pressure", Value: 31.0, TS: 1002}); err != nil {
		t.Fatalf("emit duplicate-active alarm reading: %v", err)
	}
	assertNoEmittedEvent(t, transport.resultCh, string(cloud.EdgeEventAlarmEvent), 100*time.Millisecond)

	if err := control.EmitReading(source.RawReading{DeviceID: "pump-01", Metric: "pressure", Value: 28.0, TS: 1003}); err != nil {
		t.Fatalf("emit clear alarm reading: %v", err)
	}
	clearEvent := waitForEmittedEvent(t, transport.resultCh, string(cloud.EdgeEventAlarmEvent), 2*time.Second)
	clearPayload, ok := clearEvent.Payload.(cloud.AlarmPayload)
	if !ok {
		t.Fatalf("expected clear alarm payload, got %T", clearEvent.Payload)
	}
	if clearPayload.EventType != cloud.AlarmEventTypeClear ||
		clearPayload.Rule.RuleID != activePayload.Rule.RuleID ||
		clearPayload.Rule.RuleRevision != activePayload.Rule.RuleRevision {
		t.Fatalf("unexpected clear alarm payload: %+v", clearPayload)
	}

	cancel()
	select {
	case err := <-runDone:
		if err != nil {
			t.Fatalf("runner returned error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Runner.Run did not exit after context cancellation")
	}
}

func TestProcessWithoutAlarmsKeepsNoOpAlarmPath(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	process, err := NewWithSourceFactoriesForTest(context.Background(), cfg, "", "", noopTransport{}, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("construct runtime process without alarms: %v", err)
	}
	if process.AlarmDetector != nil {
		t.Fatalf("expected no alarm detector for config without alarms, got %+v", process.AlarmDetector)
	}
}

func waitForTrustedRuntimeState(t *testing.T, runner *runtime.Runner, timeout time.Duration) {
	t.Helper()

	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		snapshot := runner.StateSnapshot()
		if snapshot.Trusted && snapshot.Connected && snapshot.SessionEpoch != 0 {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timeout waiting for trusted runtime state, got %+v", runner.StateSnapshot())
}

func waitForRuntimeSessionState(t *testing.T, runner *runtime.Runner, want state.SessionState, timeout time.Duration) {
	t.Helper()

	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		snapshot := runner.StateSnapshot()
		if snapshot.SessionState == want {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timeout waiting for runtime session state %q, got %+v", want, runner.StateSnapshot())
}

func drainReadings(readings <-chan source.Reading) {
	for {
		select {
		case <-readings:
		default:
			return
		}
	}
}

func waitForEmittedEvent(t *testing.T, ch <-chan emittedEvent, event string, timeout time.Duration) emittedEvent {
	t.Helper()

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	for {
		select {
		case emitted := <-ch:
			if emitted.Event == event {
				return emitted
			}
		case <-timer.C:
			t.Fatalf("timeout waiting for %s event", event)
		}
	}
}

func assertNoEmittedEvent(t *testing.T, ch <-chan emittedEvent, event string, timeout time.Duration) {
	t.Helper()

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	for {
		select {
		case emitted := <-ch:
			if emitted.Event == event {
				t.Fatalf("expected no duplicate %s event, got %+v", event, emitted)
			}
		case <-timer.C:
			return
		}
	}
}

func TestConfigurationValidationEventWiring(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	transport := &fakeTransport{}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	process, err := NewWithSourceFactoriesForTest(ctx, cfg, "", "", transport, mockSourceFactories(), "mock-token", true)
	if err != nil {
		t.Fatalf("construct runtime process: %v", err)
	}
	defer process.Sources.ApplyDefinitions(nil)

	runDone := make(chan error, 1)
	go func() {
		runDone <- process.Runner.Run(ctx)
	}()

	waitForRuntimeSessionState(t, process.Runner, state.SessionStateTrusted, time.Second)

	validConfigYAML := `
runtime:
  edgeId: "` + cfg.Runtime.EdgeID + `"
  stateDir: "` + strings.ReplaceAll(cfg.Runtime.StateDir, "\\", "\\\\") + `"
cloud:
  url: "` + cfg.Cloud.URL + `"
  namespace: "` + cfg.Cloud.Namespace + `"
  connectTimeoutMs: 5000
  reconnect:
    baseDelayMs: 1000
    maxDelayMs: 5000
sources:
  - sourceId: "src-1"
    adapterKind: "mock"
    enabled: true
    pollIntervalMs: 100
    devices:
      - deviceId: "dev-1"
        metrics:
          - metric: "temperature"
            valueType: "number"
`
	transport.InjectConfigValidate(map[string]any{
		"operationId": "op-valid",
		"edgeId":      cfg.Runtime.EdgeID,
		"revision":    "rev-target",
		"payloadYaml": validConfigYAML,
	})

	invalidConfigYAML := validConfigYAML + `
    invalid_field: true
`
	transport.InjectConfigValidate(map[string]any{
		"operationId": "op-invalid",
		"edgeId":      cfg.Runtime.EdgeID,
		"revision":    "rev-target",
		"payloadYaml": invalidConfigYAML,
	})

	var validResult, invalidResult *cloud.EdgeConfigValidateResult
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && (validResult == nil || invalidResult == nil) {
		for _, emitted := range transport.emitted {
			if emitted.Event == string(cloud.EdgeEventConfigValidateResult) {
				res := emitted.Payload.(cloud.EdgeConfigValidateResult)
				if res.OperationID == "op-valid" {
					validResult = &res
				}
				if res.OperationID == "op-invalid" {
					invalidResult = &res
				}
			}
		}
		time.Sleep(10 * time.Millisecond)
	}

	if validResult == nil {
		t.Fatal("timeout waiting for valid config result")
	}
	if !validResult.Success {
		t.Fatalf("expected valid config to succeed, got error: %s", validResult.Error)
	}

	if invalidResult == nil {
		t.Fatal("timeout waiting for invalid config result")
	}
	if invalidResult.Success {
		t.Fatal("expected invalid config to fail")
	}
	if invalidResult.Error == "" {
		t.Fatal("expected invalid config to return an error message")
	}

	cancel()
	<-runDone
}

func TestProcessRunEmitsConfigApplied(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)
	transport := &fakeTransport{}
	factories := mockSourceFactories()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	configRev := "rev-12345"
	process, err := NewWithSourceFactoriesForTest(ctx, cfg, "", configRev, transport, factories, "mock-token", true)
	if err != nil {
		t.Fatalf("new process: %v", err)
	}

	runDone := make(chan struct{})
	go func() {
		_ = process.Runner.Run(ctx)
		close(runDone)
	}()

	time.Sleep(50 * time.Millisecond)

	found := false
	for _, e := range transport.emitted {
		if e.Event == string(cloud.EdgeEventConfigApplied) {
			found = true
			if payload, ok := e.Payload.(cloud.EdgeConfigApplied); ok {
				if payload.Revision != configRev {
					t.Fatalf("expected revision %s, got %s", configRev, payload.Revision)
				}
			}
			break
		}
	}
	if !found {
		t.Fatal("expected edge_config.applied to be emitted on connect")
	}

	cancel()
	<-runDone
}

type shutdownProofAdapter struct {
	closed bool
	mu     sync.Mutex
}

func (a *shutdownProofAdapter) ApplyDefinition(definition source.Definition, sink source.Sink) error {
	return nil
}

func (a *shutdownProofAdapter) Close() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.closed = true
	return nil
}

func (a *shutdownProofAdapter) isClosed() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.closed
}

func TestProcessCleanShutdownOnContextCancellation(t *testing.T) {
	stateDir := t.TempDir()
	cfg := runtimeConfigFixture(stateDir)
	cfg.Sources[0].AdapterKind = "shutdown-proof"
	writeCredentialFixture(t, stateDir, cfg.Runtime.EdgeID)

	transport := &fakeTransport{}
	proofAdapter := &shutdownProofAdapter{}
	factories := source.FactoryRegistry{
		"shutdown-proof": func() (source.Adapter, error) {
			return proofAdapter, nil
		},
	}

	ctx, cancel := context.WithCancel(context.Background())
	process, err := NewWithSourceFactoriesForTest(ctx, cfg, "", "", transport, factories, "mock-token", true)
	if err != nil {
		t.Fatalf("new process: %v", err)
	}

	runDone := make(chan struct{})
	go func() {
		_ = process.Runner.Run(ctx)
		close(runDone)
	}()

	time.Sleep(50 * time.Millisecond)

	if proofAdapter.isClosed() {
		t.Fatal("expected source adapter to be running")
	}
	if !transport.connected {
		t.Fatal("expected transport to be connected")
	}

	cancel()

	select {
	case <-runDone:
	case <-time.After(2 * time.Second):
		t.Fatal("expected runner to exit on context cancellation")
	}

	deadline := time.Now().Add(1 * time.Second)
	for !proofAdapter.isClosed() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !proofAdapter.isClosed() {
		t.Fatal("expected source adapter to be closed on context cancellation")
	}
	if transport.connected {
		t.Fatal("expected transport to be disconnected on context cancellation")
	}
}

type managedProbeTransport struct {
	*signalingTransport
	mu                sync.Mutex
	configStage       func(any)
	validateRegisterN int
	stageRegisterN    int
	recorded          []emittedEvent
}

func newManagedProbeTransport() *managedProbeTransport {
	return &managedProbeTransport{
		signalingTransport: &signalingTransport{resultCh: make(chan emittedEvent, 32)},
	}
}

func (t *managedProbeTransport) Emit(event string, payload any) error {
	if err := t.signalingTransport.Emit(event, payload); err != nil {
		return err
	}
	t.mu.Lock()
	t.recorded = append(t.recorded, emittedEvent{Event: event, Payload: payload})
	t.mu.Unlock()
	return nil
}

func (t *managedProbeTransport) RecordedEvents() []emittedEvent {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]emittedEvent, len(t.recorded))
	copy(out, t.recorded)
	return out
}

func (t *managedProbeTransport) OnConfigValidate(handler func(any)) {
	t.mu.Lock()
	t.validateRegisterN++
	t.mu.Unlock()
	t.signalingTransport.OnConfigValidate(handler)
}

func (t *managedProbeTransport) OnConfigStage(handler func(any)) {
	t.mu.Lock()
	t.stageRegisterN++
	t.configStage = handler
	t.mu.Unlock()
}

func (t *managedProbeTransport) InjectConfigStage(payload any) {
	t.mu.Lock()
	handler := t.configStage
	t.mu.Unlock()
	if handler != nil {
		handler(payload)
	}
}

func (t *managedProbeTransport) ConfigHandlerRegistrations() (validateCount int, stageCount int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.validateRegisterN, t.stageRegisterN
}

func TestNewManagedBindsSupervisorEdgeIDWithoutDiskPersistenceOrConfigHandlers(t *testing.T) {
	workDir := t.TempDir()
	t.Chdir(workDir)

	const (
		supervisorEdgeID = "edge-supervisor-ctx-1"
		configRevision   = "rev-managed-001"
	)

	enabled := true
	trigger := 30.0
	clear := 28.0
	businessCfg := config.BusinessConfig{
		Batch: config.BatchConfig{
			IntervalMs:  50,
			MaxReadings: 10,
		},
		Logging: config.LoggingConfig{
			Level: "info",
		},
		Sources: []config.PollingSourceDefinition{
			{
				SourceID:       "mock-source-1",
				AdapterKind:    "mock",
				Enabled:        true,
				PollIntervalMs: 1000,
				Connection:     map[string]any{"port": "COM1"},
				Devices: []config.LocalDeviceDefinition{
					{
						DeviceID: "pump-02",
						Address:  map[string]any{"slaveId": 2},
						Metrics: []config.MetricDefinition{
							{Metric: "pressure", ValueType: "number"},
						},
					},
				},
			},
			{
				SourceID:       "mock-cmd-source",
				AdapterKind:    "mock-cmd",
				Enabled:        true,
				PollIntervalMs: 1000,
				Connection:     map[string]any{"port": "COM2"},
				Devices: []config.LocalDeviceDefinition{
					{
						DeviceID: "pump-01",
						Address:  map[string]any{"slaveId": 1},
						Metrics: []config.MetricDefinition{
							{Metric: "status", ValueType: "boolean"},
						},
						Commands: []config.CommandDefinition{
							{Command: "set_bool", ReportedMetric: "status"},
						},
					},
				},
			},
		},
		Alarms: []config.AlarmRuleDefinition{
			{
				RuleID:           "pressure_high_warning",
				Enabled:          &enabled,
				SourceID:         "mock-source-1",
				DeviceID:         "pump-02",
				Metric:           "pressure",
				ConditionType:    "high",
				TriggerThreshold: &trigger,
				ClearThreshold:   &clear,
				Severity:         "warning",
				Label:            "High pressure",
			},
		},
	}

	reconnectCfg := config.ReconnectConfig{
		BaseDelayMs: 10,
		MaxDelayMs:  50,
		MaxAttempts: 2,
	}

	cmdAdapter, cmdFactories := newCommandCapableSetup()
	factories := mockSourceFactories()
	for kind, factory := range cmdFactories {
		factories[kind] = factory
	}

	transport := newManagedProbeTransport()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	process, err := NewManagedWithSourceFactoriesForTest(
		ctx,
		supervisorEdgeID,
		businessCfg,
		reconnectCfg,
		configRevision,
		transport,
		factories,
		"managed-session-token",
		true,
	)
	if err != nil {
		t.Fatalf("construct managed runtime process: %v", err)
	}
	defer process.Sources.ApplyDefinitions(nil)

	if process.expectedEdgeID != supervisorEdgeID {
		t.Fatalf("expected process.expectedEdgeID=%q, got %q", supervisorEdgeID, process.expectedEdgeID)
	}
	if got := process.Runner.StateSnapshot().EdgeID; got != supervisorEdgeID {
		t.Fatalf("expected ConfigureRuntimeState EdgeID=%q, got %q", supervisorEdgeID, got)
	}
	if bridge := process.Runner.CurrentCommandBridge(); bridge == nil || bridge.EdgeID() != supervisorEdgeID {
		t.Fatalf("expected CommandBridge EdgeID=%q, got %+v", supervisorEdgeID, bridge)
	}
	if handler := process.Runner.CurrentConfigurationHandler(); handler != nil {
		t.Fatalf("expected managed mode not to bind processConfigHandler, got %T", handler)
	}
	if process.AlarmDetector == nil {
		t.Fatal("expected managed mode with alarm rules to bind AlarmDetector")
	}

	runDone := make(chan error, 1)
	go func() {
		runDone <- process.Runner.Run(ctx)
	}()

	catalogEmitted := waitForEmittedEvent(t, transport.resultCh, string(cloud.EdgeEventCapabilitiesCatalog), 2*time.Second)
	catalog, ok := catalogEmitted.Payload.(cloud.EdgeCapabilitiesCatalog)
	if !ok {
		t.Fatalf("expected EdgeCapabilitiesCatalog payload, got %T", catalogEmitted.Payload)
	}
	if catalog.EdgeServerID != supervisorEdgeID {
		t.Fatalf("expected CapabilitiesCatalog EdgeServerID=%q, got %q", supervisorEdgeID, catalog.EdgeServerID)
	}

	appliedEmitted := waitForEmittedEvent(t, transport.resultCh, string(cloud.EdgeEventConfigApplied), 2*time.Second)
	applied, ok := appliedEmitted.Payload.(cloud.EdgeConfigApplied)
	if !ok {
		t.Fatalf("expected EdgeConfigApplied payload, got %T", appliedEmitted.Payload)
	}
	if applied.EdgeID != supervisorEdgeID || applied.Revision != configRevision {
		t.Fatalf("unexpected EdgeConfigApplied payload: %+v", applied)
	}

	waitForTrustedRuntimeState(t, process.Runner, 2*time.Second)
	if got := process.Runner.StateSnapshot().EdgeID; got != supervisorEdgeID {
		t.Fatalf("expected BootstrapSession trusted EdgeID=%q, got %q", supervisorEdgeID, got)
	}

	validateRegs, stageRegs := transport.ConfigHandlerRegistrations()
	if validateRegs != 0 || stageRegs != 0 {
		t.Fatalf("expected zero config handler registrations in managed mode, got validate=%d stage=%d", validateRegs, stageRegs)
	}

	transport.InjectConfigValidate(map[string]any{
		"operationId": "op-managed-validate",
		"edgeId":      supervisorEdgeID,
		"revision":    "rev-next",
		"payloadYaml": "batch:\n  intervalMs: 1000\n",
	})
	transport.InjectConfigStage(map[string]any{
		"operationId": "op-managed-stage",
		"edgeId":      supervisorEdgeID,
		"revision":    "rev-next",
		"payloadYaml": "batch:\n  intervalMs: 1000\n",
	})

	transport.InjectExecuteCommand(map[string]any{
		"requestId":   "req-managed-001",
		"edgeId":      supervisorEdgeID,
		"deviceId":    "pump-01",
		"commandType": "set_bool",
		"payload":     map[string]any{"value": true},
	})
	cmdEmitted := waitForEmittedEvent(t, transport.resultCh, "command_result", 2*time.Second)
	rawCmd, err := json.Marshal(cmdEmitted.Payload)
	if err != nil {
		t.Fatalf("marshal command_result: %v", err)
	}
	var cmdResult cloud.CommandResult
	if err := json.Unmarshal(rawCmd, &cmdResult); err != nil {
		t.Fatalf("unmarshal command_result: %v", err)
	}
	if cmdResult.EdgeID != supervisorEdgeID || cmdResult.Status != cloud.CommandStatusConfirmed {
		t.Fatalf("unexpected managed command_result: %+v", cmdResult)
	}
	if len(cmdAdapter.Calls()) != 1 {
		t.Fatalf("expected 1 command adapter call, got %d", len(cmdAdapter.Calls()))
	}

	control, err := process.Sources.MockControl("mock-source-1")
	if err != nil {
		t.Fatalf("get mock source control: %v", err)
	}
	if err := control.EmitReading(source.RawReading{
		DeviceID: "pump-02",
		Metric:   "pressure",
		Value:    35.0,
		TS:       2001,
	}); err != nil {
		t.Fatalf("emit alarm reading: %v", err)
	}
	alarmEmitted := waitForEmittedEvent(t, transport.resultCh, string(cloud.EdgeEventAlarmEvent), 2*time.Second)
	alarmPayload, ok := alarmEmitted.Payload.(cloud.AlarmPayload)
	if !ok {
		t.Fatalf("expected AlarmPayload, got %T", alarmEmitted.Payload)
	}
	if alarmPayload.EdgeID != supervisorEdgeID {
		t.Fatalf("expected AlarmDetector EdgeID=%q, got %q", supervisorEdgeID, alarmPayload.EdgeID)
	}

	if err := control.EmitFault(source.Fault{
		Severity: source.SeverityError,
		Code:     "modbus_read_failed",
		Message:  "equipment unavailable",
		TS:       2002,
	}); err != nil {
		t.Fatalf("emit source fault: %v", err)
	}

	assertNoEmittedEvent(t, transport.resultCh, string(cloud.EdgeEventConfigValidateResult), 100*time.Millisecond)
	for _, e := range transport.RecordedEvents() {
		if e.Event == string(cloud.EdgeEventConfigValidateResult) || e.Event == string(cloud.EdgeEventConfigStageResult) {
			t.Fatalf("unexpected legacy config event emitted in managed mode: %+v", e)
		}
	}

	for _, dir := range []string{workDir, filepath.Join(workDir, "state")} {
		for _, fileName := range []string{"runtime-state.json", "status.json", "credential.json"} {
			path := filepath.Join(dir, fileName)
			if _, statErr := os.Stat(path); !errors.Is(statErr, os.ErrNotExist) {
				t.Fatalf("managed mode must not create disk state file %s (stat err=%v)", path, statErr)
			}
		}
	}

	cancel()
	select {
	case err := <-runDone:
		if err != nil {
			t.Fatalf("runner returned error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Runner.Run did not exit after context cancellation")
	}
}

func TestNewManagedRejectsEmptyEdgeID(t *testing.T) {
	_, err := NewManagedWithSourceFactoriesForTest(
		context.Background(),
		"   ",
		config.BusinessConfig{
			Batch: config.BatchConfig{IntervalMs: 100, MaxReadings: 10},
		},
		config.ReconnectConfig{BaseDelayMs: 10, MaxDelayMs: 50, MaxAttempts: 1},
		"",
		noopTransport{},
		mockSourceFactories(),
		"managed-session-token",
		true,
	)
	if err == nil {
		t.Fatal("expected NewManagedWithSourceFactoriesForTest to reject empty edgeId")
	}
	if !strings.Contains(strings.ToLower(err.Error()), "edgeid") {
		t.Fatalf("expected edgeId error, got %v", err)
	}
}


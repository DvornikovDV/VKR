package runtimeapp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"edge_server/go_core/internal/cloud"
	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/configurationstore"
	"edge_server/go_core/internal/edgeconfig"
	"edge_server/go_core/internal/operator"
	"edge_server/go_core/internal/runtime"
	"edge_server/go_core/internal/source"
	"edge_server/go_core/internal/state"
)

type Process struct {
	Runner               *runtime.Runner
	Bootstrap            *runtime.BootstrapSession
	Sources              *source.Manager
	ReadingDispatcher    *runtime.ReadingDispatcher
	AlarmDetector        *runtime.AlarmDetector
	credentialStore      *state.CredentialStore
	expectedEdgeID       string
	sourceConfigRevision string
}

type processModeOptions struct {
	edgeID                    string
	businessCfg               config.BusinessConfig
	reconnectCfg              config.ReconnectConfig
	configRevision            string
	persistRuntimeState       bool
	stateDir                  string
	enableConfigEventHandlers bool
	standaloneConfig          config.Config
	configPath                string
}

func standaloneProcessModeOptions(cfg config.Config, configPath string, configRevision string) processModeOptions {
	return processModeOptions{
		edgeID:                    cfg.Runtime.EdgeID,
		businessCfg:               cfg.ToBusiness(),
		reconnectCfg:              cfg.Cloud.Reconnect,
		configRevision:            configRevision,
		persistRuntimeState:       true,
		stateDir:                  cfg.Runtime.StateDir,
		enableConfigEventHandlers: true,
		standaloneConfig:          cfg,
		configPath:                configPath,
	}
}

func managedProcessModeOptions(edgeID string, cfg config.BusinessConfig, reconnectCfg config.ReconnectConfig, configRevision string) processModeOptions {
	return processModeOptions{
		edgeID:                    strings.TrimSpace(edgeID),
		businessCfg:               cfg,
		reconnectCfg:              reconnectCfg,
		configRevision:            configRevision,
		persistRuntimeState:       false,
		enableConfigEventHandlers: false,
	}
}

func New(ctx context.Context, cfg config.Config, configPath string, configRevision string, transport cloud.Transport, sessionToken string, pollingEnabled bool) (*Process, error) {
	return newWithSourceFactories(ctx, standaloneProcessModeOptions(cfg, configPath, configRevision), transport, productionSourceFactories(), sessionToken, pollingEnabled)
}

func NewWithSourceFactoriesForTest(ctx context.Context, cfg config.Config, configPath string, configRevision string, transport cloud.Transport, factories source.FactoryRegistry, sessionToken string, pollingEnabled bool, bridgeOpts ...runtime.CommandBridgeOption) (*Process, error) {
	return newWithSourceFactories(ctx, standaloneProcessModeOptions(cfg, configPath, configRevision), transport, factories, sessionToken, pollingEnabled, bridgeOpts...)
}

// NewManaged creates a Supervisor-managed runtime process without disk state persistence or legacy WebSocket config handlers.
func NewManaged(ctx context.Context, edgeID string, cfg config.BusinessConfig, reconnectCfg config.ReconnectConfig, configRevision string, transport cloud.Transport, sessionToken string, pollingEnabled bool) (*Process, error) {
	return newWithSourceFactories(ctx, managedProcessModeOptions(edgeID, cfg, reconnectCfg, configRevision), transport, productionSourceFactories(), sessionToken, pollingEnabled)
}

// NewManagedWithSourceFactoriesForTest creates a Supervisor-managed runtime process with custom source factories for tests.
func NewManagedWithSourceFactoriesForTest(ctx context.Context, edgeID string, cfg config.BusinessConfig, reconnectCfg config.ReconnectConfig, configRevision string, transport cloud.Transport, factories source.FactoryRegistry, sessionToken string, pollingEnabled bool, bridgeOpts ...runtime.CommandBridgeOption) (*Process, error) {
	return newWithSourceFactories(ctx, managedProcessModeOptions(edgeID, cfg, reconnectCfg, configRevision), transport, factories, sessionToken, pollingEnabled, bridgeOpts...)
}

func productionSourceFactories() source.FactoryRegistry {
	return source.FactoryRegistry{
		source.ModbusRTUKind: func() (source.Adapter, error) {
			return source.NewModbusSerialAdapter(), nil
		},
		source.ModbusTCPKind: func() (source.Adapter, error) {
			return source.NewModbusTCPAdapter(), nil
		},
	}
}

func newWithSourceFactories(ctx context.Context, opts processModeOptions, transport cloud.Transport, factories source.FactoryRegistry, sessionToken string, pollingEnabled bool, bridgeOpts ...runtime.CommandBridgeOption) (*Process, error) {
	if ctx == nil {
		return nil, fmt.Errorf("runtime app context is required")
	}
	if transport == nil {
		return nil, fmt.Errorf("runtime app transport is required")
	}
	if len(factories) == 0 {
		return nil, fmt.Errorf("runtime app source factory registry is required")
	}
	if sessionToken == "" {
		return nil, fmt.Errorf("runtime app session token is required")
	}
	if strings.TrimSpace(opts.edgeID) == "" {
		return nil, fmt.Errorf("runtime app edgeId is required")
	}
	if opts.persistRuntimeState {
		if err := state.EnsureRuntimePersistenceBoundaries(opts.stateDir); err != nil {
			return nil, fmt.Errorf("initialize runtime persistence boundaries: %w", err)
		}
	}

	runner := runtime.NewWithTransport(transport)
	reconnectPolicy, err := runtime.NewReconnectPolicy(runtime.ReconnectPolicyConfig{
		BaseDelay:   time.Duration(opts.reconnectCfg.BaseDelayMs) * time.Millisecond,
		MaxDelay:    time.Duration(opts.reconnectCfg.MaxDelayMs) * time.Millisecond,
		MaxAttempts: opts.reconnectCfg.MaxAttempts,
	})
	if err != nil {
		return nil, fmt.Errorf("create runtime reconnect policy: %w", err)
	}
	if err := runner.BindReconnectPolicy(reconnectPolicy); err != nil {
		return nil, fmt.Errorf("bind runtime reconnect policy: %w", err)
	}
	bootstrap := runtime.NewBootstrapSession(runner)
	sources := source.NewManager(ctx, factories)
	if opts.persistRuntimeState {
		runtimeStore := state.NewRuntimeStateStore(opts.stateDir)
		if _, _, err := runtimeStore.Load(); err != nil {
			return nil, fmt.Errorf("load existing runtime-state boundary: %w", err)
		}
		statusStore := state.NewStatusStore(opts.stateDir)
		if _, _, err := statusStore.Load(); err != nil {
			return nil, fmt.Errorf("load existing status snapshot: %w", err)
		}
		if err := runner.BindRuntimeStateStore(runtimeStatusProjector{
			runtimeStore: runtimeStore,
			statusStore:  statusStore,
			sources:      sources,
		}); err != nil {
			return nil, fmt.Errorf("bind runtime-state store: %w", err)
		}
	}
	if err := bootstrap.LoadSessionToken(opts.edgeID, sessionToken); err != nil {
		return nil, fmt.Errorf("load session token into runtime: %w", err)
	}

	definitions := source.DefinitionsFromConfig(opts.businessCfg.Sources)

	pollingStart := func(pollCtx context.Context) (<-chan struct{}, error) {
		if _, err := sources.ApplyDefinitions(definitions); err != nil {
			return nil, fmt.Errorf("apply source definitions: %w", err)
		}
		done := make(chan struct{})
		go func() {
			defer close(done)
			select {
			case <-pollCtx.Done():
			case <-ctx.Done():
			}
			_, _ = sources.ApplyDefinitions(nil)
		}()
		return done, nil
	}
	if err := runner.BindPolling(pollingStart, pollingEnabled); err != nil {
		return nil, err
	}
	capabilitiesCatalog, err := runtime.BuildCapabilitiesCatalog(opts.edgeID, definitions)
	if err != nil {
		return nil, fmt.Errorf("build capabilities catalog: %w", err)
	}
	if err := runner.BindCapabilitiesCatalog(capabilitiesCatalog); err != nil {
		return nil, fmt.Errorf("bind capabilities catalog: %w", err)
	}
	sourceConfigRevision, err := activeSourceRevision(definitions)
	if err != nil {
		return nil, fmt.Errorf("calculate source config revision: %w", err)
	}
	if err := runner.ConfigureRuntimeState(opts.edgeID, sourceConfigRevision); err != nil {
		return nil, fmt.Errorf("initialize runtime-state snapshot: %w", err)
	}

	bridge, err := runtime.NewCommandBridge(runtime.CommandBridgeConfig{
		EdgeID:   opts.edgeID,
		Executor: &sourceManagerExecutor{sources: sources},
	}, bridgeOpts...)
	if err != nil {
		return nil, fmt.Errorf("create runtime command bridge: %w", err)
	}
	if err := runner.BindCommandBridge(bridge); err != nil {
		return nil, fmt.Errorf("bind runtime command bridge: %w", err)
	}

	if opts.enableConfigEventHandlers {
		if err := runner.BindConfigurationHandler(processConfigHandler{
			expectedEdgeID: opts.edgeID,
			activeConfig:   opts.standaloneConfig,
			configPath:     opts.configPath,
		}); err != nil {
			return nil, fmt.Errorf("bind runtime configuration handler: %w", err)
		}
	}
	runner.BindAppliedConfigRevision(opts.configRevision)

	readingDispatcher, err := runtime.NewReadingDispatcher(sources.Readings())
	if err != nil {
		return nil, fmt.Errorf("create runtime reading dispatcher: %w", err)
	}
	telemetryReadings, err := readingDispatcher.AddConsumer("telemetry", opts.businessCfg.Batch.MaxReadings)
	if err != nil {
		return nil, fmt.Errorf("bind telemetry reading consumer: %w", err)
	}
	statusRecoveryReadings, err := readingDispatcher.AddConsumer("runtime-status-recovery", opts.businessCfg.Batch.MaxReadings)
	if err != nil {
		return nil, fmt.Errorf("bind runtime status recovery reading consumer: %w", err)
	}
	if err := runner.BindTelemetryReadings(
		ctx,
		telemetryReadings,
		opts.businessCfg.Batch.IntervalMs,
		opts.businessCfg.Batch.MaxReadings,
	); err != nil {
		return nil, fmt.Errorf("bind runtime telemetry path: %w", err)
	}
	var alarmDetector *runtime.AlarmDetector
	if len(opts.businessCfg.Alarms) > 0 {
		alarmReadings, err := readingDispatcher.AddConsumer("alarm-detector", opts.businessCfg.Batch.MaxReadings)
		if err != nil {
			return nil, fmt.Errorf("bind alarm reading consumer: %w", err)
		}
		alarmDetector, err = runner.BindAlarmReadings(ctx, alarmReadings, runtime.AlarmDetectorConfig{
			EdgeID: opts.edgeID,
			Rules:  opts.businessCfg.Alarms,
		})
		if err != nil {
			return nil, fmt.Errorf("bind runtime alarm detector path: %w", err)
		}
	}
	go runRuntimeStatusRefresh(ctx, runner, sources.Faults(), statusRecoveryReadings)
	go readingDispatcher.Run(ctx)

	return &Process{
		Runner:               runner,
		Bootstrap:            bootstrap,
		Sources:              sources,
		ReadingDispatcher:    readingDispatcher,
		AlarmDetector:        alarmDetector,
		expectedEdgeID:       opts.edgeID,
		sourceConfigRevision: sourceConfigRevision,
	}, nil
}

func runRuntimeStatusRefresh(
	ctx context.Context,
	runner *runtime.Runner,
	faults <-chan source.Fault,
	recoveryReadings <-chan source.Reading,
) {
	pendingRecovery := make(map[string]struct{})

	for {
		select {
		case <-ctx.Done():
			return
		case fault, ok := <-faults:
			if !ok {
				faults = nil
				continue
			}
			pendingRecovery[fault.SourceID] = struct{}{}
			if err := runner.RefreshRuntimeStatus(); err != nil {
				runner.ReportAsyncError(fmt.Errorf("refresh runtime status after source fault: %w", err))
			}
		case reading, ok := <-recoveryReadings:
			if !ok {
				return
			}
			if _, tracked := pendingRecovery[reading.SourceID]; !tracked {
				continue
			}
			if err := runner.RefreshRuntimeStatus(); err != nil {
				runner.ReportAsyncError(fmt.Errorf("refresh runtime status after source recovery: %w", err))
				continue
			}
			delete(pendingRecovery, reading.SourceID)
		}
	}
}

func (p *Process) ReloadInstalledCredential() error {
	if p == nil || p.Runner == nil {
		return fmt.Errorf("runtime process is required")
	}
	if p.credentialStore == nil {
		return fmt.Errorf("runtime credential store is required")
	}
	if p.Bootstrap == nil {
		return fmt.Errorf("runtime bootstrap session is required")
	}

	credential, exists, err := p.credentialStore.Load()
	if err != nil {
		return fmt.Errorf("load installed credential: %w", err)
	}
	if !exists {
		return fmt.Errorf("credential.json is required in runtime.stateDir")
	}
	if credential.EdgeID != p.expectedEdgeID {
		return fmt.Errorf("credential.json edgeId %q does not match runtime.edgeId %q", credential.EdgeID, p.expectedEdgeID)
	}

	snapshot := p.Runner.StateSnapshot()
	if err := state.ValidateFreshCredentialInstallation(
		credential,
		snapshot.CredentialStatus,
		snapshot.CredentialVersion,
	); err != nil {
		return err
	}

	if err := p.Bootstrap.LoadPersistentCredential(runtime.PersistentCredentialInput{
		EdgeID:           credential.EdgeID,
		Version:          credential.Version,
		CredentialSecret: credential.CredentialSecret,
	}); err != nil {
		return fmt.Errorf("load installed credential into runtime: %w", err)
	}
	if err := p.Runner.ConfigureRuntimeState(p.expectedEdgeID, p.sourceConfigRevision); err != nil {
		return fmt.Errorf("persist runtime state after credential reload: %w", err)
	}

	return nil
}

type runtimeStatusProjector struct {
	runtimeStore *state.RuntimeStateStore
	statusStore  *state.StatusStore
	sources      *source.Manager
}

func (p runtimeStatusProjector) Save(runtimeState state.RuntimeState) error {
	if p.runtimeStore == nil {
		return fmt.Errorf("runtime-state store is required")
	}
	if p.statusStore == nil {
		return fmt.Errorf("status store is required")
	}
	if p.sources == nil {
		return fmt.Errorf("source manager is required")
	}

	if err := p.runtimeStore.Save(runtimeState); err != nil {
		return err
	}

	sourceSummary, err := projectSourceSummary(p.sources.HealthSnapshot())
	if err != nil {
		return fmt.Errorf("project source summary: %w", err)
	}
	statusSnapshot, err := operator.ProjectStatusSnapshot(operator.StatusProjectionInput{
		RuntimeState:  runtimeState,
		SourceSummary: sourceSummary,
		LastReason:    runtimeState.LastDisconnectReason,
	})
	if err != nil {
		return fmt.Errorf("project status snapshot: %w", err)
	}

	if err := p.statusStore.Save(statusSnapshot); err != nil {
		return fmt.Errorf("persist status snapshot: %w", err)
	}

	return nil
}

func projectSourceSummary(sourceHealth map[string]source.SourceHealthSnapshot) (string, error) {
	operatorHealth := make([]operator.SourceHealthSnapshot, 0, len(sourceHealth))
	for _, snapshot := range sourceHealth {
		mapped, err := mapSourceHealthSnapshot(snapshot)
		if err != nil {
			return "", err
		}
		operatorHealth = append(operatorHealth, mapped)
	}

	return operator.ProjectSourceSummary(operatorHealth)
}

func mapSourceHealthSnapshot(snapshot source.SourceHealthSnapshot) (operator.SourceHealthSnapshot, error) {
	var state operator.SourceHealthState
	switch snapshot.State {
	case source.SourceHealthRunning:
		state = operator.SourceHealthStateRunning
	case source.SourceHealthDegraded:
		state = operator.SourceHealthStateDegraded
	case source.SourceHealthFailed:
		state = operator.SourceHealthStateFailed
	case source.SourceHealthStopped:
		state = operator.SourceHealthStateStopped
	default:
		return operator.SourceHealthSnapshot{}, fmt.Errorf(
			"source %q health state %q is not supported",
			snapshot.SourceID,
			snapshot.State,
		)
	}

	return operator.SourceHealthSnapshot{State: state}, nil
}

func activeSourceRevision(definitions []source.Definition) (string, error) {
	activeDefinitions := make([]source.Definition, 0, len(definitions))
	for _, definition := range definitions {
		if !definition.Enabled {
			continue
		}
		activeDefinitions = append(activeDefinitions, definition)
	}

	payload, err := json.Marshal(activeDefinitions)
	if err != nil {
		return "", err
	}

	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:]), nil
}

type processConfigHandler struct {
	expectedEdgeID string
	activeConfig   config.Config
	configPath     string
}

func (h processConfigHandler) HandleConfigValidate(ctx context.Context, req cloud.EdgeConfigValidateRequest, client interface {
	EmitConfigValidateResult(cloud.EdgeConfigValidateResult) error
}) {
	var errStr string
	_, err := edgeconfig.ValidateCandidate([]byte(req.PayloadYAML), h.expectedEdgeID, h.activeConfig)
	if err != nil {
		errStr = err.Error()
	}

	_ = client.EmitConfigValidateResult(cloud.EdgeConfigValidateResult{
		EdgeID:      req.EdgeID,
		OperationID: req.OperationID,
		Revision:    req.Revision,
		Success:     errStr == "",
		Error:       errStr,
	})
}

func (h processConfigHandler) HandleConfigStage(ctx context.Context, req cloud.EdgeConfigStageRequest, client interface {
	EmitConfigStageResult(cloud.EdgeConfigStageResult) error
}) {
	store, err := configurationstore.NewStore(h.configPath)
	if err != nil {
		_ = client.EmitConfigStageResult(cloud.EdgeConfigStageResult{
			EdgeID:      req.EdgeID,
			OperationID: req.OperationID,
			Revision:    req.Revision,
			Success:     false,
			Error:       fmt.Sprintf("initialize config store: %v", err),
		})
		return
	}

	_, err = store.StageRemote([]byte(req.PayloadYAML), h.expectedEdgeID, h.activeConfig, req.Revision)
	if err != nil {
		_ = client.EmitConfigStageResult(cloud.EdgeConfigStageResult{
			EdgeID:      req.EdgeID,
			OperationID: req.OperationID,
			Revision:    req.Revision,
			Success:     false,
			Error:       err.Error(),
		})
		return
	}

	_ = client.EmitConfigStageResult(cloud.EdgeConfigStageResult{
		EdgeID:      req.EdgeID,
		OperationID: req.OperationID,
		Revision:    req.Revision,
		Success:     true,
	})
}

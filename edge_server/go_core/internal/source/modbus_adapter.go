package source

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math"
	"net"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/simonvetter/modbus"
)

type modbusReconnectState string

type modbusRuntimeIOOperation string

type modbusCurrentReconnectDecision string

const (
	modbusCommandConfirmationObservationCount = 2
	modbusCommandConfirmationTimeout          = 3 * time.Second
	modbusCommandForcedPollAttempts           = 2
	modbusObservationHistoryLimit             = 32

	modbusReconnectStateConnected    modbusReconnectState = "connected"
	modbusReconnectStateDisconnected modbusReconnectState = "disconnected"
	modbusReconnectStateReconnecting modbusReconnectState = "reconnecting"

	modbusReconnectFailureThreshold = 3
	modbusReconnectInitialBackoff   = 250 * time.Millisecond
	modbusReconnectMaxBackoff       = 5 * time.Second

	modbusRuntimeIORead  modbusRuntimeIOOperation = "read"
	modbusRuntimeIOWrite modbusRuntimeIOOperation = "write"

	modbusCurrentReconnectCandidate modbusCurrentReconnectDecision = "reconnect_candidate"
	modbusCurrentReconnectIgnored   modbusCurrentReconnectDecision = "ignored"
	modbusCurrentReconnectInternal  modbusCurrentReconnectDecision = "internal"
)

var (
	errModbusAdapterNotRunning   = errors.New("modbus serial adapter is not running")
	errModbusClientSnapshotStale = errors.New("modbus serial client snapshot is no longer current")
)

type modbusSourceUnavailableError struct {
	state modbusReconnectState
}

func (e modbusSourceUnavailableError) Error() string {
	return fmt.Sprintf("modbus serial source is unavailable while %s", e.state)
}

type modbusRuntimeIOFailureDiagnostic struct {
	operation       modbusRuntimeIOOperation
	currentDecision modbusCurrentReconnectDecision
	errorType       string
	osErrorCode     uint64
	hasOSErrorCode  bool
	cause           error
}

type modbusRegisterClient interface {
	Open() error
	Close() error
	ReadRegister(address uint16, registerType modbus.RegType) (uint16, error)
	ReadBytes(address uint16, quantity uint16, registerType modbus.RegType) ([]byte, error)
	WriteRegister(address uint16, value uint16) error
	WriteBytes(address uint16, values []byte) error
}

type modbusClientFactory func(connection any) (modbusRegisterClient, error)

type modbusReconnectPolicy struct {
	failureThreshold int
	initialBackoff   time.Duration
	maxBackoff       time.Duration
}

type ModbusRegisterClient = modbusRegisterClient

type modbusByteOrder string

const (
	modbusByteOrderABCD modbusByteOrder = "ABCD"
	modbusByteOrderCDAB modbusByteOrder = "CDAB"
	modbusByteOrderBADC modbusByteOrder = "BADC"
	modbusByteOrderDCBA modbusByteOrder = "DCBA"
)

type modbusMetricDataType string

const (
	modbusDataTypeUint16  modbusMetricDataType = "uint16"
	modbusDataTypeInt16   modbusMetricDataType = "int16"
	modbusDataTypeUint32  modbusMetricDataType = "uint32"
	modbusDataTypeInt32   modbusMetricDataType = "int32"
	modbusDataTypeFloat32 modbusMetricDataType = "float32"
)

type modbusMetricMapping struct {
	deviceID     string
	metric       string
	valueType    string
	registerType modbus.RegType
	address      uint16
	dataType     modbusMetricDataType
	scale        float64
	byteOrder    modbusByteOrder
	maxGap       uint16
}

type modbusChunk struct {
	deviceID     string
	registerType modbus.RegType
	address      uint16
	length       uint16
	metrics      []modbusMetricMapping
}

func buildModbusChunks(mappings []modbusMetricMapping) []modbusChunk {
	if len(mappings) == 0 {
		return nil
	}

	grouped := make(map[string]map[modbus.RegType][]modbusMetricMapping)
	for _, m := range mappings {
		if grouped[m.deviceID] == nil {
			grouped[m.deviceID] = make(map[modbus.RegType][]modbusMetricMapping)
		}
		grouped[m.deviceID][m.registerType] = append(grouped[m.deviceID][m.registerType], m)
	}

	var chunks []modbusChunk

	for deviceID, types := range grouped {
		for regType, metricList := range types {
			sorted := append([]modbusMetricMapping(nil), metricList...)
			sort.Slice(sorted, func(i, j int) bool {
				return sorted[i].address < sorted[j].address
			})

			var currentChunk *modbusChunk
			for _, m := range sorted {
				length := uint16(1)
				if m.dataType == modbusDataTypeUint32 || m.dataType == modbusDataTypeInt32 || m.dataType == modbusDataTypeFloat32 {
					length = 2
				}

				if currentChunk == nil {
					currentChunk = &modbusChunk{
						deviceID:     deviceID,
						registerType: regType,
						address:      m.address,
						length:       length,
						metrics:      []modbusMetricMapping{m},
					}
					continue
				}
				
				metricEnd := m.address + length
				chunkEnd := currentChunk.address + currentChunk.length
				
				var gap uint16
				if m.address > chunkEnd {
					gap = m.address - chunkEnd
				} else {
					gap = 0
				}
				
				newLength := currentChunk.length
				if metricEnd > chunkEnd {
					newLength = metricEnd - currentChunk.address
				}

				if gap <= m.maxGap && newLength <= 125 {
					currentChunk.length = newLength
					currentChunk.metrics = append(currentChunk.metrics, m)
				} else {
					chunks = append(chunks, *currentChunk)
					currentChunk = &modbusChunk{
						deviceID:     deviceID,
						registerType: regType,
						address:      m.address,
						length:       length,
						metrics:      []modbusMetricMapping{m},
					}
				}
			}
			if currentChunk != nil {
				chunks = append(chunks, *currentChunk)
			}
		}
	}

	sort.Slice(chunks, func(i, j int) bool {
		if chunks[i].deviceID != chunks[j].deviceID {
			return chunks[i].deviceID < chunks[j].deviceID
		}
		if chunks[i].registerType != chunks[j].registerType {
			return chunks[i].registerType < chunks[j].registerType
		}
		return chunks[i].address < chunks[j].address
	})

	return chunks
}

type addressSpan struct {
	metric string
	start  uint16
	length uint16
}

type modbusCommandMapping struct {
	deviceID           string
	command            string
	registerType       modbus.RegType
	address            uint16
	min                float64
	max                float64
	reportedMetric     string
	reportedMetricType string
	dataType           modbusMetricDataType
	byteOrder          modbusByteOrder
}

type modbusAppliedDefinition struct {
	sourceID        string
	sink            Sink
	connection      any
	mappings        []modbusMetricMapping
	chunks          []modbusChunk
	commandMappings []modbusCommandMapping
	cancel          context.CancelFunc
	runDone         chan struct{}
	settleDelay     time.Duration
}

type modbusObservationKey struct {
	deviceID string
	metric   string
}

type modbusObservation struct {
	sequence            uint64
	transactionSequence uint64
	value               any
}

type modbusObservationState struct {
	sequence uint64
	history  []modbusObservation
}

type modbusPollResult struct {
	published        int
	transportFailure bool
	ioFailure        bool
}

type modbusPendingReading struct {
	reading             RawReading
	transactionSequence uint64
}

type modbusAdapter struct {
	lifecycleMu         sync.Mutex
	mu                  sync.RWMutex
	transactionMu       sync.Mutex
	transactionSequence uint64
	commandMu           sync.Mutex
	clientFactory       modbusClientFactory
	now                 func() time.Time
	sourceID            string
	sink                Sink
	connection          any
	settleDelay         time.Duration
	client              modbusRegisterClient
	reconnectState      modbusReconnectState
	reconnectPolicy     modbusReconnectPolicy
	connectionSeverity  FaultSeverity
	transportFailures   int
	ioFailureStreak     bool
	reconnectNotify     chan struct{}
	mappings            []modbusMetricMapping
	chunks              []modbusChunk
	commandMappings     []modbusCommandMapping
	commandObservations map[modbusObservationKey]modbusObservationState
	observationNotify   chan struct{}
	cancel              context.CancelFunc
	runDone             chan struct{}
	closed              bool
}

func newModbusAdapter(factory modbusClientFactory, now func() time.Time) *modbusAdapter {
	if now == nil {
		now = time.Now
	}
	return &modbusAdapter{
		clientFactory:       factory,
		now:                 now,
		reconnectState:      modbusReconnectStateDisconnected,
		reconnectPolicy:     defaultModbusReconnectPolicy(),
		reconnectNotify:     make(chan struct{}, 1),
		commandObservations: make(map[modbusObservationKey]modbusObservationState),
		observationNotify:   make(chan struct{}),
		closed:              true,
	}
}

func defaultModbusReconnectPolicy() modbusReconnectPolicy {
	return modbusReconnectPolicy{
		failureThreshold: modbusReconnectFailureThreshold,
		initialBackoff:   modbusReconnectInitialBackoff,
		maxBackoff:       modbusReconnectMaxBackoff,
	}
}

func (a *modbusAdapter) applyDefinition(definition Definition, sink Sink, connection any, settleDelay time.Duration, allowInitialDisconnect bool) error {
	a.lifecycleMu.Lock()
	defer a.lifecycleMu.Unlock()
	if a.clientFactory == nil {
		return fmt.Errorf("modbus client factory is required")
	}
	if sink == nil {
		return fmt.Errorf("modbus sink is required")
	}
	sourceID := strings.TrimSpace(definition.SourceID)
	if sourceID == "" {
		return fmt.Errorf("modbus sourceId is required")
	}
	mappings, commandMappings, err := parseModbusMappings(definition.Devices)
	if err != nil {
		return err
	}
	chunks := buildModbusChunks(mappings)
	a.stopRun()
	a.resetCommandObservations()
	ctx, cancel := context.WithCancel(context.Background())
	runDone := make(chan struct{})
	applied := modbusAppliedDefinition{sourceID: sourceID, sink: sink, connection: connection, mappings: mappings, chunks: chunks, commandMappings: commandMappings, cancel: cancel, runDone: runDone, settleDelay: settleDelay}
	var initialConnectionErr error
	if err := a.replaceClient(ctx, applied, modbusReconnectStateConnected); err != nil {
		if !allowInitialDisconnect {
			cancel()
			return err
		}
		if ctx.Err() != nil {
			cancel()
			return ctx.Err()
		}
		if err := a.closeClient(); err != nil {
			log.Printf("modbus source %q initial failed client close: %v", sourceID, err)
		}
		a.installAppliedDefinitionLocked(nil, applied, modbusReconnectStateReconnecting)
		initialConnectionErr = err
	}
	a.mu.Lock()
	a.connectionSeverity = SeverityError
	if allowInitialDisconnect {
		a.connectionSeverity = SeverityWarning
	}
	a.mu.Unlock()
	interval := time.Duration(definition.PollIntervalMs) * time.Millisecond
	go a.run(ctx, interval, runDone, initialConnectionErr)
	return nil
}

func (a *modbusAdapter) Close() error {
	a.lifecycleMu.Lock()
	defer a.lifecycleMu.Unlock()

	a.mu.Lock()
	cancel := a.cancel
	runDone := a.runDone
	a.cancel = nil
	a.runDone = nil
	a.reconnectState = modbusReconnectStateDisconnected
	a.transportFailures = 0
	a.ioFailureStreak = false
	a.sink = nil
	a.connection = nil
	a.mappings = nil
	a.chunks = nil
	a.commandMappings = nil
	a.closed = true
	a.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if runDone != nil {
		<-runDone
	}

	a.resetCommandObservations()

	return a.closeClient()
}

func (a *modbusAdapter) stopRun() {
	a.mu.Lock()
	cancel := a.cancel
	runDone := a.runDone
	a.cancel = nil
	a.runDone = nil
	a.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if runDone != nil {
		<-runDone
	}
}

func (a *modbusAdapter) replaceClient(ctx context.Context, applied modbusAppliedDefinition, nextState modbusReconnectState) error {
	a.transactionMu.Lock()
	defer a.transactionMu.Unlock()

	if err := ctx.Err(); err != nil {
		return err
	}

	nextClient, err := a.clientFactory(applied.connection)
	if err != nil {
		return fmt.Errorf("create modbus serial client: %w", err)
	}
	if nextClient == nil {
		return fmt.Errorf("modbus serial client factory returned nil client")
	}

	currentClient := a.swapClientLocked(nil)
	if currentClient != nil {
		if err := currentClient.Close(); err != nil {
			return fmt.Errorf("close current modbus serial connection: %w", err)
		}
	}

	if err := ctx.Err(); err != nil {
		_ = nextClient.Close()
		return err
	}
	if err := nextClient.Open(); err != nil {
		_ = nextClient.Close()
		return fmt.Errorf("open modbus serial connection: %w", err)
	}
	if applied.settleDelay > 0 {
		if !waitForContext(ctx, applied.settleDelay) {
			_ = nextClient.Close()
			return ctx.Err()
		}
	}
	if err := ctx.Err(); err != nil {
		_ = nextClient.Close()
		return err
	}

	a.installAppliedDefinitionLocked(nextClient, applied, nextState)
	return nil
}

func (a *modbusAdapter) closeClient() error {
	a.transactionMu.Lock()
	defer a.transactionMu.Unlock()

	client := a.swapClientLocked(nil)
	if client == nil {
		return nil
	}

	return client.Close()
}

func (a *modbusAdapter) swapClientLocked(client modbusRegisterClient) modbusRegisterClient {
	a.mu.Lock()
	defer a.mu.Unlock()

	previous := a.client
	a.client = client
	return previous
}

func (a *modbusAdapter) installAppliedDefinitionLocked(client modbusRegisterClient, applied modbusAppliedDefinition, nextState modbusReconnectState) {
	a.mu.Lock()
	defer a.mu.Unlock()

	a.sourceID = applied.sourceID
	a.sink = applied.sink
	a.connection = applied.connection
	a.settleDelay = applied.settleDelay
	a.client = client
	a.reconnectState = nextState
	a.transportFailures = 0
	a.ioFailureStreak = false
	a.mappings = applied.mappings
	a.chunks = applied.chunks
	a.commandMappings = applied.commandMappings
	a.cancel = applied.cancel
	a.runDone = applied.runDone
	a.closed = false
}

func (a *modbusAdapter) run(ctx context.Context, interval time.Duration, done chan struct{}, initialConnectionErr error) {
	defer close(done)
	if initialConnectionErr != nil {
		a.mu.RLock()
		sourceID, sink := a.sourceID, a.sink
		a.mu.RUnlock()
		if sink != nil {
			a.mu.RLock()
			severity := a.connectionSeverity
			a.mu.RUnlock()
			sink.PublishFault(Fault{SourceID: sourceID, Severity: severity, Code: "modbus_reconnect_failed", Message: fmt.Sprintf("modbus initial connection failed: %v", initialConnectionErr), TS: a.now().UnixMilli()})
		}
	}

	if interval <= 0 {
		interval = time.Second
	}

	backoff := a.reconnectPolicy.initialBackoff

	for {
		state, closed := a.reconnectStateSnapshot()
		if closed {
			return
		}

		switch state {
		case modbusReconnectStateConnected:
			_, _ = a.pollOnce()
			if !a.waitForPoll(ctx, interval) {
				return
			}
		case modbusReconnectStateDisconnected:
			sourceID, ok := a.beginReconnect()
			if !ok {
				continue
			}
			if err := a.closeClient(); err != nil {
				log.Printf("modbus source %q stale client close failed during reconnect: %v", sourceID, err)
			}
		case modbusReconnectStateReconnecting:
			if sourceID, ok := a.reconnectCandidateSnapshot(); ok {
				result, err := a.pollOnceResult()
				if err != nil {
					log.Printf("modbus source %q reconnect poll failed: %v", sourceID, err)
				}
				if recoveredSourceID, recovered := a.completeReconnectAfterPoll(result); recovered {
					log.Printf("modbus source %q reconnect succeeded after successful poll", recoveredSourceID)
					backoff = a.reconnectPolicy.initialBackoff
					continue
				}
				if result.transportFailure {
					log.Printf("modbus source %q reconnect failed: poll had a transport failure", sourceID)
				} else {
					log.Printf("modbus source %q reconnect failed: reopened client produced no readings", sourceID)
				}
				if err := a.closeClient(); err != nil {
					log.Printf("modbus source %q reconnect candidate close failed after unsuccessful poll: %v", sourceID, err)
				}
				backoff = nextModbusReconnectBackoff(backoff, a.reconnectPolicy.maxBackoff)
			}

			if !waitForContext(ctx, backoff) {
				return
			}

			applied, ok := a.reconnectDefinitionSnapshot()
			if !ok {
				return
			}
			log.Printf("modbus source %q reconnect attempt", applied.sourceID)
			if err := a.replaceClient(ctx, applied, modbusReconnectStateReconnecting); err != nil {
				if ctx.Err() != nil {
					return
				}
				log.Printf("modbus source %q reconnect failed: %v", applied.sourceID, err)
				a.mu.RLock()
				severity := a.connectionSeverity
				a.mu.RUnlock()
				applied.sink.PublishFault(Fault{
					SourceID: applied.sourceID,
					Severity: severity,
					Code:     "modbus_reconnect_failed",
					Message:  fmt.Sprintf("modbus reconnect failed: %v", err),
					TS:       a.now().UnixMilli(),
				})
				backoff = nextModbusReconnectBackoff(backoff, a.reconnectPolicy.maxBackoff)
				continue
			}
		}
	}
}

func (a *modbusAdapter) pollOnce() (int, error) {
	result, err := a.pollOnceResult()
	return result.published, err
}

func (a *modbusAdapter) pollOnceResult() (modbusPollResult, error) {
	sourceID, sink, client, _, chunks, err := a.snapshot()
	if err != nil {
		return modbusPollResult{}, err
	}

	result := modbusPollResult{}
	pending := make([]modbusPendingReading, 0)
	var lastTransportErr error
	for _, chunk := range chunks {
		bytes, observationTransaction, readErr := a.readModbusChunk(client, chunk)
		ts := a.now().UnixMilli()
		if readErr != nil {
			result.ioFailure = true
			a.recordRuntimeIOFailureDiagnostic(diagnoseModbusRuntimeIOFailure(modbusRuntimeIORead, readErr))
			sink.PublishFault(Fault{
				SourceID: sourceID,
				Severity: SeverityError,
				Code:     modbusReadFaultCode(readErr),
				Message:  fmt.Sprintf("modbus read failed for device %q chunk address %d: %v", chunk.deviceID, chunk.address, readErr),
				TS:       ts,
			})
			if isModbusReconnectCandidate(readErr) {
				result.transportFailure = true
				lastTransportErr = readErr
			}
			continue
		}

		for _, mapping := range chunk.metrics {
			offset := (mapping.address - chunk.address) * 2
			
			length := uint16(2)
			if mapping.dataType == modbusDataTypeUint32 || mapping.dataType == modbusDataTypeInt32 || mapping.dataType == modbusDataTypeFloat32 {
				length = 4
			}

			if int(offset+length) > len(bytes) {
				continue
			}

			metricBytes := bytes[offset : offset+length]
			converted, err := convertModbusValue(metricBytes, mapping)
			if err != nil {
				sink.PublishFault(Fault{
					SourceID: sourceID,
					Severity: SeverityWarning,
					Code:     "modbus_conversion_failed",
					Message:  fmt.Sprintf("modbus metric conversion failed for device %q metric %q: %v", mapping.deviceID, mapping.metric, err),
					TS:       ts,
				})
				continue
			}
			acquired := modbusPendingReading{
				reading: RawReading{
					SourceID: sourceID,
					DeviceID: mapping.deviceID,
					Metric:   mapping.metric,
					Value:    converted,
					TS:       ts,
				},
				transactionSequence: observationTransaction,
			}
			pending = append(pending, acquired)
		}
	}

	if result.transportFailure {
		a.recordTransportFailure(lastTransportErr)
	} else {
		a.recordTransportSuccess()
	}
	if !result.ioFailure {
		a.recordRuntimeIOSuccess()
	}

	if !result.transportFailure {
		for _, acquired := range pending {
			a.publishModbusReading(sink, acquired)
			result.published++
		}
	}

	return result, nil
}

func (a *modbusAdapter) publishModbusReading(sink Sink, acquired modbusPendingReading) {
	a.recordReportedMetricObservation(
		acquired.reading.DeviceID,
		acquired.reading.Metric,
		acquired.reading.Value,
		acquired.transactionSequence,
	)
	sink.PublishReading(acquired.reading)
}

func (a *modbusAdapter) ExecuteCommand(ctx context.Context, request CommandRequest) (CommandResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}

	normalized := CommandRequest{
		DeviceID: strings.TrimSpace(request.DeviceID),
		Command:  strings.TrimSpace(request.Command),
		Value:    request.Value,
	}
	result := CommandResult{
		DeviceID: normalized.DeviceID,
		Command:  normalized.Command,
		Status:   CommandStatusFailed,
	}
	if err := ctx.Err(); err != nil {
		result.Reason = err.Error()
		return result, nil
	}

	client, commandMapping, ok, err := a.commandSnapshot(normalized.DeviceID, normalized.Command)
	if err != nil {
		result.Reason = err.Error()
		return result, nil
	}
	if !ok {
		result.Reason = "command target is not configured"
		return result, nil
	}

	writeValue, expectedObservation, err := modbusCommandWriteValue(commandMapping, normalized.Value)
	if err != nil {
		result.Reason = err.Error()
		return result, nil
	}

	observationKey := modbusObservationKey{deviceID: commandMapping.deviceID, metric: commandMapping.reportedMetric}
	observationMarker, err := a.writeModbusCommandRegister(client, commandMapping.address, writeValue)
	if err != nil {
		a.recordRuntimeIOFailureDiagnostic(diagnoseModbusRuntimeIOFailure(modbusRuntimeIOWrite, err))
		a.recordTransportFailure(err)
		result.Reason = fmt.Sprintf("write modbus command: %v", err)
		return result, nil
	}
	a.recordRuntimeIOSuccess()
	a.recordTransportSuccess()

	for i := 0; i < modbusCommandForcedPollAttempts; i++ {
		if ctxErr := ctx.Err(); ctxErr != nil {
			result.Reason = ctxErr.Error()
			return result, nil
		}
		_, _ = a.pollOnce()
	}

	return a.waitForCommandConfirmation(ctx, result, observationKey, observationMarker, expectedObservation), nil
}

func modbusCommandWriteValue(commandMapping modbusCommandMapping, raw any) ([]byte, any, error) {
	switch commandMapping.command {
	case "set_bool":
		value, ok := raw.(bool)
		if !ok {
			return nil, nil, fmt.Errorf("set_bool value must be boolean")
		}
		if value {
			return []byte{0x00, 0x01}, true, nil
		}
		return []byte{0x00, 0x00}, false, nil
	case "set_number":
		value, ok := numberAsFloat64(raw)
		if !ok {
			return nil, nil, fmt.Errorf("set_number value must be numeric")
		}
		if math.IsNaN(value) || math.IsInf(value, 0) {
			return nil, nil, fmt.Errorf("set_number value must be finite")
		}
		if value < commandMapping.min || value > commandMapping.max {
			return nil, nil, fmt.Errorf("set_number value must be between %v and %v", commandMapping.min, commandMapping.max)
		}

		switch commandMapping.dataType {
		case modbusDataTypeFloat32:
			f := float32(value)
			rawBits := math.Float32bits(f)
			b := make([]byte, 4)
			switch commandMapping.byteOrder {
			case modbusByteOrderABCD:
				b[0], b[1], b[2], b[3] = byte(rawBits>>24), byte(rawBits>>16), byte(rawBits>>8), byte(rawBits)
			case modbusByteOrderCDAB:
				b[0], b[1], b[2], b[3] = byte(rawBits>>8), byte(rawBits), byte(rawBits>>24), byte(rawBits>>16)
			case modbusByteOrderBADC:
				b[0], b[1], b[2], b[3] = byte(rawBits>>16), byte(rawBits>>24), byte(rawBits), byte(rawBits>>8)
			case modbusByteOrderDCBA:
				b[0], b[1], b[2], b[3] = byte(rawBits), byte(rawBits>>8), byte(rawBits>>16), byte(rawBits>>24)
			default:
				b[0], b[1], b[2], b[3] = byte(rawBits>>16), byte(rawBits>>24), byte(rawBits), byte(rawBits>>8) // default BADC
			}
			return b, float64(f), nil
		case modbusDataTypeUint32, modbusDataTypeInt32:
			if math.Trunc(value) != value {
				return nil, nil, fmt.Errorf("set_number value must be an integer for %s", commandMapping.dataType)
			}
			var rawBits uint32
			if commandMapping.dataType == modbusDataTypeInt32 {
				rawBits = uint32(int32(value))
			} else {
				if value < 0 {
					return nil, nil, fmt.Errorf("set_number value must be positive for uint32")
				}
				rawBits = uint32(value)
			}
			b := make([]byte, 4)
			switch commandMapping.byteOrder {
			case modbusByteOrderABCD:
				b[0], b[1], b[2], b[3] = byte(rawBits>>24), byte(rawBits>>16), byte(rawBits>>8), byte(rawBits)
			case modbusByteOrderCDAB:
				b[0], b[1], b[2], b[3] = byte(rawBits>>8), byte(rawBits), byte(rawBits>>24), byte(rawBits>>16)
			case modbusByteOrderBADC:
				b[0], b[1], b[2], b[3] = byte(rawBits>>16), byte(rawBits>>24), byte(rawBits), byte(rawBits>>8)
			case modbusByteOrderDCBA:
				b[0], b[1], b[2], b[3] = byte(rawBits), byte(rawBits>>8), byte(rawBits>>16), byte(rawBits>>24)
			default:
				b[0], b[1], b[2], b[3] = byte(rawBits>>16), byte(rawBits>>24), byte(rawBits), byte(rawBits>>8)
			}
			return b, value, nil
		default: // 16-bit
			if math.Trunc(value) != value {
				return nil, nil, fmt.Errorf("set_number value must be an integer for 16-bit types")
			}
			var registerValue uint16
			if commandMapping.dataType == modbusDataTypeInt16 {
				registerValue = uint16(int16(value))
			} else {
				if value < 0 {
					return nil, nil, fmt.Errorf("set_number value must be positive for uint16")
				}
				registerValue = uint16(value)
			}
			return []byte{byte(registerValue >> 8), byte(registerValue)}, float64(registerValue), nil
		}
	default:
		return nil, nil, fmt.Errorf("unsupported command %q", commandMapping.command)
	}
}

func (a *modbusAdapter) readModbusRegister(client modbusRegisterClient, mapping modbusMetricMapping) (uint16, uint64, error) {
	a.transactionMu.Lock()
	defer a.transactionMu.Unlock()

	if !a.isCurrentClientLocked(client) {
		return 0, a.nextModbusTransactionSequenceLocked(), errModbusClientSnapshotStale
	}
	value, err := client.ReadRegister(mapping.address, mapping.registerType)
	return value, a.nextModbusTransactionSequenceLocked(), err
}

func (a *modbusAdapter) readModbusChunk(client modbusRegisterClient, chunk modbusChunk) ([]byte, uint64, error) {
	a.transactionMu.Lock()
	defer a.transactionMu.Unlock()

	if !a.isCurrentClientLocked(client) {
		return nil, a.nextModbusTransactionSequenceLocked(), errModbusClientSnapshotStale
	}
	bytes, err := client.ReadBytes(chunk.address, chunk.length, chunk.registerType)
	return bytes, a.nextModbusTransactionSequenceLocked(), err
}

func (a *modbusAdapter) writeModbusCommandRegister(client modbusRegisterClient, address uint16, value []byte) (uint64, error) {
	a.transactionMu.Lock()
	defer a.transactionMu.Unlock()

	a.mu.RLock()
	err := a.commandClientAvailabilityErrorLocked(client)
	a.mu.RUnlock()
	if err != nil {
		return a.nextModbusTransactionSequenceLocked(), err
	}
	if len(value) == 2 {
		valUint16 := uint16(value[0])<<8 | uint16(value[1])
		err = client.WriteRegister(address, valUint16)
	} else {
		err = client.WriteBytes(address, value)
	}
	return a.nextModbusTransactionSequenceLocked(), err
}

func (a *modbusAdapter) commandClientAvailabilityErrorLocked(client modbusRegisterClient) error {
	if a.closed {
		return errModbusAdapterNotRunning
	}
	if a.reconnectState != modbusReconnectStateConnected || client == nil {
		return modbusSourceUnavailableError{state: a.reconnectState}
	}
	if a.client != client {
		return errModbusClientSnapshotStale
	}
	return nil
}

func (a *modbusAdapter) isCurrentClientLocked(client modbusRegisterClient) bool {
	a.mu.RLock()
	defer a.mu.RUnlock()

	return !a.closed &&
		(a.reconnectState == modbusReconnectStateConnected || a.reconnectState == modbusReconnectStateReconnecting) &&
		client != nil &&
		a.client == client
}

func (a *modbusAdapter) nextModbusTransactionSequenceLocked() uint64 {
	a.transactionSequence++
	return a.transactionSequence
}

func (a *modbusAdapter) snapshot() (string, Sink, modbusRegisterClient, []modbusMetricMapping, []modbusChunk, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()

	if a.closed || a.sink == nil {
		return "", nil, nil, nil, nil, errModbusAdapterNotRunning
	}
	if (a.reconnectState != modbusReconnectStateConnected && a.reconnectState != modbusReconnectStateReconnecting) || a.client == nil {
		return "", nil, nil, nil, nil, modbusSourceUnavailableError{state: a.reconnectState}
	}

	mappings := append([]modbusMetricMapping(nil), a.mappings...)
	chunks := append([]modbusChunk(nil), a.chunks...)
	return a.sourceID, a.sink, a.client, mappings, chunks, nil
}

func (a *modbusAdapter) commandSnapshot(deviceID string, command string) (modbusRegisterClient, modbusCommandMapping, bool, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()

	if a.closed {
		return nil, modbusCommandMapping{}, false, errModbusAdapterNotRunning
	}
	if a.reconnectState != modbusReconnectStateConnected || a.client == nil {
		return nil, modbusCommandMapping{}, false, modbusSourceUnavailableError{state: a.reconnectState}
	}

	for _, commandMapping := range a.commandMappings {
		if commandMapping.deviceID == deviceID && commandMapping.command == command {
			return a.client, commandMapping, true, nil
		}
	}

	return a.client, modbusCommandMapping{}, false, nil
}

func (a *modbusAdapter) recordReportedMetricObservation(deviceID string, metric string, value any, transactionSequence uint64) {
	key := modbusObservationKey{deviceID: deviceID, metric: metric}

	a.commandMu.Lock()
	defer a.commandMu.Unlock()

	state := a.commandObservations[key]
	state.sequence++
	state.history = append(state.history, modbusObservation{
		sequence:            state.sequence,
		transactionSequence: transactionSequence,
		value:               value,
	})
	if len(state.history) > modbusObservationHistoryLimit {
		state.history = append([]modbusObservation(nil), state.history[len(state.history)-modbusObservationHistoryLimit:]...)
	}
	a.commandObservations[key] = state
	a.notifyCommandObservationLocked()
}

func (a *modbusAdapter) waitForCommandConfirmation(ctx context.Context, result CommandResult, key modbusObservationKey, marker uint64, expected any) CommandResult {
	waitCtx, cancel := context.WithTimeout(ctx, modbusCommandConfirmationTimeout)
	defer cancel()

	matchingObservations := 0
	seen := uint64(0)
	for {
		a.commandMu.Lock()
		state := a.commandObservations[key]
		for _, observation := range state.history {
			if observation.sequence <= seen || observation.transactionSequence <= marker {
				continue
			}
			seen = observation.sequence
			if modbusCommandObservationMatches(observation.value, expected) {
				matchingObservations++
			} else {
				matchingObservations = 0
			}
		}
		if matchingObservations >= modbusCommandConfirmationObservationCount {
			a.commandMu.Unlock()
			result.Status = CommandStatusConfirmed
			return result
		}
		notify := a.observationNotify
		a.commandMu.Unlock()

		select {
		case <-notify:
		case <-waitCtx.Done():
			result.Status = CommandStatusTimeout
			result.Reason = "timed out waiting for reported metric confirmation"
			if err := waitCtx.Err(); err != nil {
				result.Reason = fmt.Sprintf("%s: %v", result.Reason, err)
			}
			return result
		}
	}
}

func modbusCommandObservationMatches(observed any, expected any) bool {
	switch typedExpected := expected.(type) {
	case bool:
		typedObserved, ok := observed.(bool)
		return ok && typedObserved == typedExpected
	case float64:
		typedObserved, ok := numberAsFloat64(observed)
		return ok && typedObserved == typedExpected
	default:
		return false
	}
}

func (a *modbusAdapter) resetCommandObservations() {
	a.commandMu.Lock()
	defer a.commandMu.Unlock()

	a.commandObservations = make(map[modbusObservationKey]modbusObservationState)
	a.notifyCommandObservationLocked()
}

func (a *modbusAdapter) notifyCommandObservationLocked() {
	close(a.observationNotify)
	a.observationNotify = make(chan struct{})
}

func (a *modbusAdapter) reconnectStateSnapshot() (modbusReconnectState, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()

	return a.reconnectState, a.closed
}

func (a *modbusAdapter) beginReconnect() (string, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()

	if a.closed || a.reconnectState != modbusReconnectStateDisconnected {
		return "", false
	}
	a.reconnectState = modbusReconnectStateReconnecting
	return a.sourceID, true
}

func (a *modbusAdapter) reconnectDefinitionSnapshot() (modbusAppliedDefinition, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()

	if a.closed || a.reconnectState != modbusReconnectStateReconnecting || a.sink == nil {
		return modbusAppliedDefinition{}, false
	}
	return modbusAppliedDefinition{
		sourceID:        a.sourceID,
		sink:            a.sink,
		connection:      a.connection,
		settleDelay:     a.settleDelay,
		mappings:        append([]modbusMetricMapping(nil), a.mappings...),
		chunks:          append([]modbusChunk(nil), a.chunks...),
		commandMappings: append([]modbusCommandMapping(nil), a.commandMappings...),
		cancel:          a.cancel,
		runDone:         a.runDone,
	}, true
}

func (a *modbusAdapter) reconnectCandidateSnapshot() (string, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()

	if a.closed || a.reconnectState != modbusReconnectStateReconnecting || a.client == nil {
		return "", false
	}
	return a.sourceID, true
}

func (a *modbusAdapter) completeReconnectAfterPoll(result modbusPollResult) (string, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()

	if result.published <= 0 || result.transportFailure || a.closed || a.reconnectState != modbusReconnectStateReconnecting || a.client == nil {
		return "", false
	}
	a.reconnectState = modbusReconnectStateConnected
	a.transportFailures = 0
	return a.sourceID, true
}

func (a *modbusAdapter) recordTransportFailure(err error) bool {
	if !isModbusReconnectCandidate(err) {
		return false
	}

	a.transactionMu.Lock()
	defer a.transactionMu.Unlock()

	a.mu.Lock()
	if a.closed || a.reconnectState != modbusReconnectStateConnected {
		a.mu.Unlock()
		return false
	}
	a.transportFailures++
	if a.transportFailures < a.reconnectPolicy.failureThreshold {
		a.mu.Unlock()
		return false
	}
	a.reconnectState = modbusReconnectStateDisconnected
	sourceID := a.sourceID
	a.mu.Unlock()

	log.Printf("modbus source %q disconnect detected after repeated transport failures: %v", sourceID, err)
	select {
	case a.reconnectNotify <- struct{}{}:
	default:
	}
	return true
}

func (a *modbusAdapter) recordTransportSuccess() {
	a.mu.Lock()
	defer a.mu.Unlock()

	if !a.closed && a.reconnectState == modbusReconnectStateConnected {
		a.transportFailures = 0
	}
}

func diagnoseModbusRuntimeIOFailure(operation modbusRuntimeIOOperation, err error) modbusRuntimeIOFailureDiagnostic {
	diagnostic := modbusRuntimeIOFailureDiagnostic{
		operation: operation,
		errorType: fmt.Sprintf("%T", err),
		cause:     err,
	}

	switch {
	case isModbusAdapterInternalError(err):
		diagnostic.currentDecision = modbusCurrentReconnectInternal
	case isModbusReconnectCandidate(err):
		diagnostic.currentDecision = modbusCurrentReconnectCandidate
	default:
		diagnostic.currentDecision = modbusCurrentReconnectIgnored
	}

	var errno syscall.Errno
	if errors.As(err, &errno) {
		diagnostic.osErrorCode = uint64(errno)
		diagnostic.hasOSErrorCode = true
	}

	return diagnostic
}

func isModbusAdapterInternalError(err error) bool {
	if errors.Is(err, errModbusAdapterNotRunning) || errors.Is(err, errModbusClientSnapshotStale) {
		return true
	}

	var unavailable modbusSourceUnavailableError
	return errors.As(err, &unavailable)
}

func (a *modbusAdapter) recordRuntimeIOFailureDiagnostic(diagnostic modbusRuntimeIOFailureDiagnostic) {
	if diagnostic.cause == nil || diagnostic.currentDecision == modbusCurrentReconnectInternal {
		return
	}

	a.mu.Lock()
	if a.closed || a.ioFailureStreak {
		a.mu.Unlock()
		return
	}
	a.ioFailureStreak = true
	sourceID := a.sourceID
	a.mu.Unlock()

	osCode := "none"
	if diagnostic.hasOSErrorCode {
		osCode = fmt.Sprintf("%d", diagnostic.osErrorCode)
	}
	log.Printf(
		"modbus source %q runtime I/O failure: operation=%s currentDecision=%s errorType=%s osCode=%s error=%v",
		sourceID,
		diagnostic.operation,
		diagnostic.currentDecision,
		diagnostic.errorType,
		osCode,
		diagnostic.cause,
	)
}

func (a *modbusAdapter) recordRuntimeIOSuccess() {
	a.mu.Lock()
	defer a.mu.Unlock()

	a.ioFailureStreak = false
}

func (a *modbusAdapter) waitForPoll(ctx context.Context, interval time.Duration) bool {
	timer := time.NewTimer(interval)
	defer timer.Stop()

	select {
	case <-ctx.Done():
		return false
	case <-a.reconnectNotify:
		return true
	case <-timer.C:
		return true
	}
}

func waitForContext(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()

	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func nextModbusReconnectBackoff(current time.Duration, maximum time.Duration) time.Duration {
	next := current * 2
	if next > maximum {
		return maximum
	}
	return next
}

func isModbusReconnectCandidate(err error) bool {
	if err == nil {
		return false
	}
	if isModbusAdapterInternalError(err) {
		return false
	}

	for _, excluded := range []error{
		modbus.ErrConfigurationError,
		modbus.ErrUnexpectedParameters,
		modbus.ErrIllegalFunction,
		modbus.ErrIllegalDataAddress,
		modbus.ErrIllegalDataValue,
		modbus.ErrServerDeviceFailure,
		modbus.ErrAcknowledge,
		modbus.ErrServerDeviceBusy,
		modbus.ErrMemoryParityError,
		modbus.ErrGWPathUnavailable,
		modbus.ErrGWTargetFailedToRespond,
	} {
		if errors.Is(err, excluded) {
			return false
		}
	}

	// This classifier is called only for errors returned by an accepted runtime
	// Modbus read or write. Unknown errors at that boundary are reconnect
	// candidates because keeping the current serial client cannot recover them.
	return true
}

type simonvetterModbusClient struct {
	client *modbus.ModbusClient
}

func (c *simonvetterModbusClient) Open() error {
	return c.client.Open()
}

func (c *simonvetterModbusClient) Close() error {
	return c.client.Close()
}

func (c *simonvetterModbusClient) ReadRegister(address uint16, registerType modbus.RegType) (uint16, error) {
	return c.client.ReadRegister(address, registerType)
}

func (c *simonvetterModbusClient) ReadBytes(address uint16, quantity uint16, registerType modbus.RegType) ([]byte, error) {
	return c.client.ReadBytes(address, quantity, registerType)
}

func (c *simonvetterModbusClient) WriteRegister(address uint16, value uint16) error {
	return c.client.WriteRegister(address, value)
}

func (c *simonvetterModbusClient) WriteBytes(address uint16, values []byte) error {
	return c.client.WriteBytes(address, values)
}

func parseModbusMappings(devices []DeviceDefinition) ([]modbusMetricMapping, []modbusCommandMapping, error) {
	if len(devices) == 0 {
		return nil, nil, fmt.Errorf("modbus serial devices must not be empty")
	}

	mappings := make([]modbusMetricMapping, 0)
	commandMappings := make([]modbusCommandMapping, 0)
	for i, device := range devices {
		deviceID := strings.TrimSpace(device.DeviceID)
		if deviceID == "" {
			return nil, nil, fmt.Errorf("devices[%d].deviceId is required", i)
		}
		if len(device.Metrics) == 0 {
			return nil, nil, fmt.Errorf("devices[%d].metrics must not be empty", i)
		}

		maxGap := uint16(0)
		if device.Address != nil {
			parsedMaxGap, err := optionalUintRange(device.Address, "maxGap", "address.maxGap", 0, 125)
			if err != nil {
				return nil, nil, fmt.Errorf("devices[%d].%w", i, err)
			}
			maxGap = uint16(parsedMaxGap)
		}

		usedAddresses := make(map[modbus.RegType][]addressSpan)
		metricTypes := make(map[string]string, len(device.Metrics))
		for j, metric := range device.Metrics {
			metricID := strings.TrimSpace(metric.Metric)
			if metricID == "" {
				return nil, nil, fmt.Errorf("devices[%d].metrics[%d].metric is required", i, j)
			}
			if metric.ValueType != "number" && metric.ValueType != "boolean" {
				return nil, nil, fmt.Errorf("devices[%d].metrics[%d].valueType must be number or boolean", i, j)
			}
			if _, exists := metricTypes[metricID]; exists {
				return nil, nil, fmt.Errorf("duplicate metric %q for device %q", metricID, deviceID)
			}
			metricTypes[metricID] = metric.ValueType

			registerType, err := parseRegisterType(metric.Mapping["registerType"])
			if err != nil {
				return nil, nil, fmt.Errorf("devices[%d].metrics[%d].mapping.registerType: %w", i, j, err)
			}
			address, err := requiredUintRange(metric.Mapping, "address", "mapping.address", 0, 65535)
			if err != nil {
				return nil, nil, fmt.Errorf("devices[%d].metrics[%d].%w", i, j, err)
			}
			dataType, err := parseDataType(metric.Mapping["dataType"])
			if err != nil {
				return nil, nil, fmt.Errorf("devices[%d].metrics[%d].mapping.dataType %w", i, j, err)
			}
			scale, err := optionalScale(metric.Mapping["scale"])
			if err != nil {
				return nil, nil, fmt.Errorf("devices[%d].metrics[%d].mapping.scale must be a number", i, j)
			}

			byteOrder := modbusByteOrderBADC
			if rawByteOrder, ok := metric.Mapping["byteOrder"]; ok {
				byteOrderStr, ok := rawByteOrder.(string)
				if !ok {
					return nil, nil, fmt.Errorf("devices[%d].metrics[%d].mapping.byteOrder must be a string", i, j)
				}
				switch strings.ToUpper(strings.TrimSpace(byteOrderStr)) {
				case "ABCD":
					byteOrder = modbusByteOrderABCD
				case "CDAB":
					byteOrder = modbusByteOrderCDAB
				case "BADC":
					byteOrder = modbusByteOrderBADC
				case "DCBA":
					byteOrder = modbusByteOrderDCBA
				default:
					return nil, nil, fmt.Errorf("devices[%d].metrics[%d].mapping.byteOrder must be ABCD, CDAB, BADC, or DCBA", i, j)
				}
			}

			length := uint16(1)
			if dataType == modbusDataTypeUint32 || dataType == modbusDataTypeInt32 || dataType == modbusDataTypeFloat32 {
				length = 2
			}

			start := uint16(address)
			end := start + length - 1

			for _, span := range usedAddresses[registerType] {
				spanEnd := span.start + span.length - 1
				if start <= spanEnd && end >= span.start {
					return nil, nil, fmt.Errorf("devices[%d].metrics[%d] address %d overlaps with metric %q", i, j, address, span.metric)
				}
			}
			usedAddresses[registerType] = append(usedAddresses[registerType], addressSpan{metric: metricID, start: start, length: length})

			mappings = append(mappings, modbusMetricMapping{
				deviceID:     deviceID,
				metric:       metricID,
				valueType:    metric.ValueType,
				registerType: registerType,
				address:      uint16(address),
				dataType:     dataType,
				scale:        scale,
				byteOrder:    byteOrder,
				maxGap:       maxGap,
			})
		}

		for j, command := range device.Commands {
			parsed, err := parseModbusCommandMapping(i, j, deviceID, command, mappings)
			if err != nil {
				return nil, nil, err
			}
			commandMappings = append(commandMappings, parsed)
		}
	}

	return mappings, commandMappings, nil
}

func parseModbusCommandMapping(deviceIndex int, commandIndex int, deviceID string, command CommandDefinition, mappings []modbusMetricMapping) (modbusCommandMapping, error) {
	field := fmt.Sprintf("devices[%d].commands[%d]", deviceIndex, commandIndex)
	commandType := strings.TrimSpace(command.Command)
	if commandType == "" {
		return modbusCommandMapping{}, fmt.Errorf("%s.command is required", field)
	}
	if commandType != "set_bool" && commandType != "set_number" {
		return modbusCommandMapping{}, fmt.Errorf("%s.command must be set_bool or set_number", field)
	}

	registerType, err := parseRegisterType(command.Mapping["registerType"])
	if err != nil {
		return modbusCommandMapping{}, fmt.Errorf("%s.mapping.registerType: %w", field, err)
	}
	if registerType != modbus.HOLDING_REGISTER {
		return modbusCommandMapping{}, fmt.Errorf("%s.mapping.registerType must be holding", field)
	}
	address, err := requiredUintRange(command.Mapping, "address", "mapping.address", 0, 65535)
	if err != nil {
		return modbusCommandMapping{}, fmt.Errorf("%s.%w", field, err)
	}

	reportedMetric := strings.TrimSpace(command.ReportedMetric)
	if reportedMetric == "" {
		return modbusCommandMapping{}, fmt.Errorf("%s.reportedMetric is required", field)
	}
	var metricMapping modbusMetricMapping
	var found bool
	for _, m := range mappings {
		if m.deviceID == deviceID && m.metric == reportedMetric {
			metricMapping = m
			found = true
			break
		}
	}
	if !found {
		return modbusCommandMapping{}, fmt.Errorf("%s.reportedMetric must reference a device metric", field)
	}
	valueType := metricMapping.valueType

	min := float64(0)
	max := float64(0)
	switch commandType {
	case "set_bool":
		if command.Min != nil {
			return modbusCommandMapping{}, fmt.Errorf("%s.min is only allowed for set_number", field)
		}
		if command.Max != nil {
			return modbusCommandMapping{}, fmt.Errorf("%s.max is only allowed for set_number", field)
		}
		if valueType != "boolean" {
			return modbusCommandMapping{}, fmt.Errorf("%s.reportedMetric must reference a boolean metric", field)
		}
	case "set_number":
		if valueType != "number" {
			return modbusCommandMapping{}, fmt.Errorf("%s.reportedMetric must reference a number metric", field)
		}
		min, max, err = parseModbusSetNumberCommandRange(field, command.Min, command.Max)
		if err != nil {
			return modbusCommandMapping{}, err
		}
	}

	return modbusCommandMapping{
		deviceID:           deviceID,
		command:            commandType,
		registerType:       registerType,
		address:            uint16(address),
		min:                min,
		max:                max,
		reportedMetric:     reportedMetric,
		reportedMetricType: valueType,
		dataType:           metricMapping.dataType,
		byteOrder:          metricMapping.byteOrder,
	}, nil
}

func parseModbusSetNumberCommandRange(field string, rawMin any, rawMax any) (float64, float64, error) {
	if rawMin == nil {
		return 0, 0, fmt.Errorf("%s.min is required", field)
	}
	if rawMax == nil {
		return 0, 0, fmt.Errorf("%s.max is required", field)
	}

	min, ok := numberAsFloat64(rawMin)
	if !ok {
		return 0, 0, fmt.Errorf("%s.min must be a number", field)
	}
	max, ok := numberAsFloat64(rawMax)
	if !ok {
		return 0, 0, fmt.Errorf("%s.max must be a number", field)
	}
	if min > max {
		return 0, 0, fmt.Errorf("%s.min must be less than or equal to max", field)
	}

	return min, max, nil
}

func parseRegisterType(raw any) (modbus.RegType, error) {
	value, ok := raw.(string)
	if !ok || strings.TrimSpace(value) == "" {
		return 0, fmt.Errorf("registerType is required")
	}

	switch strings.ToLower(strings.TrimSpace(value)) {
	case "input":
		return modbus.INPUT_REGISTER, nil
	case "holding":
		return modbus.HOLDING_REGISTER, nil
	default:
		return 0, fmt.Errorf("registerType must be input or holding")
	}
}

func parseDataType(raw any) (modbusMetricDataType, error) {
	if raw == nil {
		return modbusDataTypeUint16, nil
	}
	value, ok := raw.(string)
	if !ok {
		return "", fmt.Errorf("must be uint16, int16, uint32, int32, or float32")
	}
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "uint16":
		return modbusDataTypeUint16, nil
	case "int16":
		return modbusDataTypeInt16, nil
	case "uint32":
		return modbusDataTypeUint32, nil
	case "int32":
		return modbusDataTypeInt32, nil
	case "float32":
		return modbusDataTypeFloat32, nil
	default:
		return "", fmt.Errorf("must be uint16, int16, uint32, int32, or float32")
	}
}

func convertModbusValue(b []byte, mapping modbusMetricMapping) (any, error) {
	if len(b) < 2 {
		return float64(0), nil
	}

	if mapping.valueType == "boolean" {
		value := uint16(b[0])<<8 | uint16(b[1])
		return value != 0, nil
	}

	var numericValue float64
	switch mapping.dataType {
	case modbusDataTypeUint32, modbusDataTypeInt32, modbusDataTypeFloat32:
		if len(b) < 4 {
			return float64(0), fmt.Errorf("insufficient bytes for 32-bit type")
		}
		var raw uint32
		switch mapping.byteOrder {
		case modbusByteOrderABCD:
			raw = uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
		case modbusByteOrderCDAB:
			raw = uint32(b[2])<<24 | uint32(b[3])<<16 | uint32(b[0])<<8 | uint32(b[1])
		case modbusByteOrderBADC:
			raw = uint32(b[1])<<24 | uint32(b[0])<<16 | uint32(b[3])<<8 | uint32(b[2])
		case modbusByteOrderDCBA:
			raw = uint32(b[3])<<24 | uint32(b[2])<<16 | uint32(b[1])<<8 | uint32(b[0])
		default:
			raw = uint32(b[1])<<24 | uint32(b[0])<<16 | uint32(b[3])<<8 | uint32(b[2]) // Default BADC
		}

		if mapping.dataType == modbusDataTypeFloat32 {
			f := math.Float32frombits(raw)
			if math.IsNaN(float64(f)) || math.IsInf(float64(f), 0) {
				return nil, fmt.Errorf("invalid float32 value: %v", f)
			}
			numericValue = float64(f)
		} else if mapping.dataType == modbusDataTypeInt32 {
			numericValue = float64(int32(raw))
		} else {
			numericValue = float64(raw)
		}
	default:
		value := uint16(b[0])<<8 | uint16(b[1])
		if mapping.dataType == modbusDataTypeInt16 {
			numericValue = float64(int16(value))
		} else {
			numericValue = float64(value)
		}
	}

	return numericValue * mapping.scale, nil
}

func optionalScale(raw any) (float64, error) {
	if raw == nil {
		return 1, nil
	}

	scale, ok := numberAsFloat64(raw)
	if !ok {
		return 0, fmt.Errorf("invalid scale")
	}

	return scale, nil
}

func requiredString(raw map[string]any, key string, field string) (string, error) {
	value, ok := raw[key].(string)
	if !ok || strings.TrimSpace(value) == "" {
		return "", fmt.Errorf("%s is required", field)
	}

	return strings.TrimSpace(value), nil
}

func requiredPositiveUint(raw map[string]any, key string, field string) (uint, error) {
	value, err := requiredUintRange(raw, key, field, 1, 4294967295)
	if err != nil {
		return 0, err
	}

	return uint(value), nil
}

func optionalUintRange(raw map[string]any, key string, field string, min uint, max uint) (uint, error) {
	if _, exists := raw[key]; !exists {
		return 0, nil
	}

	return requiredUintRange(raw, key, field, min, max)
}

func requiredUintRange(raw map[string]any, key string, field string, min uint, max uint) (uint, error) {
	valueRaw, exists := raw[key]
	if !exists {
		return 0, fmt.Errorf("%s is required", field)
	}

	value, ok := numberAsFloat64(valueRaw)
	if !ok || math.Trunc(value) != value {
		return 0, fmt.Errorf("%s must be an integer", field)
	}
	if value < float64(min) || value > float64(max) {
		if min == 1 && max == math.MaxUint32 {
			return 0, fmt.Errorf("%s must be positive", field)
		}
		return 0, fmt.Errorf("%s must be between %d and %d", field, min, max)
	}

	return uint(value), nil
}

func numberAsFloat64(raw any) (float64, bool) {
	switch typed := raw.(type) {
	case int:
		return float64(typed), true
	case int8:
		return float64(typed), true
	case int16:
		return float64(typed), true
	case int32:
		return float64(typed), true
	case int64:
		return float64(typed), true
	case uint:
		return float64(typed), true
	case uint8:
		return float64(typed), true
	case uint16:
		return float64(typed), true
	case uint32:
		return float64(typed), true
	case uint64:
		return float64(typed), true
	case float32:
		return float64(typed), true
	case float64:
		return typed, true
	default:
		return 0, false
	}
}

func modbusReadFaultCode(err error) string {
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return "modbus_timeout"
	}

	return "modbus_read_failed"
}

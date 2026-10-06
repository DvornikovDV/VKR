package cloud

import (
	"context"
	"fmt"
	"strings"
	"sync"
)

type SocketIOClientConfig struct {
	ExpectedEdgeID string
	Transport      Transport
}

type LifecycleHandlers struct {
	OnDisconnect    func(EdgeDisconnect)
	OnConnectError  func(ConnectErrorCode)
	OnProtocolError func(ProtocolError)
}

type ProtocolError struct {
	Event string
	Err   error
}

type SocketIOClient struct {
	expectedEdgeID string
	transport      Transport
	handlers       LifecycleHandlers
	mu             sync.Mutex
	pendingEdgeDis *EdgeDisconnect
	ctxCancel      context.CancelFunc
}

func NewSocketIOClient(cfg SocketIOClientConfig) (*SocketIOClient, error) {
	if cfg.Transport == nil {
		return nil, fmt.Errorf("socket transport is required")
	}
	if strings.TrimSpace(cfg.ExpectedEdgeID) == "" {
		return nil, fmt.Errorf("expected edgeId is required")
	}

	return &SocketIOClient{
		expectedEdgeID: strings.TrimSpace(cfg.ExpectedEdgeID),
		transport:      cfg.Transport,
	}, nil
}

func (c *SocketIOClient) RegisterLifecycleHandlers(handlers LifecycleHandlers) error {
	if handlers.OnDisconnect == nil &&
		handlers.OnConnectError == nil &&
		handlers.OnProtocolError == nil {
		return fmt.Errorf("at least one lifecycle handler is required")
	}

	c.handlers = handlers
	c.transport.OnEdgeDisconnect(func(payload any) {
		event, err := ParseEdgeDisconnect(payload, c.expectedEdgeID)
		if err != nil {
			c.reportProtocolError("edge_disconnect", err)
			return
		}
		c.setPendingEdgeDisconnect(event)
		if c.handlers.OnDisconnect == nil {
			return
		}
		c.handlers.OnDisconnect(event)
	})
	c.transport.OnConnectError(func(err error) {
		if c.handlers.OnConnectError == nil {
			return
		}
		c.handlers.OnConnectError(NormalizeConnectError(err))
	})
	c.transport.OnDisconnect(func(reason string) {
		if c.handlers.OnDisconnect == nil {
			return
		}

		c.handlers.OnDisconnect(c.normalizeOrdinaryDisconnect(reason))
	})

	return nil
}

func (c *SocketIOClient) reportProtocolError(event string, err error) {
	if c.handlers.OnProtocolError == nil {
		return
	}

	c.handlers.OnProtocolError(ProtocolError{
		Event: event,
		Err:   err,
	})
}

func (c *SocketIOClient) Connect(ctx context.Context, auth HandshakeAuth) error {
	if err := auth.Validate(); err != nil {
		return fmt.Errorf("validate handshake auth: %w", err)
	}
	if auth.EdgeID != c.expectedEdgeID {
		return fmt.Errorf("handshake edgeId %q does not match expected edgeId %q", auth.EdgeID, c.expectedEdgeID)
	}
	c.clearPendingEdgeDisconnect()

	err := c.transport.Connect(ctx, auth)
	if err == nil {
		c.mu.Lock()
		if c.ctxCancel != nil {
			c.ctxCancel()
		}
		var watchCtx context.Context
		watchCtx, c.ctxCancel = context.WithCancel(ctx)
		c.mu.Unlock()

		go func() {
			<-watchCtx.Done()
			if ctx.Err() != nil {
				_ = c.transport.Disconnect()
			}
		}()
	}
	return err
}

func (c *SocketIOClient) Disconnect() error {
	c.mu.Lock()
	if c.ctxCancel != nil {
		c.ctxCancel()
		c.ctxCancel = nil
	}
	c.mu.Unlock()
	c.clearPendingEdgeDisconnect()
	return c.transport.Disconnect()
}

func (c *SocketIOClient) EmitTelemetry(payload map[string]any) error {
	return c.transport.Emit("telemetry", payload)
}

func (c *SocketIOClient) EmitCapabilitiesCatalog(catalog EdgeCapabilitiesCatalog) error {
	return c.transport.Emit(string(EdgeEventCapabilitiesCatalog), catalog)
}

func (c *SocketIOClient) EmitAlarmEvent(payload AlarmPayload) error {
	return c.transport.Emit(string(EdgeEventAlarmEvent), payload)
}

func (c *SocketIOClient) OnExecuteCommand(handler func(any)) {
	c.transport.OnExecuteCommand(handler)
}

func (c *SocketIOClient) OnConfigValidate(handler func(any)) {
	c.transport.OnConfigValidate(handler)
}

func (c *SocketIOClient) OnConfigStage(handler func(any)) {
	c.transport.OnConfigStage(handler)
}

// PollingControlTransport is an optional transport capability for polling_control events.
type PollingControlTransport interface {
	OnPollingControl(handler func(any))
}

func (c *SocketIOClient) OnPollingControl(handler func(any)) {
	if pc, ok := c.transport.(PollingControlTransport); ok {
		pc.OnPollingControl(handler)
	}
}

func (c *SocketIOClient) EmitPollingStatus(status EdgePollingStatus) error {
	return c.transport.Emit(string(EdgeEventPollingStatus), status)
}

func (c *SocketIOClient) EmitCommandResult(payload any) error {
	return c.transport.Emit("command_result", payload)
}

func (c *SocketIOClient) EmitConfigValidateResult(result EdgeConfigValidateResult) error {
	return c.transport.Emit(string(EdgeEventConfigValidateResult), result)
}

func (c *SocketIOClient) EmitConfigStageResult(result EdgeConfigStageResult) error {
	return c.transport.Emit(string(EdgeEventConfigStageResult), result)
}

func (c *SocketIOClient) EmitConfigApplied(applied EdgeConfigApplied) error {
	return c.transport.Emit(string(EdgeEventConfigApplied), applied)
}

func (c *SocketIOClient) setPendingEdgeDisconnect(event EdgeDisconnect) {
	c.mu.Lock()
	defer c.mu.Unlock()

	copy := event
	c.pendingEdgeDis = &copy
}

func (c *SocketIOClient) clearPendingEdgeDisconnect() {
	c.mu.Lock()
	defer c.mu.Unlock()

	c.pendingEdgeDis = nil
}

func (c *SocketIOClient) normalizeOrdinaryDisconnect(reason string) EdgeDisconnect {
	normalized := NormalizeSocketDisconnect(reason, c.expectedEdgeID)

	c.mu.Lock()
	defer c.mu.Unlock()

	if normalized.Reason == DisconnectReasonForced && c.pendingEdgeDis != nil {
		normalized.EdgeID = c.pendingEdgeDis.EdgeID
		normalized.Reason = c.pendingEdgeDis.Reason
	}

	c.pendingEdgeDis = nil
	return normalized
}

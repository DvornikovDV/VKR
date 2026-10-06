package runtime

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"edge_server/go_core/internal/cloud"
)

// pollingHarness is a fake polling workload: every start spawns a worker that
// holds resources until its context is cancelled, then releases them and closes done.
type pollingHarness struct {
	mu       sync.Mutex
	contexts []context.Context
	starts   int32
	active   int32
}

func (h *pollingHarness) start(ctx context.Context) (<-chan struct{}, error) {
	h.mu.Lock()
	h.contexts = append(h.contexts, ctx)
	h.mu.Unlock()
	atomic.AddInt32(&h.starts, 1)
	atomic.AddInt32(&h.active, 1)

	done := make(chan struct{})
	go func() {
		<-ctx.Done()
		atomic.AddInt32(&h.active, -1) // resources (ports) released
		close(done)
	}()
	return done, nil
}

func (h *pollingHarness) context(i int) context.Context {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.contexts[i]
}

func TestRunnerStopPollingCancelsContextAndStartReinitializes(t *testing.T) {
	h := &pollingHarness{}
	runner := New()
	if err := runner.BindPolling(h.start, true); err != nil {
		t.Fatalf("BindPolling: %v", err)
	}
	if !runner.PollingActive() || atomic.LoadInt32(&h.starts) != 1 {
		t.Fatalf("expected polling to start on bootstrap when enabled; starts=%d", h.starts)
	}
	first := h.context(0)

	runner.StopPolling()

	if first.Err() == nil {
		t.Fatal("StopPolling must cancel the polling context")
	}
	if got := atomic.LoadInt32(&h.active); got != 0 {
		t.Fatalf("StopPolling must wait for workers to release resources; active=%d", got)
	}
	if runner.PollingActive() {
		t.Fatal("polling must be inactive after StopPolling")
	}

	if err := runner.StartPolling(); err != nil {
		t.Fatalf("StartPolling: %v", err)
	}
	second := h.context(1)
	if second.Err() != nil {
		t.Fatal("restarted polling context must be live")
	}
	if second == first {
		t.Fatal("StartPolling must create a fresh isolated context")
	}

	// Idempotent start: no second worker set while one is running.
	if err := runner.StartPolling(); err != nil {
		t.Fatalf("repeated StartPolling: %v", err)
	}
	if got := atomic.LoadInt32(&h.starts); got != 2 {
		t.Fatalf("repeated StartPolling must not spawn workers; starts=%d", got)
	}

	runner.StopPolling()
	if got := atomic.LoadInt32(&h.active); got != 0 {
		t.Fatalf("active workers after final stop = %d", got)
	}
}

func TestRunnerBindPollingDisabledDoesNotStartWorkers(t *testing.T) {
	h := &pollingHarness{}
	runner := New()
	if err := runner.BindPolling(h.start, false); err != nil {
		t.Fatalf("BindPolling: %v", err)
	}
	if runner.PollingActive() || atomic.LoadInt32(&h.starts) != 0 {
		t.Fatalf("bootstrap with pollingEnabled=false must not start polling; starts=%d", h.starts)
	}
	if err := runner.StartPolling(); err != nil {
		t.Fatalf("StartPolling: %v", err)
	}
	if !runner.PollingActive() {
		t.Fatal("explicit StartPolling must start polling")
	}
	runner.StopPolling()
}

func TestRunnerConcurrentStartStopLeavesNoLeakedWorkers(t *testing.T) {
	h := &pollingHarness{}
	runner := New()
	if err := runner.BindPolling(h.start, false); err != nil {
		t.Fatalf("BindPolling: %v", err)
	}

	var wg sync.WaitGroup
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if i%2 == 0 {
				_ = runner.StartPolling()
			} else {
				runner.StopPolling()
			}
		}(i)
	}
	wg.Wait()
	runner.StopPolling()

	deadline := time.Now().Add(time.Second)
	for atomic.LoadInt32(&h.active) != 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if got := atomic.LoadInt32(&h.active); got != 0 {
		t.Fatalf("leaked polling workers: %d", got)
	}
}

type pollingTestExecutor struct{}

func (pollingTestExecutor) ExecuteCommand(context.Context, CommandExecutionRequest) (CommandExecutionResult, error) {
	return CommandExecutionResult{}, nil
}

type pollingStatusSink struct {
	mu       sync.Mutex
	statuses []cloud.EdgePollingStatus
}

func (s *pollingStatusSink) EmitPollingStatus(status cloud.EdgePollingStatus) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.statuses = append(s.statuses, status)
	return nil
}

func TestCommandBridgePollingControlStopsAndStartsRunnerAndConfirms(t *testing.T) {
	h := &pollingHarness{}
	runner := New()
	if err := runner.BindPolling(h.start, true); err != nil {
		t.Fatalf("BindPolling: %v", err)
	}
	bridge, err := NewCommandBridge(CommandBridgeConfig{EdgeID: "edge-1", Executor: pollingTestExecutor{}})
	if err != nil {
		t.Fatalf("NewCommandBridge: %v", err)
	}
	sink := &pollingStatusSink{}

	bridge.HandlePollingControl(map[string]any{"edgeId": "edge-1", "action": "stop"}, runner, sink)
	if runner.PollingActive() || h.context(0).Err() == nil {
		t.Fatal("polling_control stop must cancel the polling context")
	}

	bridge.HandlePollingControl(map[string]any{"edgeId": "edge-1", "action": "start"}, runner, sink)
	if !runner.PollingActive() {
		t.Fatal("polling_control start must restart polling")
	}

	// Mismatched edge must be ignored without state change or confirmation.
	bridge.HandlePollingControl(map[string]any{"edgeId": "other", "action": "stop"}, runner, sink)
	if !runner.PollingActive() {
		t.Fatal("polling_control for another edge must be ignored")
	}

	sink.mu.Lock()
	defer sink.mu.Unlock()
	if len(sink.statuses) != 2 ||
		sink.statuses[0].PollingEnabled || sink.statuses[1].PollingEnabled == false ||
		sink.statuses[0].EdgeID != "edge-1" {
		t.Fatalf("unexpected confirmations: %+v", sink.statuses)
	}
	runner.StopPolling()
}

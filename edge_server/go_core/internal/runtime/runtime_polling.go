package runtime

import (
	"context"
	"errors"
	"log"
	"time"
)

// PollingStartFunc launches the polling workload bound to ctx. The returned channel
// MUST be closed only after all workers exited and device resources (ports/sockets)
// were released, which must happen once ctx is cancelled.
type PollingStartFunc func(ctx context.Context) (<-chan struct{}, error)

const pollingStopTimeout = 10 * time.Second

var ErrPollingNotBound = errors.New("runtime polling is not bound")

// BindPolling registers the polling workload and honors the desired state received
// from the Cloud bootstrap: workers start only when initialEnabled is true.
func (r *Runner) BindPolling(start PollingStartFunc, initialEnabled bool) error {
	if start == nil {
		return errors.New("polling start function is required")
	}

	r.pollingMu.Lock()
	if r.pollingStart != nil {
		r.pollingMu.Unlock()
		return errors.New("runtime polling is already bound")
	}
	r.pollingStart = start
	r.pollingMu.Unlock()

	if initialEnabled {
		return r.StartPolling()
	}
	return nil
}

// StartPolling starts polling in a fresh isolated context. It is a no-op while polling is active.
func (r *Runner) StartPolling() error {
	r.pollingMu.Lock()
	defer r.pollingMu.Unlock()

	if r.pollingStart == nil {
		return ErrPollingNotBound
	}
	if r.pollingCancel != nil {
		return nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	done, err := r.pollingStart(ctx)
	if err != nil {
		cancel()
		return err
	}

	r.pollingCancel = cancel
	r.pollingDone = done
	return nil
}

// StopPolling cancels the polling context and waits until workers released their resources.
// It never terminates the runner itself. It is a no-op while polling is inactive.
func (r *Runner) StopPolling() {
	r.pollingMu.Lock()
	defer r.pollingMu.Unlock()

	if r.pollingCancel == nil {
		return
	}

	r.pollingCancel()
	if r.pollingDone != nil {
		select {
		case <-r.pollingDone:
		case <-time.After(pollingStopTimeout):
			log.Printf("[runtime] polling workers did not stop within %s", pollingStopTimeout)
		}
	}
	r.pollingCancel = nil
	r.pollingDone = nil
}

// PollingActive reports whether a polling context is currently running.
func (r *Runner) PollingActive() bool {
	r.pollingMu.Lock()
	defer r.pollingMu.Unlock()

	return r.pollingCancel != nil
}

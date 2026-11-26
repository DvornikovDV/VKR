package runtime

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"edge_server/go_core/internal/cloud"
	"edge_server/go_core/internal/state"
)

type tokenRefreshTransport struct {
	mu             sync.Mutex
	connectCh      chan cloud.HandshakeAuth
	disconnectCh   chan string
	connectResults []scriptedConnectResult
	onConnectError func(error)
	emitted        chan emittedTransportEvent
}

func newTokenRefreshTransport(results ...scriptedConnectResult) *tokenRefreshTransport {
	return &tokenRefreshTransport{
		connectCh:      make(chan cloud.HandshakeAuth, 16),
		disconnectCh:   make(chan string, 8),
		connectResults: results,
		emitted:        make(chan emittedTransportEvent, 16),
	}
}

func (f *tokenRefreshTransport) Connect(ctx context.Context, auth cloud.HandshakeAuth) error {
	select {
	case f.connectCh <- auth:
	default:
	}

	f.mu.Lock()
	var result scriptedConnectResult
	if len(f.connectResults) > 0 {
		result = f.connectResults[0]
		f.connectResults = f.connectResults[1:]
	}
	onErr := f.onConnectError
	f.mu.Unlock()

	var connectErr cloud.ConnectError
	if result.err != nil && onErr != nil && errors.As(result.err, &connectErr) {
		onErr(result.err)
	}
	if result.err != nil {
		return result.err
	}
	return nil
}

func (f *tokenRefreshTransport) Disconnect() error                    { return nil }
func (f *tokenRefreshTransport) Emit(event string, payload any) error { return nil }
func (f *tokenRefreshTransport) OnEdgeDisconnect(handler func(any))   {}
func (f *tokenRefreshTransport) OnExecuteCommand(handler func(any))   {}
func (f *tokenRefreshTransport) OnConfigValidate(handler func(any))   {}
func (f *tokenRefreshTransport) OnConfigStage(handler func(any))      {}
func (f *tokenRefreshTransport) OnConnect(handler func() error)       {}
func (f *tokenRefreshTransport) OnConnectError(handler func(error)) {
	f.mu.Lock()
	f.onConnectError = handler
	f.mu.Unlock()
}
func (f *tokenRefreshTransport) OnDisconnect(handler func(string)) {
	go func() {
		for reason := range f.disconnectCh {
			handler(reason)
		}
	}()
}

func waitForHandshakeAuth(t *testing.T, ch <-chan cloud.HandshakeAuth) cloud.HandshakeAuth {
	t.Helper()
	select {
	case auth := <-ch:
		return auth
	case <-time.After(time.Second):
		t.Fatal("timeout waiting for transport Connect handshake")
		return cloud.HandshakeAuth{}
	}
}

func newTestTokenRunner(t *testing.T, transport cloud.Transport, baseDelay time.Duration) *Runner {
	t.Helper()
	runner := New()
	runner.transport = transport
	if err := runner.BindReconnectPolicy(mustReconnectPolicy(t, ReconnectPolicyConfig{
		BaseDelay:   baseDelay,
		MaxDelay:    baseDelay * 2,
		MaxAttempts: 0,
	})); err != nil {
		t.Fatalf("bind reconnect policy: %v", err)
	}
	NewBootstrapSession(runner)
	if err := runner.LoadSessionToken("edge-1", "initial-token"); err != nil {
		t.Fatalf("load initial session token: %v", err)
	}
	return runner
}

func TestRunner_TokenRefresh_RecoversFromInvalidCredentialWithBackoff(t *testing.T) {
	transport := newTokenRefreshTransport(
		scriptedConnectResult{err: cloud.ConnectError{Code: cloud.ConnectErrorInvalidCredential}},
		scriptedConnectResult{},
	)
	runner := newTestTokenRunner(t, transport, 25*time.Millisecond)

	refreshCalls := 0
	if err := runner.BindSessionTokenRefresher(func(ctx context.Context) (string, error) {
		refreshCalls++
		return "refreshed-token", nil
	}); err != nil {
		t.Fatalf("bind session token refresher: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- runner.Run(ctx)
	}()

	firstAuth := waitForHandshakeAuth(t, transport.connectCh)
	if firstAuth.SessionToken != "initial-token" {
		t.Fatalf("expected initial handshake to use initial-token, got %q", firstAuth.SessionToken)
	}
	firstAttemptAt := time.Now()

	secondAuth := waitForHandshakeAuth(t, transport.connectCh)
	if elapsed := time.Since(firstAttemptAt); elapsed < 15*time.Millisecond {
		t.Fatalf("expected reconnect backoff before token refresh retry, elapsed=%s", elapsed)
	}
	if secondAuth.SessionToken != "refreshed-token" {
		t.Fatalf("expected retry handshake to use refreshed-token, got %q", secondAuth.SessionToken)
	}
	if refreshCalls != 1 {
		t.Fatalf("expected 1 token refresh call, got %d", refreshCalls)
	}

	waitForRuntimeStateCondition(t, runner, func(s SessionStateSnapshot) bool {
		return s.SessionState == state.SessionStateTrusted &&
			s.Connected &&
			s.SessionToken != nil && *s.SessionToken == "refreshed-token"
	})

	cancel()
	select {
	case err := <-runDone:
		if err != nil {
			t.Fatalf("expected clean shutdown, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("timeout waiting for Runner.Run shutdown")
	}
}

func TestRunner_TokenRefresh_RefreshesAfterDisconnect(t *testing.T) {
	transport := newTokenRefreshTransport(
		scriptedConnectResult{},
		scriptedConnectResult{},
	)
	runner := newTestTokenRunner(t, transport, 5*time.Millisecond)

	if err := runner.BindSessionTokenRefresher(func(ctx context.Context) (string, error) {
		return "post-disconnect-token", nil
	}); err != nil {
		t.Fatalf("bind session token refresher: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- runner.Run(ctx)
	}()

	firstAuth := waitForHandshakeAuth(t, transport.connectCh)
	if firstAuth.SessionToken != "initial-token" {
		t.Fatalf("expected initial-token, got %q", firstAuth.SessionToken)
	}
	waitForRuntimeStateCondition(t, runner, func(s SessionStateSnapshot) bool {
		return s.SessionState == state.SessionStateTrusted && s.Connected
	})

	transport.disconnectCh <- "transport close"

	secondAuth := waitForHandshakeAuth(t, transport.connectCh)
	if secondAuth.SessionToken != "post-disconnect-token" {
		t.Fatalf("expected refreshed token after disconnect, got %q", secondAuth.SessionToken)
	}

	cancel()
	select {
	case err := <-runDone:
		if err != nil {
			t.Fatalf("expected clean shutdown, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("timeout waiting for Runner.Run shutdown")
	}
}

func TestRunner_TokenRefresh_HaltsCleanlyOnTerminalRefreshErrors(t *testing.T) {
	cases := []struct {
		name                 string
		refreshErr           error
		wantCredentialStatus state.CredentialStatus
		wantAuthOutcome      state.AuthOutcome
	}{
		{
			name:                 "blocked",
			refreshErr:           ErrEdgeBlocked,
			wantCredentialStatus: state.CredentialStatusBlocked,
			wantAuthOutcome:      state.AuthOutcomeBlocked,
		},
		{
			name:                 "edge_not_found",
			refreshErr:           ErrEdgeNotFound,
			wantCredentialStatus: state.CredentialStatusRejected,
			wantAuthOutcome:      state.AuthOutcomeEdgeNotFound,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			transport := newTokenRefreshTransport(
				scriptedConnectResult{err: cloud.ConnectError{Code: cloud.ConnectErrorInvalidCredential}},
			)
			runner := newTestTokenRunner(t, transport, 5*time.Millisecond)

			if err := runner.BindSessionTokenRefresher(func(ctx context.Context) (string, error) {
				return "", tc.refreshErr
			}); err != nil {
				t.Fatalf("bind session token refresher: %v", err)
			}

			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()

			runDone := make(chan error, 1)
			go func() {
				runDone <- runner.Run(ctx)
			}()

			waitForHandshakeAuth(t, transport.connectCh)
			waitForRuntimeStateCondition(t, runner, func(s SessionStateSnapshot) bool {
				return s.SessionState == state.SessionStateOperatorActionRequired &&
					s.CredentialStatus == tc.wantCredentialStatus &&
					s.AuthOutcome == tc.wantAuthOutcome &&
					!s.RetryEligible
			})

			select {
			case auth := <-transport.connectCh:
				t.Fatalf("expected no reconnect attempt after terminal refresh rejection, got %+v", auth)
			case <-time.After(50 * time.Millisecond):
			}

			cancel()
			select {
			case err := <-runDone:
				if err != nil {
					t.Fatalf("expected clean shutdown after terminal refresh error, got %v", err)
				}
			case <-time.After(time.Second):
				t.Fatal("timeout waiting for Runner.Run shutdown")
			}
		})
	}
}

func TestRunner_TokenRefresh_CancelsInFlightRefreshOnContextCancel(t *testing.T) {
	transport := newTokenRefreshTransport(
		scriptedConnectResult{err: cloud.ConnectError{Code: cloud.ConnectErrorInvalidCredential}},
	)
	runner := newTestTokenRunner(t, transport, 5*time.Millisecond)

	refreshStarted := make(chan struct{}, 1)
	refreshCanceled := make(chan struct{}, 1)
	if err := runner.BindSessionTokenRefresher(func(ctx context.Context) (string, error) {
		select {
		case refreshStarted <- struct{}{}:
		default:
		}
		<-ctx.Done()
		select {
		case refreshCanceled <- struct{}{}:
		default:
		}
		return "", ctx.Err()
	}); err != nil {
		t.Fatalf("bind session token refresher: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	runDone := make(chan error, 1)
	go func() {
		runDone <- runner.Run(ctx)
	}()

	waitForHandshakeAuth(t, transport.connectCh)

	select {
	case <-refreshStarted:
	case <-time.After(time.Second):
		t.Fatal("timeout waiting for in-flight token refresh to start")
	}

	cancel()

	select {
	case <-refreshCanceled:
	case <-time.After(time.Second):
		t.Fatal("expected appCtx cancellation to cancel in-flight SessionTokenRefresher")
	}

	select {
	case err := <-runDone:
		if err != nil {
			t.Fatalf("expected clean shutdown on cancelled refresh, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("timeout waiting for Runner.Run to exit after refresh cancellation")
	}
}

func TestRunner_TokenRefresh_StandaloneInvalidCredentialRemainsTerminal(t *testing.T) {
	transport := newTokenRefreshTransport(
		scriptedConnectResult{err: cloud.ConnectError{Code: cloud.ConnectErrorInvalidCredential}},
	)
	runner := New()
	runner.transport = transport
	if err := runner.BindReconnectPolicy(mustReconnectPolicy(t, ReconnectPolicyConfig{
		BaseDelay:   5 * time.Millisecond,
		MaxDelay:    10 * time.Millisecond,
		MaxAttempts: 0,
	})); err != nil {
		t.Fatalf("bind reconnect policy: %v", err)
	}
	NewBootstrapSession(runner)
	if err := runner.LoadPersistentCredential("edge-1", 1, "standalone-secret"); err != nil {
		t.Fatalf("load persistent credential: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- runner.Run(ctx)
	}()

	waitForHandshakeAuth(t, transport.connectCh)
	waitForRuntimeStateCondition(t, runner, func(s SessionStateSnapshot) bool {
		return s.SessionState == state.SessionStateOperatorActionRequired &&
			s.CredentialStatus == state.CredentialStatusRejected &&
			s.AuthOutcome == state.AuthOutcomeInvalidCredential &&
			!s.RetryEligible
	})

	select {
	case auth := <-transport.connectCh:
		t.Fatalf("expected standalone invalid_credential to remain terminal, got retry %+v", auth)
	case <-time.After(50 * time.Millisecond):
	}

	cancel()
	select {
	case err := <-runDone:
		if err != nil {
			t.Fatalf("expected clean shutdown, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("timeout waiting for Runner.Run shutdown")
	}
}

func TestRunner_TokenRefresh_TransientErrorBacksOffAndRecovers(t *testing.T) {
	transport := newTokenRefreshTransport(
		scriptedConnectResult{err: cloud.ConnectError{Code: cloud.ConnectErrorInvalidCredential}},
		scriptedConnectResult{},
	)
	runner := newTestTokenRunner(t, transport, 25*time.Millisecond)

	var (
		mu          sync.Mutex
		refreshCall int
		callTimes   []time.Time
	)
	if err := runner.BindSessionTokenRefresher(func(ctx context.Context) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		refreshCall++
		callTimes = append(callTimes, time.Now())
		if refreshCall == 1 {
			return "", errors.New("unexpected status code: 503")
		}
		return "recovered-after-transient-token", nil
	}); err != nil {
		t.Fatalf("bind session token refresher: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- runner.Run(ctx)
	}()

	firstAuth := waitForHandshakeAuth(t, transport.connectCh)
	if firstAuth.SessionToken != "initial-token" {
		t.Fatalf("expected initial-token, got %q", firstAuth.SessionToken)
	}

	waitForRuntimeStateCondition(t, runner, func(s SessionStateSnapshot) bool {
		return s.SessionState == state.SessionStateRetryWait && s.RetryEligible
	})

	secondAuth := waitForHandshakeAuth(t, transport.connectCh)
	if secondAuth.SessionToken != "recovered-after-transient-token" {
		t.Fatalf("expected recovered-after-transient-token, got %q", secondAuth.SessionToken)
	}

	mu.Lock()
	calls := refreshCall
	var gap time.Duration
	if len(callTimes) >= 2 {
		gap = callTimes[1].Sub(callTimes[0])
	}
	mu.Unlock()
	if calls != 2 {
		t.Fatalf("expected 2 refresh calls, got %d", calls)
	}
	if gap < 15*time.Millisecond {
		t.Fatalf("expected backoff between transient refresh failure and retry, gap=%s", gap)
	}

	waitForRuntimeStateCondition(t, runner, func(s SessionStateSnapshot) bool {
		return s.SessionState == state.SessionStateTrusted && s.Connected
	})

	cancel()
	select {
	case err := <-runDone:
		if err != nil {
			t.Fatalf("expected clean shutdown, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("timeout waiting for Runner.Run shutdown")
	}
}

func TestRunner_TokenRefresh_EmptyTokenFromRefresherDoesNotTightLoop(t *testing.T) {
	transport := newTokenRefreshTransport(
		scriptedConnectResult{err: cloud.ConnectError{Code: cloud.ConnectErrorInvalidCredential}},
		scriptedConnectResult{},
	)
	runner := newTestTokenRunner(t, transport, 25*time.Millisecond)

	var (
		mu          sync.Mutex
		refreshCall int
		callTimes   []time.Time
	)
	if err := runner.BindSessionTokenRefresher(func(ctx context.Context) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		refreshCall++
		callTimes = append(callTimes, time.Now())
		if refreshCall == 1 {
			return "   ", nil
		}
		return "non-empty-token", nil
	}); err != nil {
		t.Fatalf("bind session token refresher: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- runner.Run(ctx)
	}()

	waitForHandshakeAuth(t, transport.connectCh)

	secondAuth := waitForHandshakeAuth(t, transport.connectCh)
	if secondAuth.SessionToken != "non-empty-token" {
		t.Fatalf("expected non-empty-token after retry, got %q", secondAuth.SessionToken)
	}

	mu.Lock()
	calls := refreshCall
	var gap time.Duration
	if len(callTimes) >= 2 {
		gap = callTimes[1].Sub(callTimes[0])
	}
	mu.Unlock()
	if calls != 2 {
		t.Fatalf("expected 2 refresh calls without tight loop, got %d", calls)
	}
	if gap < 15*time.Millisecond {
		t.Fatalf("expected backoff after empty refreshed token, gap=%s", gap)
	}

	cancel()
	select {
	case err := <-runDone:
		if err != nil {
			t.Fatalf("expected clean shutdown, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("timeout waiting for Runner.Run shutdown")
	}
}

func waitForRuntimeStateCondition(t *testing.T, runner *Runner, matches func(SessionStateSnapshot) bool) {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if matches(runner.StateSnapshot()) {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timeout waiting for runtime state condition; last=%+v", runner.StateSnapshot())
}

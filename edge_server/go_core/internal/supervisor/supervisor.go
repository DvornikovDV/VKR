package supervisor

import (
	"context"
	"crypto/subtle"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"edge_server/go_core/internal/edgeconfig"
)

const (
	defaultInternalHost     = "127.0.0.1"
	defaultInternalPort     = "8081"
	defaultFetchMaxAttempts = 5
	defaultFetchBaseDelay   = 250 * time.Millisecond
	internalShutdownTimeout = 3 * time.Second
)

type ProcessSpawner func(ctx context.Context, cfgRaw []byte, edgeID, sessionToken string, pollingEnabled bool) (context.CancelFunc, error)

type Supervisor struct {
	mu          sync.Mutex
	cloudClient CloudClient
	vpsNodeID   string
	infraToken  string
	spawner     ProcessSpawner

	fetchMaxAttempts int
	fetchBaseDelay   time.Duration

	internalServer *http.Server
	cancels        map[string]context.CancelFunc
}

func New(cloudClient CloudClient, vpsNodeID, infraToken string, spawner ProcessSpawner) *Supervisor {
	return &Supervisor{
		cloudClient:      cloudClient,
		vpsNodeID:        vpsNodeID,
		infraToken:       infraToken,
		spawner:          spawner,
		fetchMaxAttempts: defaultFetchMaxAttempts,
		fetchBaseDelay:   defaultFetchBaseDelay,
		cancels:          make(map[string]context.CancelFunc),
	}
}

// SetFetchRetryPolicy overrides startup config fetch retry settings (intended for tests).
func (s *Supervisor) SetFetchRetryPolicy(maxAttempts int, baseDelay time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if maxAttempts > 0 {
		s.fetchMaxAttempts = maxAttempts
	}
	if baseDelay >= 0 {
		s.fetchBaseDelay = baseDelay
	}
}

func resolveInternalListenAddr() string {
	host := strings.TrimSpace(os.Getenv("SUPERVISOR_INTERNAL_HOST"))
	if host == "" {
		host = defaultInternalHost
	}
	port := strings.TrimSpace(os.Getenv("SUPERVISOR_INTERNAL_PORT"))
	if port == "" {
		port = defaultInternalPort
	}
	return net.JoinHostPort(host, port)
}

func (s *Supervisor) fetchConfigsWithRetry(ctx context.Context) (*NodeConfigsResponseDTO, error) {
	attempts := s.fetchMaxAttempts
	if attempts <= 0 {
		attempts = 1
	}
	delay := s.fetchBaseDelay
	if delay <= 0 {
		delay = time.Millisecond
	}

	var lastErr error
	for attempt := 1; attempt <= attempts; attempt++ {
		resp, err := s.cloudClient.FetchConfigs(ctx, s.vpsNodeID, s.infraToken)
		if err == nil {
			return resp, nil
		}
		lastErr = err
		if attempt == attempts {
			break
		}

		log.Printf("supervisor: fetch configs attempt %d/%d failed: %v; retrying in %s", attempt, attempts, err, delay)
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		case <-timer.C:
		}
		delay *= 2
	}

	return nil, lastErr
}

func (s *Supervisor) Start(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	resp, err := s.fetchConfigsWithRetry(ctx)
	if err != nil {
		return fmt.Errorf("fetch assigned configs: %w", err)
	}

	for _, cfgDTO := range resp.Configs {
		token, ok := resp.Tokens[cfgDTO.EdgeID]
		if !ok {
			log.Printf("supervisor: no session token provided for edgeId %q", cfgDTO.EdgeID)
			continue
		}

		cancel, err := s.spawner(ctx, []byte(cfgDTO.Config), cfgDTO.EdgeID, token, cfgDTO.IsPollingEnabled())
		if err != nil {
			log.Printf("supervisor: failed to spawn process for edgeId %q: %v", cfgDTO.EdgeID, err)
			continue
		}

		s.cancels[cfgDTO.EdgeID] = cancel
		log.Printf("supervisor: spawned process for edgeId %q", cfgDTO.EdgeID)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("DELETE /api/internal/supervisor/stop/{edgeId}", s.requireInfraAuth(func(w http.ResponseWriter, r *http.Request) {
		edgeID := r.PathValue("edgeId")
		if edgeID == "" {
			http.Error(w, "missing edgeId", http.StatusBadRequest)
			return
		}

		s.mu.Lock()
		defer s.mu.Unlock()
		if cancel, ok := s.cancels[edgeID]; ok {
			cancel()
			delete(s.cancels, edgeID)
			log.Printf("supervisor: stopped process for edgeId %q via internal API", edgeID)
			w.WriteHeader(http.StatusOK)
		} else {
			http.Error(w, "edgeId not found", http.StatusNotFound)
		}
	}))

	mux.HandleFunc("POST /api/internal/supervisor/apply/{edgeId}", s.requireInfraAuth(func(w http.ResponseWriter, r *http.Request) {
		edgeID := r.PathValue("edgeId")
		if edgeID == "" {
			http.Error(w, "missing edgeId", http.StatusBadRequest)
			return
		}

		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "failed to read body", http.StatusBadRequest)
			return
		}

		if _, err := edgeconfig.ValidateBusinessConfig(body); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		token := r.Header.Get("X-Session-Token")
		if token == "" {
			http.Error(w, "missing X-Session-Token header", http.StatusBadRequest)
			return
		}

		pollingEnabledHeader := r.Header.Get("X-Polling-Enabled")
		pollingEnabled := true
		if pollingEnabledHeader == "false" {
			pollingEnabled = false
		}

		s.mu.Lock()
		defer s.mu.Unlock()

		if cancel, ok := s.cancels[edgeID]; ok {
			cancel()
			delete(s.cancels, edgeID)
			log.Printf("supervisor: stopped existing process for edgeId %q", edgeID)
		}

		// Launch the new process using context.Background() so it outlives the HTTP request
		cancelFunc, err := s.spawner(context.Background(), body, edgeID, token, pollingEnabled)
		if err != nil {
			http.Error(w, fmt.Sprintf("failed to spawn: %v", err), http.StatusInternalServerError)
			return
		}

		s.cancels[edgeID] = cancelFunc
		log.Printf("supervisor: spawned process for edgeId %q via apply", edgeID)
		w.WriteHeader(http.StatusOK)
	}))

	s.internalServer = &http.Server{
		Addr:    resolveInternalListenAddr(),
		Handler: mux,
	}

	go func() {
		log.Printf("supervisor: starting internal API on %s", s.internalServer.Addr)
		if err := s.internalServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Printf("supervisor: internal API server error: %v", err)
		}
	}()

	return nil
}

func (s *Supervisor) Stop() error {
	s.mu.Lock()
	server := s.internalServer
	cancels := make(map[string]context.CancelFunc, len(s.cancels))
	for edgeID, cancel := range s.cancels {
		cancels[edgeID] = cancel
		delete(s.cancels, edgeID)
	}
	s.mu.Unlock()

	if server != nil {
		shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), internalShutdownTimeout)
		if err := server.Shutdown(shutdownCtx); err != nil && err != http.ErrServerClosed {
			log.Printf("supervisor: error shutting down internal API: %v", err)
		}
		cancelShutdown()
	}

	for edgeID, cancel := range cancels {
		cancel()
		log.Printf("supervisor: stopped process for edgeId %q", edgeID)
	}

	return nil
}

func (s *Supervisor) requireInfraAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.infraToken == "" {
			http.Error(w, "internal auth not configured", http.StatusInternalServerError)
			return
		}

		const bearerPrefix = "Bearer "
		authHeader := r.Header.Get("Authorization")
		if !strings.HasPrefix(authHeader, bearerPrefix) {
			http.Error(w, "missing or malformed Authorization header", http.StatusUnauthorized)
			return
		}

		token := strings.TrimPrefix(authHeader, bearerPrefix)
		if strings.TrimSpace(token) == "" {
			http.Error(w, "missing or malformed Authorization header", http.StatusUnauthorized)
			return
		}

		if subtle.ConstantTimeCompare([]byte(token), []byte(s.infraToken)) != 1 {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}

		next(w, r)
	}
}

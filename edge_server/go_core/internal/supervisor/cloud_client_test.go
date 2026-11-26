package supervisor_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"edge_server/go_core/internal/supervisor"
)

func TestHTTPCloudClient_FetchConfigs(t *testing.T) {
	mockNodeID := "test-node"
	mockToken := "test-token"

	t.Run("success", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet {
				t.Errorf("expected method GET, got %s", r.Method)
			}
			expectedPath := "/api/internal/edge-nodes/" + mockNodeID + "/configs"
			if r.URL.Path != expectedPath {
				t.Errorf("expected path %s, got %s", expectedPath, r.URL.Path)
			}
			if auth := r.Header.Get("Authorization"); auth != "Bearer "+mockToken {
				t.Errorf("expected Authorization header 'Bearer %s', got '%s'", mockToken, auth)
			}

			w.WriteHeader(http.StatusOK)
			w.Write([]byte(`{
				"configs": [
					{
						"nodeId": "test-node",
						"edgeId": "edge-1",
						"config": "{\"some\": \"data\"}"
					}
				],
				"tokens": {
					"edge-1": "session-token"
				}
			}`))
		}))
		defer server.Close()

		client := supervisor.NewHTTPCloudClient(server.URL)
		resp, err := client.FetchConfigs(context.Background(), mockNodeID, mockToken)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}

		if len(resp.Configs) != 1 {
			t.Fatalf("expected 1 config, got %d", len(resp.Configs))
		}
		if resp.Configs[0].EdgeID != "edge-1" {
			t.Errorf("expected edgeId edge-1, got %s", resp.Configs[0].EdgeID)
		}

		var configData map[string]interface{}
		if err := json.Unmarshal([]byte(resp.Configs[0].Config), &configData); err != nil {
			t.Fatalf("failed to unmarshal config: %v", err)
		}
		if configData["some"] != "data" {
			t.Errorf("expected config some=data, got %v", configData["some"])
		}

		if resp.Tokens["edge-1"] != "session-token" {
			t.Errorf("expected token session-token, got %s", resp.Tokens["edge-1"])
		}
	})

	t.Run("non-200 status", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusInternalServerError)
		}))
		defer server.Close()

		client := supervisor.NewHTTPCloudClient(server.URL)
		_, err := client.FetchConfigs(context.Background(), mockNodeID, mockToken)
		if err == nil {
			t.Fatal("expected error for non-200 status, got nil")
		}
	})
}

func TestHTTPCloudClient_RefreshSessionToken(t *testing.T) {
	const (
		mockNodeID = "vps-node-1"
		mockToken  = "infra-secret-token"
		mockEdgeID = "edge-42"
	)

	t.Run("200 returns session token and sends POST with bearer auth", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost {
				t.Errorf("expected method POST, got %s", r.Method)
			}
			expectedPath := "/api/internal/edge-nodes/" + mockNodeID + "/tokens/" + mockEdgeID
			if r.URL.Path != expectedPath {
				t.Errorf("expected path %s, got %s", expectedPath, r.URL.Path)
			}
			if auth := r.Header.Get("Authorization"); auth != "Bearer "+mockToken {
				t.Errorf("expected Authorization header 'Bearer %s', got %q", mockToken, auth)
			}

			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"sessionToken":"fresh-session-token"}`))
		}))
		defer server.Close()

		client := supervisor.NewHTTPCloudClient(server.URL)
		token, err := client.RefreshSessionToken(context.Background(), mockNodeID, mockToken, mockEdgeID)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if token != "fresh-session-token" {
			t.Fatalf("expected token fresh-session-token, got %q", token)
		}
	})

	t.Run("403 with blocked code returns ErrEdgeBlocked", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"Edge server is blocked","code":"blocked"}`))
		}))
		defer server.Close()

		client := supervisor.NewHTTPCloudClient(server.URL)
		_, err := client.RefreshSessionToken(context.Background(), mockNodeID, mockToken, mockEdgeID)
		if !errors.Is(err, supervisor.ErrEdgeBlocked) {
			t.Fatalf("expected ErrEdgeBlocked, got %v", err)
		}
		if errors.Is(err, supervisor.ErrEdgeNotFound) {
			t.Fatalf("did not expect ErrEdgeNotFound, got %v", err)
		}
	})

	t.Run("403 without blocked code is retryable non-domain error", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"Forbidden"}`))
		}))
		defer server.Close()

		client := supervisor.NewHTTPCloudClient(server.URL)
		_, err := client.RefreshSessionToken(context.Background(), mockNodeID, mockToken, mockEdgeID)
		if err == nil {
			t.Fatal("expected error for 403 without blocked code, got nil")
		}
		if errors.Is(err, supervisor.ErrEdgeBlocked) || errors.Is(err, supervisor.ErrEdgeNotFound) {
			t.Fatalf("expected retryable non-domain error, got %v", err)
		}
	})

	t.Run("404 returns ErrEdgeNotFound", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":"Edge server not found"}`))
		}))
		defer server.Close()

		client := supervisor.NewHTTPCloudClient(server.URL)
		_, err := client.RefreshSessionToken(context.Background(), mockNodeID, mockToken, mockEdgeID)
		if !errors.Is(err, supervisor.ErrEdgeNotFound) {
			t.Fatalf("expected ErrEdgeNotFound, got %v", err)
		}
		if errors.Is(err, supervisor.ErrEdgeBlocked) {
			t.Fatalf("did not expect ErrEdgeBlocked, got %v", err)
		}
	})

	t.Run("5xx returns retryable non-domain error", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":"Service unavailable"}`))
		}))
		defer server.Close()

		client := supervisor.NewHTTPCloudClient(server.URL)
		_, err := client.RefreshSessionToken(context.Background(), mockNodeID, mockToken, mockEdgeID)
		if err == nil {
			t.Fatal("expected error for 503 status, got nil")
		}
		if errors.Is(err, supervisor.ErrEdgeBlocked) || errors.Is(err, supervisor.ErrEdgeNotFound) {
			t.Fatalf("expected retryable error for 5xx, got %v", err)
		}
	})

	t.Run("propagates ctx and maps transport failure to retryable error", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			t.Error("did not expect server call with cancelled context")
		}))
		defer server.Close()

		ctx, cancel := context.WithCancel(context.Background())
		cancel()

		client := supervisor.NewHTTPCloudClient(server.URL)
		_, err := client.RefreshSessionToken(ctx, mockNodeID, mockToken, mockEdgeID)
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled error, got %v", err)
		}
		if errors.Is(err, supervisor.ErrEdgeBlocked) || errors.Is(err, supervisor.ErrEdgeNotFound) {
			t.Fatalf("expected retryable error on context cancel, got %v", err)
		}
	})
}

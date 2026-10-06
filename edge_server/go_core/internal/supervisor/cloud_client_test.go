package supervisor_test

import (
	"context"
	"encoding/json"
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

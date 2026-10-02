package configurationstore

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"edge_server/go_core/internal/config"
)

func TestStoreAtomicWrite(t *testing.T) {
	dir := t.TempDir()
	targetPath := filepath.Join(dir, "edge-runtime.yaml")
	store, err := NewStore(targetPath)
	if err != nil {
		t.Fatalf("create store: %v", err)
	}

	err = store.AtomicWrite([]byte("runtime:\n  edgeId: e1"))
	if err != nil {
		t.Fatalf("atomic write: %v", err)
	}

	raw, err := os.ReadFile(targetPath)
	if err != nil {
		t.Fatalf("read target: %v", err)
	}
	if string(raw) != "runtime:\n  edgeId: e1" {
		t.Fatalf("unexpected content: %s", string(raw))
	}
}

func TestStoreStageRemote(t *testing.T) {
	dir := t.TempDir()
	targetPath := filepath.Join(dir, "edge-runtime.yaml")
	store, err := NewStore(targetPath)
	if err != nil {
		t.Fatalf("create store: %v", err)
	}

	active := config.Config{
		Runtime: config.RuntimeConfig{
			EdgeID:   "e1",
			StateDir: "/var/lib/edge",
		},
		Cloud: config.CloudConfig{
			URL:       "https://cloud.example.com",
			Namespace: "/edge",
		},
	}

	validYAML := []byte(`
runtime:
  edgeId: e1
  stateDir: /var/lib/edge
cloud:
  url: https://cloud.example.com
  namespace: /edge
  connectTimeoutMs: 5000
  reconnect:
    baseDelayMs: 1000
    maxDelayMs: 30000
    maxAttempts: 10
batch:
  intervalMs: 1000
  maxReadings: 100
sources:
  - sourceId: src1
    adapterKind: modbus-tcp
    enabled: true
    pollIntervalMs: 1000
    connection:
      address: "127.0.0.1:502"
      timeoutMs: 1000
    devices:
      - deviceId: dev1
        address:
          slaveId: 1
        metrics:
          - metric: m1
            valueType: number
            mapping:
              address: 100
              registerType: holding
`)
	hash := sha256.Sum256(validYAML)
	targetRev := hex.EncodeToString(hash[:])

	// First staging
	validated, err := store.StageRemote(validYAML, "e1", active, targetRev)
	if err != nil {
		t.Fatalf("first stage: %v", err)
	}
	if validated.Revision != targetRev {
		t.Fatalf("expected revision %s, got %s", targetRev, validated.Revision)
	}

	raw, err := os.ReadFile(targetPath)
	if err != nil {
		t.Fatalf("read staged: %v", err)
	}
	if string(raw) != string(validYAML) {
		t.Fatalf("staged content mismatch")
	}

	// Repeated staging
	_, err = store.StageRemote(validYAML, "e1", active, targetRev)
	if err != nil {
		t.Fatalf("repeated stage should be safe: %v", err)
	}

	// Invalid target revision
	_, err = store.StageRemote(validYAML, "e1", active, "wrong-rev")
	if err == nil {
		t.Fatal("expected error on revision mismatch")
	}

	// Invalid identity (wrong edgeId)
	invalidYAML := []byte(strings.Replace(string(validYAML), "edgeId: e1", "edgeId: e2", 1))
	_, err = store.StageRemote(invalidYAML, "e1", active, "any")
	if err == nil {
		t.Fatal("expected error on candidate identity mismatch")
	}
}



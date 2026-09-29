package edgeconfig

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"strings"
	"testing"

	"edge_server/go_core/internal/config"
)

func TestValidateCandidateChecksFullModbusConfigAndBootstrapWithoutApplyingIt(t *testing.T) {
	raw, err := os.ReadFile("../config/testdata/arduino-stand-valid.yaml")
	if err != nil {
		t.Fatalf("read full Edge config: %v", err)
	}
	active, err := config.Parse(raw)
	if err != nil {
		t.Fatalf("parse active Edge config: %v", err)
	}

	validated, err := ValidateCandidate(raw, active.Runtime.EdgeID, active)
	if err != nil {
		t.Fatalf("validate supported Modbus RTU config: %v", err)
	}
	wantRevision := sha256.Sum256(raw)
	if validated.Revision != hex.EncodeToString(wantRevision[:]) {
		t.Fatalf("revision = %q; want SHA-256 of full YAML payload", validated.Revision)
	}

	invalidModbus := strings.Replace(string(raw), "baudRate: 9600", "baudRate: 0", 1)
	if _, err := ValidateCandidate([]byte(invalidModbus), active.Runtime.EdgeID, active); err == nil || !strings.Contains(err.Error(), "connection.baudRate") {
		t.Fatalf("invalid Modbus baud rate error = %v; want field-specific rejection", err)
	}

	wrongIdentity := strings.Replace(string(raw), "edgeId: test-edge-id", "edgeId: another-edge", 1)
	if _, err := ValidateCandidate([]byte(wrongIdentity), active.Runtime.EdgeID, active); err == nil || !strings.Contains(err.Error(), "runtime.edgeId") {
		t.Fatalf("identity mismatch error = %v; want runtime.edgeId rejection", err)
	}

	wrongCloudURL := strings.Replace(string(raw), "url: http://cloud.example.test", "url: http://other-cloud.example.test", 1)
	if _, err := ValidateCandidate([]byte(wrongCloudURL), active.Runtime.EdgeID, active); err == nil || !strings.Contains(err.Error(), "cloud.url") {
		t.Fatalf("bootstrap mismatch error = %v; want cloud.url rejection", err)
	}
}

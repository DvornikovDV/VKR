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

func TestValidateBusinessConfigChecksModbusAndRejectsRuntimeOrCloud(t *testing.T) {
	raw, err := os.ReadFile("../config/testdata/arduino-stand-valid.yaml")
	if err != nil {
		t.Fatalf("read full Edge config: %v", err)
	}

	idx := strings.Index(string(raw), "batch:")
	if idx < 0 {
		t.Fatal("expected batch: section in arduino-stand-valid.yaml")
	}
	businessRaw := raw[idx:]

	validated, err := ValidateBusinessConfig(businessRaw)
	if err != nil {
		t.Fatalf("validate pure business Modbus RTU config: %v", err)
	}
	wantRevision := sha256.Sum256(businessRaw)
	if validated.Revision != hex.EncodeToString(wantRevision[:]) {
		t.Fatalf("revision = %q; want SHA-256 of business YAML payload", validated.Revision)
	}
	if len(validated.Config.Sources) == 0 || len(validated.Config.Alarms) != 2 {
		t.Fatalf("unexpected parsed business config: sources=%d alarms=%d", len(validated.Config.Sources), len(validated.Config.Alarms))
	}

	invalidModbus := strings.Replace(string(businessRaw), "baudRate: 9600", "baudRate: 0", 1)
	if _, err := ValidateBusinessConfig([]byte(invalidModbus)); err == nil || !strings.Contains(err.Error(), "connection.baudRate") {
		t.Fatalf("invalid Modbus baud rate error = %v; want field-specific rejection", err)
	}

	if _, err := ValidateBusinessConfig(raw); err == nil || !strings.Contains(err.Error(), "field runtime not found") {
		t.Fatalf("YAML with runtime/cloud error = %v; want strict runtime rejection", err)
	}

	cloudIdx := strings.Index(string(raw), "cloud:")
	if cloudIdx < 0 {
		t.Fatal("expected cloud: section in arduino-stand-valid.yaml")
	}
	if _, err := ValidateBusinessConfig(raw[cloudIdx:]); err == nil || !strings.Contains(err.Error(), "field cloud not found") {
		t.Fatalf("YAML with cloud section error = %v; want strict cloud rejection", err)
	}
}

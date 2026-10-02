package source

import (
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestParseModbusTCPConnectionValidatesFields(t *testing.T) {
	valid := map[string]any{"host": "localhost", "port": 502, "slaveId": 255, "timeoutMs": 1}
	connection, err := parseModbusTCPConnection(valid)
	if err != nil {
		t.Fatalf("parse valid boundary values: %v", err)
	}
	if connection.host != "localhost" || connection.port != 502 || connection.slaveID != 255 || connection.timeout != time.Millisecond {
		t.Fatalf("parsed TCP connection = %+v", connection)
	}
	maxDurationMs := uint64(^uint64(0)>>1) / uint64(time.Millisecond)
	for _, boundary := range []map[string]any{
		{"host": "localhost", "port": 1, "slaveId": 0, "timeoutMs": 1},
		{"host": "localhost", "port": 65535, "slaveId": 255, "timeoutMs": maxDurationMs},
	} {
		if _, err := parseModbusTCPConnection(boundary); err != nil {
			t.Fatalf("parse valid TCP boundary %+v: %v", boundary, err)
		}
	}
	tooLong := int64(int64(^uint64(0)>>1)/int64(time.Millisecond) + 1)
	cases := []struct {
		name   string
		values map[string]any
		field  string
	}{
		{"missing host", map[string]any{"port": 502, "slaveId": 1, "timeoutMs": 1}, "connection.host"},
		{"blank host", map[string]any{"host": "  ", "port": 502, "slaveId": 1, "timeoutMs": 1}, "connection.host"},
		{"missing port", map[string]any{"host": "localhost", "slaveId": 1, "timeoutMs": 1}, "connection.port"},
		{"low port", map[string]any{"host": "localhost", "port": 0, "slaveId": 1, "timeoutMs": 1}, "connection.port"},
		{"high port", map[string]any{"host": "localhost", "port": 65536, "slaveId": 1, "timeoutMs": 1}, "connection.port"},
		{"fractional port", map[string]any{"host": "localhost", "port": 1.5, "slaveId": 1, "timeoutMs": 1}, "connection.port"},
		{"missing slave id", map[string]any{"host": "localhost", "port": 502, "timeoutMs": 1}, "connection.slaveId"},
		{"negative slave id", map[string]any{"host": "localhost", "port": 502, "slaveId": -1, "timeoutMs": 1}, "connection.slaveId"},
		{"high slave id", map[string]any{"host": "localhost", "port": 502, "slaveId": 256, "timeoutMs": 1}, "connection.slaveId"},
		{"missing timeout", map[string]any{"host": "localhost", "port": 502, "slaveId": 1}, "connection.timeoutMs"},
		{"zero timeout", map[string]any{"host": "localhost", "port": 502, "slaveId": 1, "timeoutMs": 0}, "connection.timeoutMs"},
		{"unrepresentable timeout", map[string]any{"host": "localhost", "port": 502, "slaveId": 1, "timeoutMs": tooLong}, "connection.timeoutMs"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			_, err := parseModbusTCPConnection(test.values)
			if err == nil || !strings.Contains(err.Error(), test.field) {
				t.Fatalf("error = %v; want field-specific %s error", err, test.field)
			}
		})
	}
}

func TestModbusTCPAdapterCloseStopsInitialReconnect(t *testing.T) {
	var openAttempts atomic.Int64
	adapter := newModbusTCPAdapterWithFactory(func(ModbusTCPConnection) (ModbusRegisterClient, error) {
		openAttempts.Add(1)
		return &fakeModbusClient{openErr: errors.New("endpoint unavailable")}, nil
	}, time.Now)
	adapter.reconnectPolicy.initialBackoff = 300 * time.Millisecond
	adapter.reconnectPolicy.maxBackoff = 300 * time.Millisecond
	definition := validModbusDefinition([]MetricDefinition{modbusMetric("value", "number", "holding", 1, nil)})
	definition.AdapterKind = ModbusTCPKind
	definition.Connection = map[string]any{"host": "localhost", "port": 502, "slaveId": 1, "timeoutMs": 10}
	if err := adapter.ApplyDefinition(definition, &captureModbusSink{}); err != nil {
		t.Fatalf("apply valid source with unavailable endpoint: %v", err)
	}
	if got := openAttempts.Load(); got != 1 {
		t.Fatalf("initial open attempts = %d; want 1", got)
	}
	started := time.Now()
	if err := adapter.Close(); err != nil {
		t.Fatalf("close TCP adapter: %v", err)
	}
	if elapsed := time.Since(started); elapsed > 200*time.Millisecond {
		t.Fatalf("close waited %s for reconnect backoff; want cancellation", elapsed)
	}
	time.Sleep(350 * time.Millisecond)
	if got := openAttempts.Load(); got != 1 {
		t.Fatalf("open attempts after Close = %d; want no retry after shutdown", got)
	}
}

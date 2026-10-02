package runtimeapp

import (
	"context"
	"fmt"
	"testing"
	"time"

	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/source"
)

func TestProductionModbusTCPAdapterRecoversAndExecutesCommands(t *testing.T) {
	healthyServer := newManagedModbusTCPTestServer(t,
		map[uint16]uint16{17: 413},
		map[uint16]uint16{29: 0, 31: 8},
	)
	if err := healthyServer.Start(); err != nil {
		t.Fatalf("start reachable Modbus TCP server: %v", err)
	}
	t.Cleanup(func() { _ = healthyServer.Stop() })

	unavailableServer := newManagedModbusTCPTestServer(t,
		map[uint16]uint16{17: 927},
		map[uint16]uint16{29: 0, 31: 8},
	)
	if err := unavailableServer.Start(); err != nil {
		t.Fatalf("allocate unavailable Modbus TCP endpoint: %v", err)
	}
	if err := unavailableServer.Stop(); err != nil {
		t.Fatalf("stop simulator before source application: %v", err)
	}

	healthyHost, healthyPort := healthyServer.Endpoint()
	offlineHost, offlinePort := unavailableServer.Endpoint()
	rawConfig := fmt.Sprintf(`
runtime:
  edgeId: edge-modbus-tcp-test
  stateDir: modbus-tcp-test-state
cloud:
  url: http://127.0.0.1:3000
  connectTimeoutMs: 1000
  reconnect:
    baseDelayMs: 100
    maxDelayMs: 1000
    maxAttempts: 0
batch:
  intervalMs: 100
  maxReadings: 20
sources:
  - sourceId: tcp-reachable-source
    adapterKind: modbus_tcp
    enabled: true
    pollIntervalMs: 50
    connection:
      host: %q
      port: %d
      slaveId: %d
      timeoutMs: 200
    devices:
      - deviceId: tcp-reachable-device
        metrics:
          - metric: input_value
            valueType: number
            mapping: {registerType: input, address: 17, dataType: uint16, scale: 0.5}
          - metric: enabled
            valueType: boolean
            mapping: {registerType: holding, address: 29}
          - metric: setpoint
            valueType: number
            mapping: {registerType: holding, address: 31}
        commands:
          - command: set_bool
            mapping: {registerType: holding, address: 29}
            reportedMetric: enabled
          - command: set_number
            mapping: {registerType: holding, address: 31}
            min: 0
            max: 1000
            reportedMetric: setpoint
  - sourceId: tcp-unavailable-source
    adapterKind: modbus_tcp
    enabled: true
    pollIntervalMs: 50
    connection:
      host: %q
      port: %d
      slaveId: %d
      timeoutMs: 200
    devices:
      - deviceId: tcp-unavailable-device
        metrics:
          - metric: input_value
            valueType: number
            mapping: {registerType: input, address: 17, dataType: uint16, scale: 0.5}
          - metric: enabled
            valueType: boolean
            mapping: {registerType: holding, address: 29}
          - metric: setpoint
            valueType: number
            mapping: {registerType: holding, address: 31}
        commands:
          - command: set_bool
            mapping: {registerType: holding, address: 29}
            reportedMetric: enabled
          - command: set_number
            mapping: {registerType: holding, address: 31}
            min: 0
            max: 1000
            reportedMetric: setpoint
`, healthyHost, healthyPort, healthyServer.SlaveID(), offlineHost, offlinePort, unavailableServer.SlaveID())

	cfg, err := config.Parse([]byte(rawConfig))
	if err != nil {
		t.Fatalf("parse local source YAML: %v", err)
	}
	definitions := source.DefinitionsFromConfig(cfg.Sources)
	manager := source.NewManager(context.Background(), productionSourceFactories())
	t.Cleanup(func() { _, _ = manager.ApplyDefinitions(nil) })

	report, err := manager.ApplyDefinitions(definitions)
	if err != nil {
		t.Fatalf("apply Modbus TCP definitions through production registry and source manager: %v", err)
	}
	if len(report.Applied) != 2 {
		t.Fatalf("applied sources = %v; want reachable and unavailable TCP sources", report.Applied)
	}
	if reading := waitForModbusTCPReading(t, manager.Readings(), "tcp-reachable-source", "input_value", 206.5); reading.Value != 206.5 {
		t.Fatalf("reachable source reading = %#v; want scaled value 206.5", reading)
	}
	waitForModbusTCPHealth(t, manager, "tcp-unavailable-source", source.SourceHealthDegraded)
	waitForModbusTCPReading(t, manager.Readings(), "tcp-reachable-source", "input_value", 206.5)
	if _, ok := manager.HealthSnapshot()["tcp-reachable-source"]; !ok {
		t.Fatal("reachable source disappeared while the other source was unavailable")
	}

	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	outageResult, err := manager.ExecuteCommand(ctx, source.CommandRequest{
		DeviceID: "tcp-unavailable-device",
		Command:  "set_bool",
		Value:    true,
	})
	if err != nil || outageResult.Status != source.CommandStatusFailed {
		t.Fatalf("command during TCP outage = %+v, %v; want prompt failure", outageResult, err)
	}
	if writes := unavailableServer.Writes(); len(writes) != 0 {
		t.Fatalf("outage command wrote before simulator recovery: %+v", writes)
	}

	if err := unavailableServer.Start(); err != nil {
		t.Fatalf("restart unavailable Modbus TCP simulator: %v", err)
	}
	waitForModbusTCPReading(t, manager.Readings(), "tcp-unavailable-source", "input_value", 463.5)
	waitForModbusTCPHealth(t, manager, "tcp-unavailable-source", source.SourceHealthRunning)
	if writes := unavailableServer.Writes(); len(writes) != 0 {
		t.Fatalf("command attempted during outage was replayed after recovery: %+v", writes)
	}

	confirmedBool := executeModbusTCPCommand(t, manager, "tcp-unavailable-device", "set_bool", true)
	if confirmedBool.Status != source.CommandStatusConfirmed {
		t.Fatalf("set_bool result = %+v; want polling-confirmed result", confirmedBool)
	}
	confirmedNumber := executeModbusTCPCommand(t, manager, "tcp-unavailable-device", "set_number", float64(42))
	if confirmedNumber.Status != source.CommandStatusConfirmed {
		t.Fatalf("set_number result = %+v; want polling-confirmed result", confirmedNumber)
	}
	writes := unavailableServer.Writes()
	if len(writes) != 2 || writes[0] != (modbusTCPTestWrite{Address: 29, Value: 1}) || writes[1] != (modbusTCPTestWrite{Address: 31, Value: 42}) {
		t.Fatalf("recovered command writes = %+v; want configured holding-register effects", writes)
	}
}

func executeModbusTCPCommand(t *testing.T, manager *source.Manager, deviceID, command string, value any) source.CommandResult {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	result, err := manager.ExecuteCommand(ctx, source.CommandRequest{DeviceID: deviceID, Command: command, Value: value})
	if err != nil {
		t.Fatalf("execute %s command: %v", command, err)
	}
	return result
}

func waitForModbusTCPReading(t *testing.T, readings <-chan source.Reading, sourceID, metric string, expected any) source.Reading {
	t.Helper()
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for {
		select {
		case reading := <-readings:
			if reading.SourceID == sourceID && reading.Metric == metric && reading.Value == expected {
				return reading
			}
		case <-timer.C:
			t.Fatalf("timed out waiting for %s/%s = %#v", sourceID, metric, expected)
			return source.Reading{}
		}
	}
}

func waitForModbusTCPHealth(t *testing.T, manager *source.Manager, sourceID string, expected source.SourceHealthState) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if health, ok := manager.HealthSnapshot()[sourceID]; ok && health.State == expected {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	health := manager.HealthSnapshot()[sourceID]
	t.Fatalf("source %s health = %s; want %s", sourceID, health.State, expected)
}

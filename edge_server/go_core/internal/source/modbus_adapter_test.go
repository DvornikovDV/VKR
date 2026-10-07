package source

import (
	"fmt"
	"strings"
	"testing"

	"github.com/simonvetter/modbus"
)

func TestParseModbusMappings_OverlapDetection(t *testing.T) {
	tests := []struct {
		name    string
		devices []DeviceDefinition
		wantErr string
	}{
		{
			name: "No overlap with 16-bit types",
			devices: []DeviceDefinition{
				{
					DeviceID: "dev1",
					Metrics: []MetricDefinition{
						{Metric: "m1", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 10, "dataType": "uint16"}},
						{Metric: "m2", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 11, "dataType": "int16"}},
					},
				},
			},
		},
		{
			name: "Overlap with 16-bit types",
			devices: []DeviceDefinition{
				{
					DeviceID: "dev1",
					Metrics: []MetricDefinition{
						{Metric: "m1", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 10, "dataType": "uint16"}},
						{Metric: "m2", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 10, "dataType": "int16"}},
					},
				},
			},
			wantErr: "overlap",
		},
		{
			name: "No overlap with 32-bit types (address 10 and 12)",
			devices: []DeviceDefinition{
				{
					DeviceID: "dev1",
					Metrics: []MetricDefinition{
						{Metric: "m1", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 10, "dataType": "uint32"}},
						{Metric: "m2", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 12, "dataType": "uint16"}},
					},
				},
			},
		},
		{
			name: "Overlap with 32-bit type and 16-bit type (address 10 and 11)",
			devices: []DeviceDefinition{
				{
					DeviceID: "dev1",
					Metrics: []MetricDefinition{
						{Metric: "m1", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 10, "dataType": "uint32"}}, // spans 10, 11
						{Metric: "m2", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 11, "dataType": "uint16"}}, // occupies 11
					},
				},
			},
			wantErr: "overlap",
		},
		{
			name: "Overlap with two 32-bit types",
			devices: []DeviceDefinition{
				{
					DeviceID: "dev1",
					Metrics: []MetricDefinition{
						{Metric: "m1", ValueType: "number", Mapping: map[string]any{"registerType": "input", "address": 20, "dataType": "float32"}}, // spans 20, 21
						{Metric: "m2", ValueType: "number", Mapping: map[string]any{"registerType": "input", "address": 19, "dataType": "int32"}},   // spans 19, 20
					},
				},
			},
			wantErr: "overlap",
		},
		{
			name: "No overlap on different register types",
			devices: []DeviceDefinition{
				{
					DeviceID: "dev1",
					Metrics: []MetricDefinition{
						{Metric: "m1", ValueType: "number", Mapping: map[string]any{"registerType": "input", "address": 10, "dataType": "uint32"}},
						{Metric: "m2", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 11, "dataType": "uint16"}},
					},
				},
			},
		},
		{
			name: "No overlap on different devices",
			devices: []DeviceDefinition{
				{
					DeviceID: "dev1",
					Metrics: []MetricDefinition{
						{Metric: "m1", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 10, "dataType": "uint32"}},
					},
				},
				{
					DeviceID: "dev2",
					Metrics: []MetricDefinition{
						{Metric: "m2", ValueType: "number", Mapping: map[string]any{"registerType": "holding", "address": 11, "dataType": "uint16"}},
					},
				},
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			_, _, err := parseModbusMappings(tc.devices)
			if tc.wantErr != "" {
				if err == nil {
					t.Fatalf("expected error containing %q, got nil", tc.wantErr)
				}
				if !strings.Contains(err.Error(), tc.wantErr) {
					t.Errorf("expected error containing %q, got: %v", tc.wantErr, err)
				}
			} else {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
			}
		})
	}
}

func TestParseModbusMappings_ParsesNewFields(t *testing.T) {
	devices := []DeviceDefinition{
		{
			DeviceID: "dev1",
			Address:  map[string]any{"maxGap": 5},
			Metrics: []MetricDefinition{
				{Metric: "m1", ValueType: "number", Mapping: map[string]any{
					"registerType": "holding",
					"address":      10,
					"dataType":     "uint32",
					"byteOrder":    "ABCD",
				}},
				{Metric: "m2", ValueType: "number", Mapping: map[string]any{
					"registerType": "holding",
					"address":      12,
					"dataType":     "float32",
					"byteOrder":    "CDAB",
				}},
			},
		},
	}

	mappings, _, err := parseModbusMappings(devices)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if len(mappings) != 2 {
		t.Fatalf("expected 2 mappings, got %d", len(mappings))
	}

	m1 := mappings[0]
	if m1.dataType != "uint32" { // we will add modbusDataTypeUint32
		t.Errorf("expected m1 dataType uint32, got %v", m1.dataType)
	}
	if m1.byteOrder != "ABCD" {
		t.Errorf("expected m1 byteOrder ABCD, got %v", m1.byteOrder)
	}
	if m1.maxGap != 5 {
		t.Errorf("expected m1 maxGap 5, got %v", m1.maxGap)
	}

	m2 := mappings[1]
	if m2.dataType != "float32" {
		t.Errorf("expected m2 dataType float32, got %v", m2.dataType)
	}
	if m2.byteOrder != "CDAB" {
		t.Errorf("expected m2 byteOrder CDAB, got %v", m2.byteOrder)
	}
	if m2.maxGap != 5 {
		t.Errorf("expected m2 maxGap 5, got %v", m2.maxGap)
	}
}

func TestBuildModbusChunks(t *testing.T) {
	mappings := []modbusMetricMapping{
		// Device 1, holding registers
		{deviceID: "dev1", metric: "m1", registerType: modbus.HOLDING_REGISTER, address: 10, dataType: modbusDataTypeUint16, maxGap: 5},
		{deviceID: "dev1", metric: "m2", registerType: modbus.HOLDING_REGISTER, address: 12, dataType: modbusDataTypeFloat32, maxGap: 5}, // spans 12, 13
		{deviceID: "dev1", metric: "m3", registerType: modbus.HOLDING_REGISTER, address: 18, dataType: modbusDataTypeUint16, maxGap: 5}, // 18 - 13 = 5 (within gap)
		{deviceID: "dev1", metric: "m4", registerType: modbus.HOLDING_REGISTER, address: 30, dataType: modbusDataTypeUint16, maxGap: 5}, // 30 - 18 = 12 (exceeds gap, new chunk)
		// Device 1, input registers
		{deviceID: "dev1", metric: "m5", registerType: modbus.INPUT_REGISTER, address: 10, dataType: modbusDataTypeUint16, maxGap: 5},
		// Device 2, holding registers, maxGap 0
		{deviceID: "dev2", metric: "m6", registerType: modbus.HOLDING_REGISTER, address: 10, dataType: modbusDataTypeUint16, maxGap: 0},
		{deviceID: "dev2", metric: "m7", registerType: modbus.HOLDING_REGISTER, address: 11, dataType: modbusDataTypeUint16, maxGap: 0}, // contiguous
		{deviceID: "dev2", metric: "m8", registerType: modbus.HOLDING_REGISTER, address: 13, dataType: modbusDataTypeUint16, maxGap: 0}, // gap of 1 (new chunk)
	}

	// Also need to test 125 limit
	for i := uint16(0); i < 130; i++ {
		mappings = append(mappings, modbusMetricMapping{
			deviceID: "dev3", metric: fmt.Sprintf("m_%d", i), registerType: modbus.HOLDING_REGISTER, address: 100 + i, dataType: modbusDataTypeUint16, maxGap: 10,
		})
	}

	chunks := buildModbusChunks(mappings)

	if len(chunks) != 7 {
		t.Fatalf("expected 7 chunks, got %d", len(chunks))
	}

	// dev1 holding chunks
	if chunks[0].deviceID != "dev1" || chunks[0].registerType != modbus.HOLDING_REGISTER || chunks[0].address != 10 || chunks[0].length != 9 { // 10 to 18 = 9 registers
		t.Errorf("unexpected dev1 chunk 0: %+v", chunks[0])
	}
	if chunks[1].deviceID != "dev1" || chunks[1].registerType != modbus.HOLDING_REGISTER || chunks[1].address != 30 || chunks[1].length != 1 {
		t.Errorf("unexpected dev1 chunk 1: %+v", chunks[1])
	}
	
	// dev1 input chunk
	if chunks[2].deviceID != "dev1" || chunks[2].registerType != modbus.INPUT_REGISTER || chunks[2].address != 10 || chunks[2].length != 1 {
		t.Errorf("unexpected dev1 chunk 2: %+v", chunks[2])
	}

	// dev2 holding chunks
	if chunks[3].deviceID != "dev2" || chunks[3].registerType != modbus.HOLDING_REGISTER || chunks[3].address != 10 || chunks[3].length != 2 {
		t.Errorf("unexpected dev2 chunk 3: %+v", chunks[3])
	}
	if chunks[4].deviceID != "dev2" || chunks[4].registerType != modbus.HOLDING_REGISTER || chunks[4].address != 13 || chunks[4].length != 1 {
		t.Errorf("unexpected dev2 chunk 4: %+v", chunks[4])
	}

	// dev3 chunks (125 limit)
	// 130 elements: first chunk 125 registers, second chunk 5 registers
	if chunks[5].deviceID != "dev3" || chunks[5].length != 125 || chunks[5].address != 100 {
		t.Errorf("unexpected dev3 chunk 5 (should be limited to 125): %+v", chunks[5])
	}
	if chunks[6].deviceID != "dev3" || chunks[6].length != 5 || chunks[6].address != 225 {
		t.Errorf("unexpected dev3 chunk 6: %+v", chunks[6])
	}
}

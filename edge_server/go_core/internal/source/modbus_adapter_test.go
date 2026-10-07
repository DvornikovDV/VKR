package source

import (
	"strings"
	"testing"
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

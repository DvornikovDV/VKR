package source

import (
	"fmt"
	"io"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/simonvetter/modbus"
)

const ModbusRTUKind = "modbus_rtu"

type modbusSerialConnection struct {
	port        string
	baudRate    uint
	dataBits    uint
	parity      uint
	stopBits    uint
	slaveID     uint8
	timeout     time.Duration
	settleDelay time.Duration
}

type ModbusSerialConnection = modbusSerialConnection

type modbusSerialClientFactory func(connection modbusSerialConnection) (modbusRegisterClient, error)
type ModbusSerialClientFactory = modbusSerialClientFactory

type ModbusSerialAdapter struct{ *modbusAdapter }

func newSimonvetterModbusClient(connection modbusSerialConnection) (modbusRegisterClient, error) {
	client, err := modbus.NewClient(&modbus.ClientConfiguration{
		URL:      "rtu://" + connection.port,
		Speed:    connection.baudRate,
		DataBits: connection.dataBits,
		Parity:   connection.parity,
		StopBits: connection.stopBits,
		Timeout:  connection.timeout,
		Logger:   log.New(io.Discard, "", 0),
	})
	if err != nil {
		return nil, err
	}
	if err := client.SetUnitId(connection.slaveID); err != nil {
		return nil, err
	}
	return &simonvetterModbusClient{client: client}, nil
}

func parseModbusSerialConnection(raw map[string]any) (modbusSerialConnection, error) {
	port, err := requiredString(raw, "port", "connection.port")
	if err != nil {
		return modbusSerialConnection{}, err
	}
	baudRate, err := requiredPositiveUint(raw, "baudRate", "connection.baudRate")
	if err != nil {
		return modbusSerialConnection{}, err
	}
	dataBits, err := requiredUintRange(raw, "dataBits", "connection.dataBits", 5, 8)
	if err != nil {
		return modbusSerialConnection{}, err
	}
	parity, err := parseParity(raw["parity"])
	if err != nil {
		return modbusSerialConnection{}, err
	}
	stopBits, err := requiredUintRange(raw, "stopBits", "connection.stopBits", 1, 2)
	if err != nil {
		return modbusSerialConnection{}, err
	}
	slaveID, err := requiredUintRange(raw, "slaveId", "connection.slaveId", 1, 247)
	if err != nil {
		return modbusSerialConnection{}, err
	}
	timeoutMs, err := requiredPositiveUint(raw, "timeoutMs", "connection.timeoutMs")
	if err != nil {
		return modbusSerialConnection{}, err
	}
	settleDelayMs, err := optionalUintRange(raw, "settleDelayMs", "connection.settleDelayMs", 0, 60000)
	if err != nil {
		return modbusSerialConnection{}, err
	}
	return modbusSerialConnection{
		port:        port,
		baudRate:    baudRate,
		dataBits:    dataBits,
		parity:      parity,
		stopBits:    stopBits,
		slaveID:     uint8(slaveID),
		timeout:     time.Duration(timeoutMs) * time.Millisecond,
		settleDelay: time.Duration(settleDelayMs) * time.Millisecond,
	}, nil
}

func parseParity(raw any) (uint, error) {
	value, ok := raw.(string)
	if !ok || strings.TrimSpace(value) == "" {
		return 0, fmt.Errorf("connection.parity is required")
	}
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "none":
		return modbus.PARITY_NONE, nil
	case "even":
		return modbus.PARITY_EVEN, nil
	case "odd":
		return modbus.PARITY_ODD, nil
	default:
		return 0, fmt.Errorf("connection.parity must be none, even, or odd")
	}
}

var defaultModbusSerialClient = struct {
	mu      sync.RWMutex
	factory modbusSerialClientFactory
	now     func() time.Time
}{factory: func(connection modbusSerialConnection) (modbusRegisterClient, error) {
	return newSimonvetterModbusClient(connection)
}, now: time.Now}

func NewModbusSerialAdapter() *ModbusSerialAdapter {
	defaultModbusSerialClient.mu.RLock()
	factory, now := defaultModbusSerialClient.factory, defaultModbusSerialClient.now
	defaultModbusSerialClient.mu.RUnlock()
	return newModbusSerialAdapterWithFactory(factory, now)
}

func OverrideModbusSerialClientFactoryForTest(factory ModbusSerialClientFactory, now func() time.Time) func() {
	defaultModbusSerialClient.mu.Lock()
	previousFactory, previousNow := defaultModbusSerialClient.factory, defaultModbusSerialClient.now
	defaultModbusSerialClient.factory = factory
	if now == nil {
		defaultModbusSerialClient.now = time.Now
	} else {
		defaultModbusSerialClient.now = now
	}
	defaultModbusSerialClient.mu.Unlock()
	return func() {
		defaultModbusSerialClient.mu.Lock()
		defaultModbusSerialClient.factory, defaultModbusSerialClient.now = previousFactory, previousNow
		defaultModbusSerialClient.mu.Unlock()
	}
}

func newModbusSerialAdapterWithFactory(factory modbusSerialClientFactory, now func() time.Time) *ModbusSerialAdapter {
	return &ModbusSerialAdapter{modbusAdapter: newModbusAdapter(func(raw any) (modbusRegisterClient, error) {
		connection, ok := raw.(modbusSerialConnection)
		if !ok {
			return nil, fmt.Errorf("invalid Modbus serial connection %T", raw)
		}
		return factory(connection)
	}, now)}
}

func (a *ModbusSerialAdapter) ApplyDefinition(definition Definition, sink Sink) error {
	if a == nil || a.modbusAdapter == nil {
		return fmt.Errorf("modbus serial adapter is not initialized")
	}
	if a.clientFactory == nil {
		return fmt.Errorf("modbus serial client factory is required")
	}
	if sink == nil {
		return fmt.Errorf("modbus serial sink is required")
	}
	if strings.TrimSpace(definition.AdapterKind) != ModbusRTUKind {
		return fmt.Errorf("modbus serial adapter requires adapterKind %q", ModbusRTUKind)
	}
	connection, err := parseModbusSerialConnection(definition.Connection)
	if err != nil {
		return err
	}
	return a.applyDefinition(definition, sink, connection, connection.settleDelay, false)
}

// ValidateModbusRTUDefinition checks connection and mapping fields without creating a client.
func ValidateModbusRTUDefinition(definition Definition) error {
	if strings.TrimSpace(definition.AdapterKind) != ModbusRTUKind {
		return fmt.Errorf("modbus serial adapter requires adapterKind %q", ModbusRTUKind)
	}
	if _, err := parseModbusSerialConnection(definition.Connection); err != nil {
		return err
	}
	if _, _, err := parseModbusMappings(definition.Connection, definition.Devices); err != nil {
		return err
	}
	return nil
}

package source

import (
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"strings"
	"time"

	"github.com/simonvetter/modbus"
)

const ModbusTCPKind = "modbus_tcp"

type modbusTCPConnection struct {
	host    string
	port    uint16
	slaveID uint8
	timeout time.Duration
}

type ModbusTCPConnection = modbusTCPConnection
type ModbusTCPClientFactory func(connection ModbusTCPConnection) (ModbusRegisterClient, error)

type ModbusTCPAdapter struct{ *modbusAdapter }

var defaultModbusTCPClientFactory ModbusTCPClientFactory = newSimonvetterModbusTCPClient

func NewModbusTCPAdapter() *ModbusTCPAdapter {
	return newModbusTCPAdapterWithFactory(defaultModbusTCPClientFactory, time.Now)
}

func newModbusTCPAdapterWithFactory(factory ModbusTCPClientFactory, now func() time.Time) *ModbusTCPAdapter {
	return &ModbusTCPAdapter{modbusAdapter: newModbusAdapter(func(raw any) (modbusRegisterClient, error) {
		connection, ok := raw.(modbusTCPConnection)
		if !ok {
			return nil, fmt.Errorf("invalid Modbus TCP connection %T", raw)
		}
		return factory(connection)
	}, now)}
}

func (a *ModbusTCPAdapter) ApplyDefinition(definition Definition, sink Sink) error {
	if a == nil || a.modbusAdapter == nil {
		return fmt.Errorf("modbus TCP adapter is not initialized")
	}
	if strings.TrimSpace(definition.AdapterKind) != ModbusTCPKind {
		return fmt.Errorf("modbus TCP adapter requires adapterKind %q", ModbusTCPKind)
	}
	connection, err := parseModbusTCPConnection(definition.Connection)
	if err != nil {
		return err
	}
	return a.applyDefinition(definition, sink, connection, 0, true)
}

// ValidateModbusTCPDefinition checks connection and mapping fields without creating a client.
func ValidateModbusTCPDefinition(definition Definition) error {
	if strings.TrimSpace(definition.AdapterKind) != ModbusTCPKind {
		return fmt.Errorf("modbus TCP adapter requires adapterKind %q", ModbusTCPKind)
	}
	if _, err := parseModbusTCPConnection(definition.Connection); err != nil {
		return err
	}
	if _, _, err := parseModbusMappings(definition.Connection, definition.Devices); err != nil {
		return err
	}
	return nil
}

func parseModbusTCPConnection(raw map[string]any) (modbusTCPConnection, error) {
	host, err := requiredString(raw, "host", "connection.host")
	if err != nil {
		return modbusTCPConnection{}, err
	}
	if strings.TrimSpace(host) == "" {
		return modbusTCPConnection{}, fmt.Errorf("connection.host is required")
	}
	port, err := requiredUintRange(raw, "port", "connection.port", 1, 65535)
	if err != nil {
		return modbusTCPConnection{}, err
	}
	slaveID, err := requiredUintRange(raw, "slaveId", "connection.slaveId", 0, 255)
	if err != nil {
		return modbusTCPConnection{}, err
	}
	maxDurationMs := uint(math.MaxInt64 / int64(time.Millisecond))
	timeoutMs, err := requiredUintRange(raw, "timeoutMs", "connection.timeoutMs", 1, maxDurationMs)
	if err != nil {
		return modbusTCPConnection{}, err
	}
	return modbusTCPConnection{
		host:    strings.TrimSpace(host),
		port:    uint16(port),
		slaveID: uint8(slaveID),
		timeout: time.Duration(timeoutMs) * time.Millisecond,
	}, nil
}

func newSimonvetterModbusTCPClient(connection modbusTCPConnection) (modbusRegisterClient, error) {
	endpoint := "tcp://" + net.JoinHostPort(connection.host, fmt.Sprintf("%d", connection.port))
	client, err := modbus.NewClient(&modbus.ClientConfiguration{
		URL:     endpoint,
		Timeout: connection.timeout,
		Logger:  log.New(io.Discard, "", 0),
	})
	if err != nil {
		return nil, err
	}
	if err := client.SetUnitId(connection.slaveID); err != nil {
		return nil, err
	}
	return &simonvetterModbusClient{client: client}, nil
}

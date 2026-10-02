package runtimeapp

import (
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/simonvetter/modbus"
)

type managedModbusTCPTestServer struct {
	mu       sync.Mutex
	listener net.Listener
	address  string
	slaveID  uint8
	input    map[uint16]uint16
	holding  map[uint16]uint16
	writes   []modbusTCPTestWrite
	clients  map[net.Conn]struct{}
	workers  sync.WaitGroup
}

type modbusTCPTestWrite struct {
	Address uint16
	Value   uint16
}

func newManagedModbusTCPTestServer(t *testing.T, input, holding map[uint16]uint16) *managedModbusTCPTestServer {
	t.Helper()
	address, err := reserveModbusTCPTestAddress()
	if err != nil {
		t.Fatalf("reserve Modbus TCP loopback endpoint: %v", err)
	}
	_, portText, _ := net.SplitHostPort(address)
	port, _ := strconv.Atoi(portText)
	return &managedModbusTCPTestServer{
		address: address,
		slaveID: uint8(port % 256),
		input:   cloneModbusTCPTestRegisters(input),
		holding: cloneModbusTCPTestRegisters(holding),
		clients: make(map[net.Conn]struct{}),
	}
}

func (s *managedModbusTCPTestServer) SlaveID() uint8 {
	return s.slaveID
}

func reserveModbusTCPTestAddress() (string, error) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	address := listener.Addr().String()
	if err := listener.Close(); err != nil {
		return "", err
	}
	return address, nil
}

func cloneModbusTCPTestRegisters(registers map[uint16]uint16) map[uint16]uint16 {
	cloned := make(map[uint16]uint16, len(registers))
	for address, value := range registers {
		cloned[address] = value
	}
	return cloned
}

func (s *managedModbusTCPTestServer) Endpoint() (string, int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	host, portText, _ := net.SplitHostPort(s.address)
	port, _ := strconv.Atoi(portText)
	return host, port
}

func (s *managedModbusTCPTestServer) Start() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.listener != nil {
		return fmt.Errorf("Modbus TCP test server is already running")
	}
	for attempt := 0; attempt < 16; attempt++ {
		listener, err := net.Listen("tcp", s.address)
		if err == nil {
			s.listener = listener
			s.workers.Add(1)
			go s.acceptConnections(listener)
			return nil
		}
		if attempt == 15 {
			return fmt.Errorf("bind Modbus TCP test server after 16 loopback port allocations: %w", err)
		}
		s.address, err = reserveModbusTCPTestAddress()
		if err != nil {
			return fmt.Errorf("retry Modbus TCP loopback port allocation: %w", err)
		}
	}
	return fmt.Errorf("bind Modbus TCP test server: no loopback port available")
}

func (s *managedModbusTCPTestServer) Stop() error {
	s.mu.Lock()
	listener := s.listener
	if listener == nil {
		s.mu.Unlock()
		return nil
	}
	s.listener = nil
	connections := make([]net.Conn, 0, len(s.clients))
	for connection := range s.clients {
		connections = append(connections, connection)
	}
	s.mu.Unlock()

	err := listener.Close()
	for _, connection := range connections {
		_ = connection.Close()
	}
	s.workers.Wait()
	if netErr, ok := err.(*net.OpError); ok && netErr.Err.Error() == "use of closed network connection" {
		return nil
	}
	return err
}

func (s *managedModbusTCPTestServer) acceptConnections(listener net.Listener) {
	defer s.workers.Done()
	for {
		connection, err := listener.Accept()
		if err != nil {
			return
		}
		s.mu.Lock()
		if s.listener != listener {
			s.mu.Unlock()
			_ = connection.Close()
			continue
		}
		s.clients[connection] = struct{}{}
		s.workers.Add(1)
		s.mu.Unlock()
		go s.serveConnection(connection)
	}
}

func (s *managedModbusTCPTestServer) serveConnection(connection net.Conn) {
	defer s.workers.Done()
	defer func() {
		s.mu.Lock()
		delete(s.clients, connection)
		s.mu.Unlock()
		_ = connection.Close()
	}()
	for {
		var header [7]byte
		if _, err := io.ReadFull(connection, header[:]); err != nil {
			return
		}
		if binary.BigEndian.Uint16(header[2:4]) != 0 {
			return
		}
		length := int(binary.BigEndian.Uint16(header[4:6]))
		if length < 2 || length > 254 {
			return
		}
		pdu := make([]byte, length-1)
		if _, err := io.ReadFull(connection, pdu); err != nil {
			return
		}
		response, err := s.handlePDU(pdu)
		if err != nil {
			return
		}
		var responseHeader [7]byte
		copy(responseHeader[:4], header[:4])
		binary.BigEndian.PutUint16(responseHeader[4:6], uint16(len(response)+1))
		responseHeader[6] = header[6]
		if _, err := connection.Write(append(responseHeader[:], response...)); err != nil {
			return
		}
	}
}

func (s *managedModbusTCPTestServer) handlePDU(pdu []byte) ([]byte, error) {
	if len(pdu) == 0 {
		return nil, fmt.Errorf("empty Modbus PDU")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	switch pdu[0] {
	case 3, 4:
		if len(pdu) != 5 {
			return nil, fmt.Errorf("invalid Modbus register-read PDU length %d", len(pdu))
		}
		start := binary.BigEndian.Uint16(pdu[1:3])
		count := binary.BigEndian.Uint16(pdu[3:5])
		if count == 0 || count > 125 || uint32(start)+uint32(count) > 65536 {
			return nil, fmt.Errorf("invalid Modbus register-read range")
		}
		registers := s.holding
		if pdu[0] == 4 {
			registers = s.input
		}
		response := make([]byte, 2+int(count)*2)
		response[0] = pdu[0]
		response[1] = byte(count * 2)
		for offset := uint16(0); offset < count; offset++ {
			binary.BigEndian.PutUint16(response[2+int(offset)*2:], registers[start+offset])
		}
		return response, nil
	case 6:
		if len(pdu) != 5 {
			return nil, fmt.Errorf("invalid Modbus single-register-write PDU length %d", len(pdu))
		}
		address := binary.BigEndian.Uint16(pdu[1:3])
		value := binary.BigEndian.Uint16(pdu[3:5])
		s.holding[address] = value
		s.writes = append(s.writes, modbusTCPTestWrite{Address: address, Value: value})
		return append([]byte(nil), pdu...), nil
	default:
		return []byte{pdu[0] | 0x80, 1}, nil
	}
}

func (s *managedModbusTCPTestServer) HoldingRegister(address uint16) uint16 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.holding[address]
}

func (s *managedModbusTCPTestServer) Writes() []modbusTCPTestWrite {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]modbusTCPTestWrite(nil), s.writes...)
}

func TestManagedModbusTCPTestServerServesRegisterReadsAndWriteEffects(t *testing.T) {
	server := newManagedModbusTCPTestServer(t, map[uint16]uint16{17: 413}, map[uint16]uint16{29: 0})
	if err := server.Start(); err != nil {
		t.Fatalf("start Modbus TCP test server: %v", err)
	}
	t.Cleanup(func() {
		if err := server.Stop(); err != nil {
			t.Errorf("stop Modbus TCP test server: %v", err)
		}
	})

	host, port := server.Endpoint()
	client, err := modbus.NewClient(&modbus.ClientConfiguration{
		URL:     "tcp://" + net.JoinHostPort(host, strconv.Itoa(port)),
		Timeout: time.Second,
	})
	if err != nil {
		t.Fatalf("create native Modbus TCP client: %v", err)
	}
	if err := client.SetUnitId(server.SlaveID()); err != nil {
		t.Fatalf("set Modbus unit id: %v", err)
	}
	if err := client.Open(); err != nil {
		t.Fatalf("open native Modbus TCP client: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })

	input, err := client.ReadRegister(17, modbus.INPUT_REGISTER)
	if err != nil || input != 413 {
		t.Fatalf("input register read = %d, %v; want 413", input, err)
	}
	holding, err := client.ReadRegister(29, modbus.HOLDING_REGISTER)
	if err != nil || holding != 0 {
		t.Fatalf("holding register read = %d, %v; want 0", holding, err)
	}
	if err := client.WriteRegister(29, 73); err != nil {
		t.Fatalf("write holding register: %v", err)
	}
	held, err := client.ReadRegister(29, modbus.HOLDING_REGISTER)
	if err != nil || held != 73 || server.HoldingRegister(29) != 73 {
		t.Fatalf("write effect: client read %d (%v), server register %d; want 73", held, err, server.HoldingRegister(29))
	}
	writes := server.Writes()
	if len(writes) != 1 || writes[0] != (modbusTCPTestWrite{Address: 29, Value: 73}) {
		t.Fatalf("recorded writes = %+v; want one write to the configured register", writes)
	}
}

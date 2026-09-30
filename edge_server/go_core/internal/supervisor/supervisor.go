package supervisor

import (
	"context"
	"sync"
)

type Supervisor struct {
	mu sync.Mutex
}

func New() *Supervisor {
	return &Supervisor{}
}

func (s *Supervisor) Start(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return nil
}

func (s *Supervisor) Stop() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return nil
}

package supervisor

import (
	"context"
	"fmt"
	"log"
	"sync"
)

type ProcessSpawner func(ctx context.Context, cfgRaw []byte, edgeID, sessionToken string) (context.CancelFunc, error)

type Supervisor struct {
	mu          sync.Mutex
	cloudClient CloudClient
	vpsNodeID   string
	infraToken  string
	spawner     ProcessSpawner

	cancels map[string]context.CancelFunc
}

func New(cloudClient CloudClient, vpsNodeID, infraToken string, spawner ProcessSpawner) *Supervisor {
	return &Supervisor{
		cloudClient: cloudClient,
		vpsNodeID:   vpsNodeID,
		infraToken:  infraToken,
		spawner:     spawner,
		cancels:     make(map[string]context.CancelFunc),
	}
}

func (s *Supervisor) Start(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	resp, err := s.cloudClient.FetchConfigs(ctx, s.vpsNodeID, s.infraToken)
	if err != nil {
		return fmt.Errorf("fetch assigned configs: %w", err)
	}

	for _, cfgDTO := range resp.Configs {
		token, ok := resp.Tokens[cfgDTO.EdgeID]
		if !ok {
			log.Printf("supervisor: no session token provided for edgeId %q", cfgDTO.EdgeID)
			continue
		}

		cancel, err := s.spawner(ctx, cfgDTO.Config, cfgDTO.EdgeID, token)
		if err != nil {
			log.Printf("supervisor: failed to spawn process for edgeId %q: %v", cfgDTO.EdgeID, err)
			continue
		}

		s.cancels[cfgDTO.EdgeID] = cancel
		log.Printf("supervisor: spawned process for edgeId %q", cfgDTO.EdgeID)
	}

	return nil
}

func (s *Supervisor) Stop() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	for edgeID, cancel := range s.cancels {
		cancel()
		delete(s.cancels, edgeID)
		log.Printf("supervisor: stopped process for edgeId %q", edgeID)
	}

	return nil
}


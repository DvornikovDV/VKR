package configurationstore

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/edgeconfig"
)

type Store struct {
	targetPath string
}

func NewStore(targetPath string) (Store, error) {
	cleanPath := strings.TrimSpace(targetPath)
	if cleanPath == "" {
		return Store{}, fmt.Errorf("config path is required")
	}
	return Store{targetPath: cleanPath}, nil
}

func (s Store) TargetPath() string {
	return s.targetPath
}

func (s Store) AtomicWrite(raw []byte) error {
	dir := filepath.Dir(s.targetPath)
	base := filepath.Base(s.targetPath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create config dir: %w", err)
	}
	tempFile, err := os.CreateTemp(dir, "."+base+".*.tmp")
	if err != nil {
		return fmt.Errorf("create temp config: %w", err)
	}

	tempPath := tempFile.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tempPath)
		}
	}()

	if _, err := tempFile.Write(raw); err != nil {
		_ = tempFile.Close()
		return fmt.Errorf("write temp config: %w", err)
	}
	if err := tempFile.Sync(); err != nil {
		_ = tempFile.Close()
		return fmt.Errorf("sync temp config: %w", err)
	}
	if err := tempFile.Close(); err != nil {
		return fmt.Errorf("close temp config: %w", err)
	}
	if err := os.Rename(tempPath, s.targetPath); err != nil {
		return fmt.Errorf("replace config: %w", err)
	}

	cleanup = false
	return nil
}

// StageRemote stages a configuration after verifying its identity fields and target revision.
func (s Store) StageRemote(rawYAML []byte, authenticatedEdgeID string, active config.Config, targetRevision string) (edgeconfig.ValidatedConfig, error) {
	validated, err := edgeconfig.ValidateCandidate(rawYAML, authenticatedEdgeID, active)
	if err != nil {
		return edgeconfig.ValidatedConfig{}, err
	}

	if validated.Revision != targetRevision {
		return edgeconfig.ValidatedConfig{}, fmt.Errorf("payload revision %s does not match expected %s", validated.Revision, targetRevision)
	}

	existing, err := os.ReadFile(s.targetPath)
	if err == nil {
		hash := sha256.Sum256(existing)
		if hex.EncodeToString(hash[:]) == targetRevision {
			return validated, nil
		}
	}

	if err := s.AtomicWrite(rawYAML); err != nil {
		return edgeconfig.ValidatedConfig{}, fmt.Errorf("stage remote config: %w", err)
	}

	return validated, nil
}

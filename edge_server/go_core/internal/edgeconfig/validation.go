package edgeconfig

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"

	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/source"
)

type ValidatedConfig struct {
	Config   config.Config
	Revision string
}

// ValidateConfig applies the full Edge parser and supported adapter static checks.
func ValidateConfig(rawYAML []byte) (ValidatedConfig, error) {
	parsed, err := config.Parse(rawYAML)
	if err != nil {
		return ValidatedConfig{}, err
	}

	definitions := source.DefinitionsFromConfig(parsed.Sources)
	for _, definition := range definitions {
		if !definition.Enabled {
			continue
		}

		var validationErr error
		switch definition.AdapterKind {
		case source.ModbusTCPKind:
			validationErr = source.ValidateModbusTCPDefinition(definition)
		case source.ModbusRTUKind:
			validationErr = source.ValidateModbusRTUDefinition(definition)
		default:
			continue
		}
		if validationErr != nil {
			return ValidatedConfig{}, fmt.Errorf("source %q: %w", definition.SourceID, validationErr)
		}
	}

	fingerprint := sha256.Sum256(rawYAML)
	return ValidatedConfig{
		Config:   parsed,
		Revision: hex.EncodeToString(fingerprint[:]),
	}, nil
}

// ValidateCandidate adds authenticated identity and immutable bootstrap checks to static validation.
func ValidateCandidate(rawYAML []byte, authenticatedEdgeID string, active config.Config) (ValidatedConfig, error) {
	if strings.TrimSpace(authenticatedEdgeID) == "" {
		return ValidatedConfig{}, fmt.Errorf("authenticated edgeId is required")
	}
	if active.Runtime.EdgeID != authenticatedEdgeID {
		return ValidatedConfig{}, fmt.Errorf("active runtime.edgeId does not match authenticated Edge")
	}

	validated, err := ValidateConfig(rawYAML)
	if err != nil {
		return ValidatedConfig{}, err
	}
	if validated.Config.Runtime.EdgeID != authenticatedEdgeID {
		return ValidatedConfig{}, fmt.Errorf("candidate runtime.edgeId does not match authenticated Edge")
	}
	if validated.Config.Runtime.StateDir != active.Runtime.StateDir {
		return ValidatedConfig{}, fmt.Errorf("candidate runtime.stateDir must preserve the active bootstrap value")
	}
	if validated.Config.Cloud.URL != active.Cloud.URL {
		return ValidatedConfig{}, fmt.Errorf("candidate cloud.url must preserve the active bootstrap value")
	}
	if validated.Config.Cloud.Namespace != active.Cloud.Namespace {
		return ValidatedConfig{}, fmt.Errorf("candidate cloud.namespace must preserve the active bootstrap value")
	}

	return validated, nil
}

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

// ValidatedBusinessConfig represents a validated pure business configuration with its payload revision hash.
type ValidatedBusinessConfig struct {
	Config   config.BusinessConfig
	Revision string
}

// ValidateConfig applies the full Edge parser and supported adapter static checks.
func ValidateConfig(rawYAML []byte) (ValidatedConfig, error) {
	parsed, err := config.Parse(rawYAML)
	if err != nil {
		return ValidatedConfig{}, err
	}
	if err := validateSourceAdapters(parsed.Sources); err != nil {
		return ValidatedConfig{}, err
	}

	return ValidatedConfig{
		Config:   parsed,
		Revision: revisionHex(rawYAML),
	}, nil
}

// ValidateBusinessConfig applies the pure business Edge parser and supported adapter static checks.
func ValidateBusinessConfig(rawYAML []byte) (ValidatedBusinessConfig, error) {
	parsed, err := config.ParseBusiness(rawYAML)
	if err != nil {
		return ValidatedBusinessConfig{}, err
	}
	if err := validateSourceAdapters(parsed.Sources); err != nil {
		return ValidatedBusinessConfig{}, err
	}

	return ValidatedBusinessConfig{
		Config:   parsed,
		Revision: revisionHex(rawYAML),
	}, nil
}

func validateSourceAdapters(sources []config.PollingSourceDefinition) error {
	definitions := source.DefinitionsFromConfig(sources)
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
			return fmt.Errorf("source %q: %w", definition.SourceID, validationErr)
		}
	}

	return nil
}

func revisionHex(rawYAML []byte) string {
	fingerprint := sha256.Sum256(rawYAML)
	return hex.EncodeToString(fingerprint[:])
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

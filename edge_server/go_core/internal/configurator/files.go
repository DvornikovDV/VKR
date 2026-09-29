package configurator

import (
	"fmt"
	"os"

	"edge_server/go_core/internal/configurationstore"
)

type ConfigFileService struct {
	store     configurationstore.Store
	validator ValidationService
}

func NewConfigFileService(targetPath string) (ConfigFileService, error) {
	store, err := configurationstore.NewStore(targetPath)
	if err != nil {
		return ConfigFileService{}, err
	}

	return ConfigFileService{
		store:     store,
		validator: ValidationService{},
	}, nil
}

func (s ConfigFileService) Load() (ConfigLoadResponse, error) {
	raw, err := os.ReadFile(s.store.TargetPath())
	if err != nil {
		if os.IsNotExist(err) {
			return ConfigLoadResponse{Exists: false}, nil
		}
		return ConfigLoadResponse{}, fmt.Errorf("read config: %w", err)
	}

	return ConfigLoadResponse{
		YAML:   string(raw),
		Exists: true,
	}, nil
}

func (s ConfigFileService) Save(rawYAML string) (SaveResponse, error) {
	validation := s.validator.Validate(rawYAML)
	if !validation.Valid {
		return SaveResponse{
			Saved:      false,
			Validation: validation,
		}, nil
	}

	if err := s.store.AtomicWrite([]byte(rawYAML)); err != nil {
		return SaveResponse{}, err
	}

	return SaveResponse{
		Saved:      true,
		Validation: validation,
	}, nil
}

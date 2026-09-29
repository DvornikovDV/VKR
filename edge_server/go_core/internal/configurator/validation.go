package configurator

import "edge_server/go_core/internal/edgeconfig"

type ValidationService struct{}

func (ValidationService) Validate(rawYAML string) ValidationResponse {
	if _, err := edgeconfig.ValidateConfig([]byte(rawYAML)); err != nil {
		return ValidationResponse{
			Valid: false,
			Error: err.Error(),
		}
	}

	return ValidationResponse{Valid: true}
}

package supervisor

import (
	"context"
)

type CloudClient interface {
	FetchConfigs(ctx context.Context, vpsNodeID string, infraToken string) (*NodeConfigsResponseDTO, error)
}

package supervisor

import (
	"context"
)

type MockCloudClient struct {
	FetchConfigsFunc func(ctx context.Context, vpsNodeID string, infraToken string) (*NodeConfigsResponseDTO, error)
}

func (m *MockCloudClient) FetchConfigs(ctx context.Context, vpsNodeID string, infraToken string) (*NodeConfigsResponseDTO, error) {
	if m.FetchConfigsFunc != nil {
		return m.FetchConfigsFunc(ctx, vpsNodeID, infraToken)
	}
	return nil, nil
}

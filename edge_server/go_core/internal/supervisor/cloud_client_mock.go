package supervisor

import (
	"context"
)

type MockCloudClient struct {
	FetchConfigsFunc        func(ctx context.Context, vpsNodeID string, infraToken string) (*NodeConfigsResponseDTO, error)
	RefreshSessionTokenFunc func(ctx context.Context, vpsNodeID string, infraToken string, edgeID string) (string, error)
}

func (m *MockCloudClient) FetchConfigs(ctx context.Context, vpsNodeID string, infraToken string) (*NodeConfigsResponseDTO, error) {
	if m.FetchConfigsFunc != nil {
		return m.FetchConfigsFunc(ctx, vpsNodeID, infraToken)
	}
	return nil, nil
}

func (m *MockCloudClient) RefreshSessionToken(ctx context.Context, vpsNodeID string, infraToken string, edgeID string) (string, error) {
	if m.RefreshSessionTokenFunc != nil {
		return m.RefreshSessionTokenFunc(ctx, vpsNodeID, infraToken, edgeID)
	}
	return "", nil
}

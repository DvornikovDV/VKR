package supervisor

import (
	"context"
	"errors"
)

var (
	// ErrEdgeBlocked indicates Cloud rejected token refresh because the edge server is blocked.
	ErrEdgeBlocked = errors.New("edge server is blocked")
	// ErrEdgeNotFound indicates Cloud could not find the target edge server during token refresh.
	ErrEdgeNotFound = errors.New("edge server not found")
)

type CloudClient interface {
	FetchConfigs(ctx context.Context, vpsNodeID string, infraToken string) (*NodeConfigsResponseDTO, error)
	RefreshSessionToken(ctx context.Context, vpsNodeID string, infraToken string, edgeID string) (string, error)
}

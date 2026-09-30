package supervisor

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

type HTTPCloudClient struct {
	baseURL    string
	httpClient *http.Client
}

func NewHTTPCloudClient(baseURL string) *HTTPCloudClient {
	return &HTTPCloudClient{
		baseURL: baseURL,
		httpClient: &http.Client{
			Timeout: 10 * time.Second,
		},
	}
}

func (c *HTTPCloudClient) FetchConfigs(ctx context.Context, vpsNodeID string, infraToken string) (*NodeConfigsResponseDTO, error) {
	url := fmt.Sprintf("%s/api/internal/edge-nodes/%s/configs", c.baseURL, vpsNodeID)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}

	req.Header.Set("Authorization", "Bearer "+infraToken)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute request: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("unexpected status code: %d", resp.StatusCode)
	}

	var dto NodeConfigsResponseDTO
	if err := json.NewDecoder(resp.Body).Decode(&dto); err != nil {
		return nil, fmt.Errorf("decode response: %w", err)
	}

	return &dto, nil
}

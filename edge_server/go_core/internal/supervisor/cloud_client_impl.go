package supervisor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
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

func (c *HTTPCloudClient) doAuthorizedRequest(ctx context.Context, method, endpoint, infraToken string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, endpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}

	req.Header.Set("Authorization", "Bearer "+infraToken)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute request: %w", err)
	}

	return resp, nil
}

func (c *HTTPCloudClient) FetchConfigs(ctx context.Context, vpsNodeID string, infraToken string) (*NodeConfigsResponseDTO, error) {
	endpoint := fmt.Sprintf("%s/api/internal/edge-nodes/%s/configs", strings.TrimRight(c.baseURL, "/"), url.PathEscape(vpsNodeID))
	resp, err := c.doAuthorizedRequest(ctx, http.MethodGet, endpoint, infraToken)
	if err != nil {
		return nil, err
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

// RefreshSessionToken requests a fresh edge session token from the internal Cloud endpoint.
func (c *HTTPCloudClient) RefreshSessionToken(ctx context.Context, vpsNodeID string, infraToken string, edgeID string) (string, error) {
	endpoint := fmt.Sprintf(
		"%s/api/internal/edge-nodes/%s/tokens/%s",
		strings.TrimRight(c.baseURL, "/"),
		url.PathEscape(vpsNodeID),
		url.PathEscape(edgeID),
	)
	resp, err := c.doAuthorizedRequest(ctx, http.MethodPost, endpoint, infraToken)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK:
		var dto struct {
			SessionToken string `json:"sessionToken"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&dto); err != nil {
			return "", fmt.Errorf("decode response: %w", err)
		}
		if strings.TrimSpace(dto.SessionToken) == "" {
			return "", errors.New("empty session token in response")
		}
		return dto.SessionToken, nil
	case http.StatusForbidden:
		var errPayload struct {
			Error string `json:"error"`
			Code  string `json:"code"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&errPayload); err == nil && errPayload.Code == "blocked" {
			if errPayload.Error != "" {
				return "", fmt.Errorf("%w: %s", ErrEdgeBlocked, errPayload.Error)
			}
			return "", ErrEdgeBlocked
		}
		return "", fmt.Errorf("unexpected status code: %d", resp.StatusCode)
	case http.StatusNotFound:
		return "", ErrEdgeNotFound
	default:
		return "", fmt.Errorf("unexpected status code: %d", resp.StatusCode)
	}
}

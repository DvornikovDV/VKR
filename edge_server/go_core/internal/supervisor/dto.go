package supervisor

type EdgeConfigDTO struct {
	NodeID string `json:"nodeId"`
	EdgeID string `json:"edgeId"`
	Config string `json:"config"`
	// PollingEnabled is the Cloud-owned desired polling state; nil (field absent) means enabled.
	PollingEnabled *bool `json:"pollingEnabled,omitempty"`
}

// IsPollingEnabled returns the desired polling state, defaulting to enabled when the Cloud omitted it.
func (d EdgeConfigDTO) IsPollingEnabled() bool {
	return d.PollingEnabled == nil || *d.PollingEnabled
}

type NodeConfigsResponseDTO struct {
	Configs []EdgeConfigDTO   `json:"configs"`
	Tokens  map[string]string `json:"tokens"`
}

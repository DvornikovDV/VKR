package supervisor

import "encoding/json"

type EdgeConfigDTO struct {
	NodeID string `json:"nodeId"`
	EdgeID string `json:"edgeId"`
	Config string `json:"config"`
}

type NodeConfigsResponseDTO struct {
	Configs []EdgeConfigDTO   `json:"configs"`
	Tokens  map[string]string `json:"tokens"`
}

package cloud

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

type EdgeEventName string

const (
	EdgeEventCapabilitiesCatalog  EdgeEventName = "capabilities_catalog"
	EdgeEventConfigValidate       EdgeEventName = "config_validate"
	EdgeEventConfigValidateResult EdgeEventName = "config_validate_result"
	EdgeEventConfigStage          EdgeEventName = "config_stage"
	EdgeEventConfigStageResult    EdgeEventName = "config_stage_result"
	EdgeEventConfigApplied        EdgeEventName = "config_applied"
	EdgeEventPollingControl       EdgeEventName = "polling_control"
	EdgeEventPollingStatus        EdgeEventName = "polling_status"
)

type PollingAction string

const (
	PollingActionStart PollingAction = "start"
	PollingActionStop  PollingAction = "stop"
)

// PollingControlRequest is the Cloud -> Edge command: {edgeId, action: "start"|"stop"}.
type PollingControlRequest struct {
	EdgeID string
	Action PollingAction
}

// EdgePollingStatus is the Edge -> Cloud confirmation sent after a successful state change.
type EdgePollingStatus struct {
	EdgeID         string `json:"edgeId"`
	PollingEnabled bool   `json:"pollingEnabled"`
}

func ParsePollingControl(payload any, expectedEdgeID string) (PollingControlRequest, error) {
	raw, ok := payload.(map[string]any)
	if !ok {
		return PollingControlRequest{}, fmt.Errorf("polling_control payload must be an object")
	}

	edgeID, err := parseRequiredString(raw, "edgeId")
	if err != nil {
		return PollingControlRequest{}, err
	}
	if strings.TrimSpace(expectedEdgeID) != "" && edgeID != expectedEdgeID {
		return PollingControlRequest{}, fmt.Errorf("polling_control edgeId mismatch: expected %q got %q", expectedEdgeID, edgeID)
	}

	actionRaw, err := parseRequiredString(raw, "action")
	if err != nil {
		return PollingControlRequest{}, err
	}
	action := PollingAction(actionRaw)
	if action != PollingActionStart && action != PollingActionStop {
		return PollingControlRequest{}, fmt.Errorf("polling_control action %q is not recognized", actionRaw)
	}

	return PollingControlRequest{EdgeID: edgeID, Action: action}, nil
}

type CatalogValueType string

const (
	CatalogValueTypeBoolean CatalogValueType = "boolean"
	CatalogValueTypeNumber  CatalogValueType = "number"
	CatalogValueTypeString  CatalogValueType = "string"
)

type EdgeCapabilitiesCatalog struct {
	EdgeServerID string                         `json:"edgeServerId"`
	Telemetry    []EdgeCatalogTelemetryMetric   `json:"telemetry"`
	Commands     []EdgeCatalogCommandCapability `json:"commands"`
}

type EdgeCatalogTelemetryMetric struct {
	DeviceID  string           `json:"deviceId"`
	Metric    string           `json:"metric"`
	ValueType CatalogValueType `json:"valueType,omitempty"`
	Label     string           `json:"label"`
}

type EdgeCatalogCommandCapability struct {
	DeviceID       string           `json:"deviceId"`
	CommandType    CommandType      `json:"commandType"`
	ValueType      CatalogValueType `json:"valueType"`
	Min            *float64         `json:"min,omitempty"`
	Max            *float64         `json:"max,omitempty"`
	ReportedMetric string           `json:"reportedMetric"`
	Label          string           `json:"label"`
}

type EdgeConfigValidateRequest struct {
	OperationID string `json:"operationId"`
	EdgeID      string `json:"edgeId"`
	Revision    string `json:"revision"`
	PayloadYAML string `json:"payloadYaml"`
}

type EdgeConfigValidateResult struct {
	OperationID string `json:"operationId"`
	EdgeID      string `json:"edgeId"`
	Revision    string `json:"revision"`
	Success     bool   `json:"success"`
	Error       string `json:"error,omitempty"`
}

type EdgeConfigStageRequest struct {
	OperationID string `json:"operationId"`
	EdgeID      string `json:"edgeId"`
	Revision    string `json:"revision"`
	PayloadYAML string `json:"payloadYaml"`
}

type EdgeConfigStageResult struct {
	OperationID string `json:"operationId"`
	EdgeID      string `json:"edgeId"`
	Revision    string `json:"revision"`
	Success     bool   `json:"success"`
	Error       string `json:"error,omitempty"`
}

type EdgeConfigApplied struct {
	EdgeID   string `json:"edgeId"`
	Revision string `json:"revision"`
}

type ParseConfigRequestOutcome struct {
	ValidateRequest *EdgeConfigValidateRequest
	StageRequest    *EdgeConfigStageRequest
	OperationID     string
	ValidationError error
	ProtocolError   error
}

func ParseConfigValidateRequest(raw any, expectedEdgeID string) ParseConfigRequestOutcome {
	b, err := json.Marshal(raw)
	if err != nil {
		return ParseConfigRequestOutcome{ProtocolError: fmt.Errorf("marshal raw payload: %w", err)}
	}

	var req EdgeConfigValidateRequest
	if err := json.Unmarshal(b, &req); err != nil {
		return ParseConfigRequestOutcome{ProtocolError: fmt.Errorf("unmarshal config_validate: %w", err)}
	}

	req.OperationID = strings.TrimSpace(req.OperationID)
	req.EdgeID = strings.TrimSpace(req.EdgeID)
	req.Revision = strings.TrimSpace(req.Revision)

	if req.OperationID == "" {
		return ParseConfigRequestOutcome{ProtocolError: fmt.Errorf("operationId is required")}
	}
	
	outcome := ParseConfigRequestOutcome{OperationID: req.OperationID}

	if req.EdgeID == "" {
		outcome.ValidationError = fmt.Errorf("edgeId is required")
		return outcome
	}
	if req.EdgeID != expectedEdgeID {
		outcome.ValidationError = fmt.Errorf("edgeId mismatch: expected %s, got %s", expectedEdgeID, req.EdgeID)
		return outcome
	}
	if req.Revision == "" {
		outcome.ValidationError = fmt.Errorf("revision is required")
		return outcome
	}
	if req.PayloadYAML == "" {
		outcome.ValidationError = fmt.Errorf("payloadYaml is required")
		return outcome
	}

	outcome.ValidateRequest = &req
	return outcome
}

func ParseConfigStageRequest(raw any, expectedEdgeID string) ParseConfigRequestOutcome {
	b, err := json.Marshal(raw)
	if err != nil {
		return ParseConfigRequestOutcome{ProtocolError: fmt.Errorf("marshal raw payload: %w", err)}
	}

	var req EdgeConfigStageRequest
	if err := json.Unmarshal(b, &req); err != nil {
		return ParseConfigRequestOutcome{ProtocolError: fmt.Errorf("unmarshal config_stage: %w", err)}
	}

	req.OperationID = strings.TrimSpace(req.OperationID)
	req.EdgeID = strings.TrimSpace(req.EdgeID)
	req.Revision = strings.TrimSpace(req.Revision)

	if req.OperationID == "" {
		return ParseConfigRequestOutcome{ProtocolError: fmt.Errorf("operationId is required")}
	}
	
	outcome := ParseConfigRequestOutcome{OperationID: req.OperationID}

	if req.EdgeID == "" {
		outcome.ValidationError = fmt.Errorf("edgeId is required")
		return outcome
	}
	if req.EdgeID != expectedEdgeID {
		outcome.ValidationError = fmt.Errorf("edgeId mismatch: expected %s, got %s", expectedEdgeID, req.EdgeID)
		return outcome
	}
	if req.Revision == "" {
		outcome.ValidationError = fmt.Errorf("revision is required")
		return outcome
	}
	if req.PayloadYAML == "" {
		outcome.ValidationError = fmt.Errorf("payloadYaml is required")
		return outcome
	}

	outcome.StageRequest = &req
	return outcome
}

type ConnectErrorCode string

const (
	ConnectErrorEdgeNotFound          ConnectErrorCode = "edge_not_found"
	ConnectErrorBlocked               ConnectErrorCode = "blocked"
	ConnectErrorInvalidCredential     ConnectErrorCode = "invalid_credential"
	ConnectErrorEdgeAuthInternalError ConnectErrorCode = "edge_auth_internal_error"

	// Deprecated: onboarding-era rejection codes are no longer active /edge contract values.
	ConnectErrorOnboardingNotAllowed        ConnectErrorCode = "onboarding_not_allowed"
	ConnectErrorOnboardingPackageMissing    ConnectErrorCode = "onboarding_package_missing"
	ConnectErrorOnboardingPackageExpired    ConnectErrorCode = "onboarding_package_expired"
	ConnectErrorOnboardingPackageReused     ConnectErrorCode = "onboarding_package_reused"
	ConnectErrorPersistentCredentialRevoked ConnectErrorCode = "persistent_credential_revoked"
)

var knownConnectErrorCodes = map[ConnectErrorCode]struct{}{
	ConnectErrorEdgeNotFound:          {},
	ConnectErrorBlocked:               {},
	ConnectErrorInvalidCredential:     {},
	ConnectErrorEdgeAuthInternalError: {},
}

var connectErrorCodePriority = []ConnectErrorCode{
	ConnectErrorEdgeNotFound,
	ConnectErrorBlocked,
	ConnectErrorInvalidCredential,
	ConnectErrorEdgeAuthInternalError,
}

type DisconnectReason string

const (
	DisconnectReasonForced            DisconnectReason = "edge_forced_disconnect"
	DisconnectReasonCredentialRotated DisconnectReason = "credential_rotated"
	DisconnectReasonBlocked           DisconnectReason = "blocked"
	DisconnectReasonClientRequested   DisconnectReason = "client_requested"

	// Deprecated: active /edge lifecycle uses credential_rotated.
	DisconnectReasonTrustRevoked DisconnectReason = "trust_revoked"
)

var knownDisconnectReasons = map[DisconnectReason]struct{}{
	DisconnectReasonForced:            {},
	DisconnectReasonCredentialRotated: {},
	DisconnectReasonBlocked:           {},
	DisconnectReasonClientRequested:   {},
}

var ordinarySocketDisconnectReasonMap = map[string]DisconnectReason{
	"io client disconnect":        DisconnectReasonClientRequested,
	"client namespace disconnect": DisconnectReasonClientRequested,
	"client_requested":            DisconnectReasonClientRequested,
}

type EdgeDisconnect struct {
	EdgeID string
	Reason DisconnectReason
}

type ConnectError struct {
	Code ConnectErrorCode
}

func (e ConnectError) Error() string {
	return string(e.Code)
}

func NewConnectError(message string) error {
	code, ok := parseConnectErrorCode(message)
	if !ok {
		return errors.New(strings.TrimSpace(message))
	}

	return ConnectError{Code: code}
}

func (d EdgeDisconnect) RequiresCredentialReplacement() bool {
	return d.RequiresFreshCredential()
}

func (d EdgeDisconnect) RequiresFreshCredential() bool {
	return d.Reason == DisconnectReasonCredentialRotated || d.Reason == DisconnectReasonBlocked
}

func ParseEdgeDisconnect(payload any, expectedEdgeID string) (EdgeDisconnect, error) {
	raw, ok := payload.(map[string]any)
	if !ok {
		return EdgeDisconnect{}, fmt.Errorf("edge_disconnect payload must be an object")
	}

	edgeID, err := parseRequiredString(raw, "edgeId")
	if err != nil {
		return EdgeDisconnect{}, err
	}
	if strings.TrimSpace(expectedEdgeID) != "" && edgeID != expectedEdgeID {
		return EdgeDisconnect{}, fmt.Errorf("edge_disconnect edgeId mismatch: expected %q got %q", expectedEdgeID, edgeID)
	}

	reasonRaw, err := parseRequiredString(raw, "reason")
	if err != nil {
		return EdgeDisconnect{}, err
	}
	reason := DisconnectReason(reasonRaw)
	if _, ok := knownDisconnectReasons[reason]; !ok {
		return EdgeDisconnect{}, fmt.Errorf("edge_disconnect reason %q is not recognized", reasonRaw)
	}

	return EdgeDisconnect{
		EdgeID: edgeID,
		Reason: reason,
	}, nil
}

func NormalizeSocketDisconnect(reason string, expectedEdgeID string) EdgeDisconnect {
	normalizedReason := normalizeSocketDisconnectReason(reason)

	return EdgeDisconnect{
		EdgeID: strings.TrimSpace(expectedEdgeID),
		Reason: normalizedReason,
	}
}

func NormalizeConnectError(err error) ConnectErrorCode {
	if err == nil {
		return ConnectErrorInvalidCredential
	}

	for current := err; current != nil; current = errors.Unwrap(current) {
		var typed ConnectError
		if errors.As(current, &typed) {
			return typed.Code
		}
		code, ok := parseConnectErrorCode(current.Error())
		if ok {
			return code
		}
	}

	return ConnectErrorInvalidCredential
}

func parseConnectErrorCode(message string) (ConnectErrorCode, bool) {
	normalized := strings.ToLower(strings.TrimSpace(message))
	if normalized == "" {
		return "", false
	}

	for _, code := range connectErrorCodePriority {
		token := string(code)
		if normalized == token || strings.Contains(normalized, token) {
			return code, true
		}
	}

	return "", false
}

func normalizeSocketDisconnectReason(reason string) DisconnectReason {
	normalized := strings.ToLower(strings.TrimSpace(reason))
	if mapped, ok := ordinarySocketDisconnectReasonMap[normalized]; ok {
		return mapped
	}

	typed := DisconnectReason(normalized)
	if _, ok := knownDisconnectReasons[typed]; ok {
		return typed
	}

	return DisconnectReasonForced
}

func parseRequiredString(raw map[string]any, key string) (string, error) {
	value, ok := raw[key].(string)
	if !ok || strings.TrimSpace(value) == "" {
		return "", fmt.Errorf("%s is required", key)
	}

	return strings.TrimSpace(value), nil
}

package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"

	"edge_server/go_core/internal/cliinput"
	"edge_server/go_core/internal/config"
	"edge_server/go_core/internal/source"
)

type edgeControlOptions struct {
	configPath string
	deviceID   string
	command    string
	value      any
}

type edgeControlDependencies struct {
	loadConfig func(path string) (config.Config, error)
	factories  source.FactoryRegistry
}

type commandResultOutput struct {
	DeviceID string               `json:"deviceId"`
	Command  string               `json:"command"`
	Status   source.CommandStatus `json:"status"`
	Reason   string               `json:"reason,omitempty"`
}

func main() {
	interactive := cliinput.IsInteractive(os.Stdin)
	code := runEdgeControlWithInput(
		context.Background(),
		os.Args[1:],
		os.Stdin,
		os.Stdout,
		os.Stderr,
		interactive,
		edgeControlDependencies{},
	)
	if code != 0 && interactive {
		cliinput.Pause(os.Stdin, os.Stdout)
	}
	os.Exit(code)
}

func runEdgeControl(ctx context.Context, args []string, stdout io.Writer, stderr io.Writer, deps edgeControlDependencies) int {
	return runEdgeControlWithInput(ctx, args, nil, stdout, stderr, false, deps)
}

func runEdgeControlWithInput(
	ctx context.Context,
	args []string,
	stdin io.Reader,
	stdout io.Writer,
	stderr io.Writer,
	allowPrompt bool,
	deps edgeControlDependencies,
) int {
	options, err := parseEdgeControlArgs(args, stderr)
	if err != nil {
		fmt.Fprintf(stderr, "edge-control: %v\n", err)
		return 2
	}
	options.configPath, err = cliinput.ResolveConfigPath(
		options.configPath,
		allowPrompt,
		stdin,
		stdout,
		"Enter edge runtime config path: ",
		"--config is required",
	)
	if err != nil {
		fmt.Fprintf(stderr, "edge-control: %v\n", err)
		return 2
	}
	if err := validateEdgeControlOptions(options); err != nil {
		fmt.Fprintf(stderr, "edge-control: %v\n", err)
		return 2
	}

	if deps.loadConfig == nil {
		deps.loadConfig = config.LoadFromFile
	}
	if len(deps.factories) == 0 {
		deps.factories = edgeControlSourceFactories()
	}

	result, err := executeLocalCommand(ctx, options, deps)
	if err != nil {
		fmt.Fprintf(stderr, "edge-control: %v\n", err)
		return 1
	}

	output := commandResultOutput{
		DeviceID: result.DeviceID,
		Command:  result.Command,
		Status:   result.Status,
		Reason:   result.Reason,
	}
	if err := json.NewEncoder(stdout).Encode(output); err != nil {
		fmt.Fprintf(stderr, "edge-control: write command result: %v\n", err)
		return 1
	}

	if result.Status != source.CommandStatusConfirmed {
		return 1
	}

	return 0
}

func parseEdgeControlArgs(args []string, stderr io.Writer) (edgeControlOptions, error) {
	fs := flag.NewFlagSet("edge-control", flag.ContinueOnError)
	fs.SetOutput(stderr)

	configPath := fs.String("config", "", "Path to operator-provided runtime config YAML")
	deviceID := fs.String("device", "", "Device id that owns the command")
	command := fs.String("command", "", "Command type to execute")
	value := fs.String("value", "", "Command value")

	if err := fs.Parse(args); err != nil {
		return edgeControlOptions{}, err
	}

	options := edgeControlOptions{
		configPath: strings.TrimSpace(*configPath),
		deviceID:   strings.TrimSpace(*deviceID),
		command:    strings.TrimSpace(*command),
	}
	valueRaw := strings.TrimSpace(*value)

	if options.command == "" || valueRaw == "" {
		return options, nil
	}
	if options.command != "set_bool" && options.command != "set_number" {
		return edgeControlOptions{}, fmt.Errorf("--command must be set_bool or set_number")
	}

	switch options.command {
	case "set_bool":
		switch strings.ToLower(valueRaw) {
		case "true":
			options.value = true
		case "false":
			options.value = false
		default:
			return edgeControlOptions{}, fmt.Errorf("--value must be true or false for set_bool")
		}
	case "set_number":
		parsed, err := strconv.ParseUint(valueRaw, 10, 16)
		if err != nil {
			if strings.HasPrefix(valueRaw, "-") || errors.Is(err, strconv.ErrRange) {
				return edgeControlOptions{}, fmt.Errorf("--value must be between 0 and 65535 for set_number")
			}
			return edgeControlOptions{}, fmt.Errorf("--value must be an integer register value for set_number")
		}
		options.value = int(parsed)
	}

	return options, nil
}

func validateEdgeControlOptions(options edgeControlOptions) error {
	if options.deviceID == "" {
		return fmt.Errorf("--device is required")
	}
	if options.command == "" {
		return fmt.Errorf("--command is required")
	}
	if options.command != "set_bool" && options.command != "set_number" {
		return fmt.Errorf("--command must be set_bool or set_number")
	}
	if options.value == nil {
		return fmt.Errorf("--value is required")
	}

	return nil
}

func executeLocalCommand(ctx context.Context, options edgeControlOptions, deps edgeControlDependencies) (source.CommandResult, error) {
	cfg, err := deps.loadConfig(options.configPath)
	if err != nil {
		return source.CommandResult{}, fmt.Errorf("load config: %w", err)
	}

	manager := source.NewManager(context.Background(), deps.factories)
	defer manager.ApplyDefinitions(nil)

	if _, err := manager.ApplyDefinitions(source.DefinitionsFromConfig(cfg.Sources)); err != nil {
		return source.CommandResult{}, fmt.Errorf("apply source definitions: %w", err)
	}

	result, err := manager.ExecuteCommand(ctx, source.CommandRequest{
		DeviceID: options.deviceID,
		Command:  options.command,
		Value:    options.value,
	})
	if err != nil {
		return source.CommandResult{}, fmt.Errorf("execute command: %w", err)
	}

	return result, nil
}

func edgeControlSourceFactories() source.FactoryRegistry {
	return source.FactoryRegistry{
		source.ModbusRTUKind: func() (source.Adapter, error) {
			return source.NewModbusSerialAdapter(), nil
		},
		source.ModbusTCPKind: func() (source.Adapter, error) {
			return source.NewModbusTCPAdapter(), nil
		},
	}
}

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"edge_server/go_core/internal/cliinput"
	"edge_server/go_core/internal/credentialinstall"
	"edge_server/go_core/internal/state"
)

type installMode string

const (
	installModeInteractive installMode = "interactive"
	installModeStdin       installMode = "stdin"
)

type edgeCredentialOptions struct {
	subcommand string
	configPath string
	fromStdin  bool
	fixPerms   bool
	mode       installMode
}

type commandIO struct {
	stdin  io.Reader
	stdout io.Writer
	stderr io.Writer
}

type edgeCredentialDependencies struct {
	install func(ctx context.Context, options edgeCredentialOptions, io commandIO) error
}

func main() {
	interactive := cliinput.IsInteractive(os.Stdin)
	code := runEdgeCredentialWithPrompt(
		context.Background(),
		os.Args[1:],
		os.Stdin,
		os.Stdout,
		os.Stderr,
		interactive,
		edgeCredentialDependencies{},
	)
	if code != 0 && interactive {
		cliinput.Pause(os.Stdin, os.Stdout)
	}
	os.Exit(code)
}

func runEdgeCredential(ctx context.Context, args []string, stdin io.Reader, stdout io.Writer, stderr io.Writer, deps edgeCredentialDependencies) int {
	return runEdgeCredentialWithPrompt(ctx, args, stdin, stdout, stderr, false, deps)
}

func runEdgeCredentialWithPrompt(
	ctx context.Context,
	args []string,
	stdin io.Reader,
	stdout io.Writer,
	stderr io.Writer,
	allowPrompt bool,
	deps edgeCredentialDependencies,
) int {
	if allowPrompt && len(args) == 0 {
		args = []string{"install"}
	}
	options, err := parseEdgeCredentialArgs(args, stderr)
	if err != nil {
		fmt.Fprintf(stderr, "edge-credential: %v\n", err)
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
		fmt.Fprintf(stderr, "edge-credential: %v\n", err)
		return 2
	}

	if deps.install == nil {
		deps.install = installEdgeCredential
	}

	if err := deps.install(ctx, options, commandIO{stdin: stdin, stdout: stdout, stderr: stderr}); err != nil {
		fmt.Fprintf(stderr, "edge-credential: %v\n", err)
		return 1
	}

	return 0
}

func parseEdgeCredentialArgs(args []string, stderr io.Writer) (edgeCredentialOptions, error) {
	if len(args) == 0 {
		return edgeCredentialOptions{}, fmt.Errorf("subcommand is required")
	}

	subcommand := strings.TrimSpace(args[0])
	if subcommand != "install" {
		return edgeCredentialOptions{}, fmt.Errorf("unknown subcommand %q", subcommand)
	}

	fs := flag.NewFlagSet("edge-credential install", flag.ContinueOnError)
	fs.SetOutput(stderr)

	configPath := fs.String("config", "", "Path to operator-provided runtime config YAML")
	fromStdin := fs.Bool("from-stdin", false, "Read credential disclosure JSON from stdin")
	fixPerms := fs.Bool("fix-permissions", false, "Repair runtime state directory and managed state file permissions before install")

	if err := fs.Parse(args[1:]); err != nil {
		return edgeCredentialOptions{}, err
	}

	options := edgeCredentialOptions{
		subcommand: subcommand,
		configPath: strings.TrimSpace(*configPath),
		fromStdin:  *fromStdin,
		fixPerms:   *fixPerms,
		mode:       installModeInteractive,
	}
	if options.fromStdin {
		options.mode = installModeStdin
	}
	return options, nil
}

func installEdgeCredential(ctx context.Context, options edgeCredentialOptions, streams commandIO) error {
	if ctx == nil {
		return errors.New("install context is required")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if streams.stdin == nil {
		return errors.New("stdin is required for --from-stdin install")
	}
	if streams.stdout == nil {
		return errors.New("stdout is required")
	}

	installedAt := time.Now().UTC()
	installOptions := credentialinstall.InstallOptions{}
	if options.fixPerms {
		installOptions.Context.PermissionRepair = state.PermissionRepairManagedOnly
	}
	if options.mode == installModeInteractive {
		result, confirmed, err := credentialinstall.InstallInteractivelyWithOptions(options.configPath, streams.stdin, streams.stdout, installedAt, installOptions)
		if err != nil {
			return withPermissionRepairHint(err, options)
		}
		if !confirmed {
			fmt.Fprintln(streams.stdout, "install canceled")
			return nil
		}
		printInstallResult(streams.stdout, result)
		return nil
	}
	if options.mode != installModeStdin {
		return fmt.Errorf("unknown install mode %q", options.mode)
	}

	if streams.stdin == nil {
		return errors.New("stdin is required for --from-stdin install")
	}
	payload, err := io.ReadAll(streams.stdin)
	if err != nil {
		return fmt.Errorf("read credential disclosure from stdin: %w", err)
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	result, err := credentialinstall.InstallFromDisclosureJSONWithOptions(options.configPath, payload, installedAt, installOptions)
	if err != nil {
		return withPermissionRepairHint(err, options)
	}

	printInstallResult(streams.stdout, result)
	return nil
}

func withPermissionRepairHint(err error, options edgeCredentialOptions) error {
	if err == nil || options.fixPerms {
		return err
	}
	message := err.Error()
	if strings.Contains(message, "permissions") || strings.Contains(message, "ACL") {
		return fmt.Errorf("%w; rerun with --fix-permissions or restrict runtime.stateDir ACL manually", err)
	}

	return err
}

func printInstallResult(stdout io.Writer, result credentialinstall.InstallResult) {
	fmt.Fprintf(
		stdout,
		"installed credential: edgeId=%s version=%d source=%s path=%s installedAt=%s\n",
		result.EdgeID,
		result.Version,
		result.Source,
		result.CredentialPath,
		result.InstalledAt.Format(time.RFC3339),
	)
}

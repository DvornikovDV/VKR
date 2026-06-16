package cliinput

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNormalizePathTrimsSpacesAndQuotes(t *testing.T) {
	got := NormalizePath(`  "C:\ProgramData\vkr-edge\edge-runtime.yaml"  `)
	want := `C:\ProgramData\vkr-edge\edge-runtime.yaml`
	if got != want {
		t.Fatalf("expected %q, got %q", want, got)
	}
}

func TestResolveConfigPathReturnsProvidedPathWithoutFileCheck(t *testing.T) {
	got, err := ResolveConfigPath(
		" edge-runtime.yaml ",
		false,
		nil,
		nil,
		"prompt",
		"--config is required",
	)
	if err != nil {
		t.Fatalf("expected provided path to resolve without stat, got %v", err)
	}
	if got != "edge-runtime.yaml" {
		t.Fatalf("expected trimmed path, got %q", got)
	}
}

func TestResolveConfigPathRejectsMissingPathWithoutPrompt(t *testing.T) {
	_, err := ResolveConfigPath("", false, nil, nil, "prompt", "--config is required")
	if err == nil || !strings.Contains(err.Error(), "--config is required") {
		t.Fatalf("expected missing config error, got %v", err)
	}
}

func TestResolveConfigPathPromptsUntilExistingRegularFile(t *testing.T) {
	configPath := filepath.Join(t.TempDir(), "edge-runtime.yaml")
	if err := writeEmptyTestFile(configPath); err != nil {
		t.Fatalf("write test config: %v", err)
	}

	var stdout bytes.Buffer
	got, err := ResolveConfigPath(
		"",
		true,
		strings.NewReader("missing.yaml\n\""+configPath+"\"\n"),
		&stdout,
		"Enter config: ",
		"--config is required",
	)
	if err != nil {
		t.Fatalf("expected prompt to resolve existing file, got %v", err)
	}
	if got != configPath {
		t.Fatalf("expected prompted path %q, got %q", configPath, got)
	}
	if !strings.Contains(stdout.String(), "Config file does not exist") {
		t.Fatalf("expected missing-file feedback, got %q", stdout.String())
	}
}

func writeEmptyTestFile(path string) error {
	return os.WriteFile(path, []byte("runtime: {}\n"), 0o600)
}

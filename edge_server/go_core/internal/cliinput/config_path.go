package cliinput

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

func IsInteractive(file *os.File) bool {
	if file == nil {
		return false
	}

	info, err := file.Stat()
	if err != nil {
		return false
	}

	return info.Mode()&os.ModeCharDevice != 0
}

func ResolveConfigPath(
	current string,
	allowPrompt bool,
	stdin io.Reader,
	stdout io.Writer,
	prompt string,
	missingMessage string,
) (string, error) {
	path := NormalizePath(current)
	if path != "" {
		return path, nil
	}
	if !allowPrompt {
		return "", errors.New(missingMessage)
	}
	if stdin == nil {
		return "", errors.New(missingMessage)
	}
	if stdout == nil {
		stdout = io.Discard
	}

	reader := bufio.NewReader(stdin)
	for {
		fmt.Fprint(stdout, prompt)
		raw, err := reader.ReadString('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return "", fmt.Errorf("read config path: %w", err)
		}

		path = NormalizePath(raw)
		if path == "" {
			if errors.Is(err, io.EOF) {
				return "", errors.New(missingMessage)
			}
			fmt.Fprintln(stdout, "Config path is required.")
			continue
		}

		info, statErr := os.Stat(path)
		if statErr != nil {
			if os.IsNotExist(statErr) {
				fmt.Fprintf(stdout, "Config file does not exist: %s\n", path)
				if errors.Is(err, io.EOF) {
					return "", statErr
				}
				continue
			}
			return "", fmt.Errorf("inspect config file: %w", statErr)
		}
		if info.IsDir() {
			fmt.Fprintf(stdout, "Config path is a directory: %s\n", path)
			if errors.Is(err, io.EOF) {
				return "", fmt.Errorf("config path is a directory: %s", path)
			}
			continue
		}

		return path, nil
	}
}

func NormalizePath(path string) string {
	trimmed := strings.TrimSpace(path)
	if len(trimmed) >= 2 {
		first := trimmed[0]
		last := trimmed[len(trimmed)-1]
		if (first == '"' && last == '"') || (first == '\'' && last == '\'') {
			trimmed = strings.TrimSpace(trimmed[1 : len(trimmed)-1])
		}
	}

	return trimmed
}

func Pause(stdin io.Reader, stdout io.Writer) {
	if stdin == nil {
		return
	}
	if stdout == nil {
		stdout = io.Discard
	}

	fmt.Fprint(stdout, "Press Enter to exit...")
	_, _ = bufio.NewReader(stdin).ReadString('\n')
}

package command

import (
	"os"
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

func renderPython() (string, []string) {
	command := os.Getenv("ComSpec")
	if command == "" {
		command = "cmd.exe"
	}
	// The command line is fixed. The package path and request data travel on stdin.
	return command, []string{"/d", "/c", "scholarseed-skill-python", "-m", "service.cli.plugins", "render-input"}
}

func hideRenderWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}

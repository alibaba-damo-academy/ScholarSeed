//go:build !windows

package command

import "os/exec"

func renderPython() (string, []string) {
	return "scholarseed-skill-python", []string{"-m", "service.cli.plugins", "render-input"}
}

func hideRenderWindow(_ *exec.Cmd) {}

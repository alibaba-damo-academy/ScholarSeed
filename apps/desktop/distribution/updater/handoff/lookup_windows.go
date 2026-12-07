//go:build windows

package handoff

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"syscall"
)

const installationLookupAccess = toolReadData | applicationAttributeAccess | syscall.SYNCHRONIZE

// Match the ancestors of the fixed resources projected to Serve. Codex and
// other signed components do not contribute any sandbox directory grants.
func installationLookupDirectories(root string, manifest Runtime, application []applicationRoot) ([]string, error) {
	root = filepath.Clean(root)
	if !filepath.IsAbs(root) || filepath.Dir(root) == root {
		return nil, errors.New("installation lookup requires an application directory")
	}
	var tools []string
	for _, item := range application {
		tools = append(tools, item.path)
	}
	for _, component := range manifest.Components {
		switch component.Kind {
		case "python", "powershell", "texlive":
		default:
			continue
		}
		directory, err := componentDirectory(root, component)
		if err != nil {
			return nil, err
		}
		entry, err := checkedPath(directory, component.Entry)
		if err != nil {
			return nil, err
		}
		tool := filepath.Dir(entry)
		if component.Kind == "texlive" {
			// TexLive's signed entry is its bin/windows directory.
			tool = filepath.Dir(tool)
		}
		if !inside(directory, tool) {
			return nil, errors.New("installation lookup resource escaped its component")
		}
		tools = append(tools, tool)
	}
	directories := make(map[string]struct{})
	for _, tool := range tools {
		if tool == root || !inside(root, tool) {
			return nil, errors.New("installation lookup resource escaped its application")
		}
		for parent := filepath.Dir(tool); inside(root, parent); parent = filepath.Dir(parent) {
			directories[parent] = struct{}{}
		}
	}
	paths := make([]string, 0, len(directories))
	for path := range directories {
		paths = append(paths, path)
	}
	slices.Sort(paths)
	return paths, nil
}

func (admission *toolAdmission) pinInstallationLookup(root string, manifest Runtime, application []applicationRoot) ([]applicationAsset, func(), error) {
	paths, err := installationLookupDirectories(root, manifest, application)
	if err != nil {
		return nil, nil, err
	}
	pins, err := pinLineage(root)
	if err != nil {
		return nil, nil, fmt.Errorf("pin installation lookup root: %w", err)
	}
	release := func() { closeFiles(pins) }
	var assets []applicationAsset
	// The sorted, complete directory chain holds every parent against replacement
	// before opening its child. Ancestors above the installation are only pinned.
	for _, path := range paths {
		handle, err := toolHandle(path, toolReadControl|applicationAttributeAccess)
		if err != nil {
			release()
			return nil, nil, fmt.Errorf("open installation lookup directory: %w", err)
		}
		pins = append(pins, os.NewFile(uintptr(handle), path))
		if _, err = toolDirectoryIdentity(handle); err != nil {
			release()
			return nil, nil, err
		}
		snapshot, err := admission.applicationSecurity(handle)
		if err != nil {
			release()
			return nil, nil, fmt.Errorf("inspect installation lookup directory: %w", err)
		}
		assets = append(assets, applicationAsset{path: path, handle: handle, security: snapshot})
	}
	return assets, release, nil
}

func (admission *toolAdmission) grantInstallationLookup(assets []applicationAsset) error {
	for _, asset := range assets {
		if err := admission.grantApplicationAsset(asset, installationLookupAccess); err != nil {
			return fmt.Errorf("grant installation lookup directory: %w", err)
		}
	}
	return nil
}

//go:build windows

package handoff

import (
	"bytes"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	aclpolicy "scholarseed.local/desktop/updater/internal/security"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const sandboxMetadata = ".sandbox"
const sandboxMaximumAllowed = 0x02000000
const sandboxLogonSIDPrefix = "S-1-5-5-"
const sandboxLogonSIDSubAuthorities = 3

// A plan retains the no-delete handles and the exact policy qualified for each
// bounded metadata object. The directory is always first.
type sandboxMetadataChange struct {
	handle    syscall.Handle
	before    sandboxSecurity
	acl       []byte
	directory bool
	object    string
}

// The upstream rolling logger uses UTC dates. Only its bounded, direct log
// entries are repaired; credentials, setup inputs and descendants are not walked.
func sandboxMetadataLog(name string) bool {
	if !strings.HasPrefix(name, "sandbox.") || !strings.HasSuffix(name, ".log") {
		return false
	}
	date := strings.TrimSuffix(strings.TrimPrefix(name, "sandbox."), ".log")
	parsed, err := time.Parse("2006-01-02", date)
	return err == nil && parsed.Format("2006-01-02") == date
}

func sandboxMetadataACL(before sandboxSecurity, user, group string, directory bool, readers ...string) ([]byte, error) {
	return sandboxMaintenanceACL(before, user, group, directory, sandboxAncestorACL, readers...)
}

func sandboxBinACL(before sandboxSecurity, user string) ([]byte, error) {
	return sandboxMaintenanceACL(before, user, "", true, sandboxSharedReadACL)
}

func sandboxMaintenanceACL(before sandboxSecurity, user, group string, directory bool, mode sandboxACLMode, readers ...string) ([]byte, error) {
	// Archive review never produces a writable ACL for the old file.
	archiveReview := mode == sandboxLogArchiveACL
	if archiveReview {
		mode = sandboxAncestorACL
	}
	// Keep the write plan separate from the ACL used to review the native
	// group's existing RWX/DELETE allowance. Retained entries stay byte-exact.
	original := before.acl
	if len(original) < toolACLHeaderBytes {
		return nil, sandboxCheckFailure(sandboxRuleACL, errors.New("sandbox metadata ACL truncated"))
	}
	retained := bytes.Clone(original[:toolACLHeaderBytes])
	normalized := before
	normalized.acl = bytes.Clone(retained)
	count := int(binary.LittleEndian.Uint16(original[4:6]))
	position, insert := toolACLHeaderBytes, -1
	kept := 0
	mask := uint32(sandboxDenyMask)
	if directory {
		mask = toolFullAccess
	}
	sufficient := false
	for index := 0; index < count; index++ {
		if position+toolACEHeaderBytes+toolSIDMinimumBytes > len(original) {
			return nil, sandboxCheckFailure(sandboxRuleACE, errors.New("sandbox metadata ACE truncated"))
		}
		ace := original[position:]
		size := int(binary.LittleEndian.Uint16(ace[2:4]))
		if size < toolACEHeaderBytes+toolSIDMinimumBytes || size > len(ace) || int(ace[9])*4+toolACEHeaderBytes+toolSIDMinimumBytes != size {
			return nil, sandboxCheckFailure(sandboxRuleACE, errors.New("sandbox metadata policy is not reviewed"))
		}
		if ace[0] == 1 {
			return nil, sandboxCheckFailure(sandboxRuleDeny, errors.New("sandbox metadata policy is not reviewed"))
		}
		if ace[0] != 0 || ace[1]&^byte(toolKnownACEFlags) != 0 {
			return nil, sandboxCheckFailure(sandboxRuleACE, errors.New("sandbox metadata policy is not reviewed"))
		}
		sid, err := (*syscall.SID)(unsafe.Pointer(&ace[8])).String()
		if err != nil {
			return nil, err
		}
		rawAccess := binary.LittleEndian.Uint32(ace[4:8])
		access := toolMask(rawAccess)
		if sid == sandboxOwnerSID && access != toolFullAccess {
			return nil, sandboxCheckFailure(sandboxRuleOwnerRights, errors.New("sandbox metadata owner-rights policy is not reviewed"))
		}
		// Inherit-only ACEs are still policy on future metadata/bin children.
		// Ancestor traversal validation alone intentionally skips those entries.
		recognized := mode.allowsExistingReader(access) || aclpolicy.RecoveryWriter(sid, user, before.owner) || (group != "" && sid == group)
		for _, reader := range readers {
			if sid == reader && access&^uint32(toolReadExecute) == 0 {
				recognized = true
			}
		}
		if !recognized {
			if archiveReview && !directory && before.owner == user && access&^uint32(toolFullAccess) == 0 {
				position += size
				continue
			}
			// Only a direct daily log owned by the original user may drop
			// an explicit RX grant for a logon outside the current token.
			if directory || mode != sandboxAncestorACL || before.owner != user ||
				ace[1] != 0 || rawAccess != toolReadExecute ||
				ace[9] != sandboxLogonSIDSubAuthorities || !strings.HasPrefix(sid, sandboxLogonSIDPrefix) {
				return nil, sandboxCheckFailure(sandboxRulePrincipal, errors.New("sandbox metadata principal is not reviewed"))
			}
			position += size
			continue
		}
		if ace[1]&toolInheritedACE != 0 && insert < 0 {
			insert = len(retained)
		}
		retained = append(retained, ace[:size]...)
		offset := len(normalized.acl)
		normalized.acl = append(normalized.acl, ace[:size]...)
		kept++
		if sid == group && group != "" {
			if access&^uint32(sandboxDenyMask) != 0 {
				return nil, sandboxCheckFailure(sandboxRuleGroupMask, errors.New("sandbox metadata grants native group excess authority"))
			}
			binary.LittleEndian.PutUint32(normalized.acl[offset+4:offset+8], access&uint32(toolReadExecute))
		}
		required := mask
		if directory && before.owner == sandboxAdminSID {
			required = sandboxDenyMask
		}
		if sid == sandboxAdminSID && ace[1]&toolInheritOnly == 0 && access&required == required {
			sufficient = true
		}
		position += size
	}
	if position != len(original) || int(binary.LittleEndian.Uint16(original[2:4])) != position {
		return nil, sandboxCheckFailure(sandboxRuleACL, errors.New("sandbox metadata ACL has trailing data"))
	}
	for _, acl := range [][]byte{normalized.acl, retained} {
		binary.LittleEndian.PutUint16(acl[2:4], uint16(len(acl)))
		binary.LittleEndian.PutUint16(acl[4:6], uint16(kept))
	}
	if err := validateSandboxACL(normalized, user, group, mode, readers...); err != nil {
		return nil, err
	}
	if archiveReview {
		return nil, nil
	}
	if sufficient {
		return retained, nil
	}
	if before.owner != user {
		return nil, sandboxCheckFailure(sandboxRuleMaintenance, errors.New("sandbox metadata maintenance requires the original owner"))
	}
	sid, err := syscall.StringToSid(sandboxAdminSID)
	if err != nil {
		return nil, err
	}
	ace := make([]byte, toolACEHeaderBytes+sid.Len())
	// A non-inheriting grant keeps existing descendants untouched.
	binary.LittleEndian.PutUint16(ace[2:4], uint16(len(ace)))
	binary.LittleEndian.PutUint32(ace[4:8], mask)
	copyBytes := unsafe.Slice((*byte)(unsafe.Pointer(sid)), sid.Len())
	copy(ace[8:], copyBytes)
	if len(retained)+len(ace) > 65535 || kept == 65535 {
		return nil, sandboxCheckFailure(sandboxRuleACLBound, errors.New("sandbox metadata ACL exceeds bound"))
	}
	if insert < 0 {
		insert = len(retained)
	}
	result := append(bytes.Clone(retained[:insert]), ace...)
	result = append(result, retained[insert:]...)
	binary.LittleEndian.PutUint16(result[2:4], uint16(len(result)))
	binary.LittleEndian.PutUint16(result[4:6], uint16(kept+1))
	return result, nil
}

// SetSecurityInfo on a MAXIMUM_ALLOWED handle does not propagate ACEs to
// existing children. Each direct log is independently pinned and qualified.
func sandboxMetadataWrite(handle syscall.Handle, before sandboxSecurity, acl []byte, directory bool) error {
	current, err := sandboxObjectSnapshot(handle, directory)
	if err != nil {
		return err
	}
	if current.fingerprint() != before.fingerprint() {
		return sandboxCheckFailure(sandboxRuleDrift, errors.New("sandbox metadata changed before repair"))
	}
	if bytes.Equal(acl, before.acl) {
		return nil
	}
	status, _, _ := security.NewProc("SetSecurityInfo").Call(uintptr(handle), toolFileObject, toolDACLInformation, 0, 0, uintptr(unsafe.Pointer(&acl[0])), 0)
	if status != 0 {
		return syscall.Errno(status)
	}
	after, err := sandboxObjectSnapshot(handle, directory)
	if err != nil {
		return err
	}
	if after.owner != before.owner || after.identity != before.identity || (after.control != before.control && after.control != before.control|0x0400) || !bytes.Equal(after.acl, acl) {
		return sandboxCheckFailure(sandboxRulePostcondition, errors.New("sandbox metadata repair changed unexpected security state"))
	}
	return nil
}

// Requalify the entire pending plan before any metadata write. Keep the
// original handles and object bindings; only a freshly reviewed ACL may differ.
func sandboxMetadataReplan(home, user, group string, changes []sandboxMetadataChange, readers ...string) ([]sandboxMetadataChange, error) {
	if err := sandboxMetadataAncestors(home, user, group, readers...); err != nil {
		return nil, err
	}
	fresh := make([]sandboxMetadataChange, 0, len(changes))
	for _, change := range changes {
		current, err := sandboxObjectSnapshot(change.handle, change.directory)
		if err != nil {
			return nil, sandboxMetadataFailure(change.object, err)
		}
		if current.identity != change.before.identity || current.owner != change.before.owner || current.control != change.before.control {
			return nil, sandboxMetadataFailure(change.object, sandboxCheckFailure(sandboxRuleDrift, errors.New("sandbox metadata binding changed before replanning")))
		}
		acl, err := sandboxMetadataACL(current, user, group, change.directory, readers...)
		if err != nil {
			return nil, sandboxMetadataFailure(change.object, err)
		}
		fresh = append(fresh, sandboxMetadataChange{change.handle, current, acl, change.directory, change.object})
	}
	return fresh, nil
}

func sandboxMetadataApply(home, user, group string, changes []sandboxMetadataChange, readers ...string) error {
	if len(changes) == 0 {
		return nil
	}
	first := changes[0]
	if err := sandboxMetadataWrite(first.handle, first.before, first.acl, first.directory); err != nil {
		var check *sandboxCheckError
		if first.object != sandboxObjectMetadata || !first.directory || !errors.As(err, &check) || check.rule != sandboxRuleDrift {
			return sandboxMetadataFailure(first.object, err)
		}
		var replanErr error
		changes, replanErr = sandboxMetadataReplan(home, user, group, changes, readers...)
		if replanErr != nil {
			return replanErr
		}
	} else {
		changes = changes[1:]
	}
	// A directory replan is allowed only above, before any metadata mutation.
	// Every later failure, including a second drift or any log drift, is terminal.
	for _, change := range changes {
		if err := sandboxMetadataWrite(change.handle, change.before, change.acl, change.directory); err != nil {
			return sandboxMetadataFailure(change.object, err)
		}
	}
	return nil
}

func sandboxMetadataAncestors(home, user, group string, readers ...string) error {
	ancestor, err := sandboxCheckAncestors(filepath.Dir(filepath.Dir(home)), home, user, group, readers...)
	return sandboxMetadataFailure(ancestor.object, err)
}

func sandboxPrepareMetadata(home, user, group string, readers ...string) (failure error) {
	object := sandboxObjectMetadata
	defer func() { failure = sandboxMetadataFailure(object, failure) }()
	if err := sandboxMetadataAncestors(home, user, group, readers...); err != nil {
		return err
	}
	if err := sandboxPrepareBin(home, user); err != nil {
		return err
	}
	target := filepath.Join(home, sandboxMetadata)
	if _, err := createSandboxDirectory(target, user); err != nil {
		return err
	}
	dir, err := sandboxOpen(target, sandboxMaximumAllowed)
	if err != nil {
		return err
	}
	directory := os.NewFile(uintptr(dir), target)
	defer directory.Close()
	var changes []sandboxMetadataChange
	defer func() {
		for _, change := range changes {
			if !change.directory {
				syscall.CloseHandle(change.handle)
			}
		}
	}()
	before, err := sandboxSnapshot(dir)
	if err != nil {
		return err
	}
	acl, err := sandboxMetadataACL(before, user, group, true, readers...)
	if err != nil {
		return err
	}
	changes = append(changes, sandboxMetadataChange{dir, before, acl, true, sandboxObjectMetadata})
	entries, err := directory.ReadDir(-1)
	if err != nil {
		return err
	}
	today := "sandbox." + time.Now().UTC().Format(time.DateOnly) + ".log"
	var rollover *sandboxMetadataChange
	var activePath string
	logCount := 0
	for _, entry := range entries {
		// Future-dated entries may become active across UTC midnight. Historical
		// entries are only retention candidates for the native rolling logger.
		base := strings.ToLower(entry.Name())
		if base < today || !sandboxMetadataLog(base) {
			continue
		}
		object = sandboxObjectLog
		logCount++
		if logCount > sandboxLogLimit {
			return &sandboxCheckError{cause: errors.New("sandbox metadata log count exceeds bound"), rule: sandboxRuleLogBound, count: logCount}
		}
		name, err := syscall.UTF16PtrFromString(filepath.Join(target, entry.Name()))
		if err != nil {
			return err
		}
		handle, err := syscall.CreateFile(name, sandboxMaximumAllowed, syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE, nil, syscall.OPEN_EXISTING, syscall.FILE_FLAG_OPEN_REPARSE_POINT, 0)
		if err != nil {
			return err
		}
		before, err := sandboxObjectSnapshot(handle, false)
		if err != nil {
			syscall.CloseHandle(handle)
			return err
		}
		acl, err := sandboxMetadataACL(before, user, group, false, readers...)
		if err != nil {
			var check *sandboxCheckError
			if base == today && rollover == nil && before.owner == user && errors.As(err, &check) && check.rule == sandboxRulePrincipal {
				// Check every remaining ACE before preserving the old object.
				_, err = sandboxMaintenanceACL(before, user, group, false, sandboxLogArchiveACL, readers...)
				if err == nil {
					defer syscall.CloseHandle(handle)
					rollover = &sandboxMetadataChange{handle: handle, before: before, object: sandboxObjectLog}
					activePath = filepath.Join(target, entry.Name())
					continue
				}
			}
			syscall.CloseHandle(handle)
			return err
		}

		changes = append(changes, sandboxMetadataChange{handle, before, acl, false, sandboxObjectLog})
	}
	if err := sandboxMetadataApply(home, user, group, changes, readers...); err != nil {
		return err
	}
	if rollover != nil {
		// Keep MAXIMUM_ALLOWED for non-propagating ACL maintenance. Its DELETE
		// access can conflict with child renames on Windows Server 2019.
		maintained, err := sandboxSnapshot(dir)
		if err != nil {
			return err
		}
		if err := directory.Close(); err != nil {
			return err
		}
		parent, err := sandboxOpen(target, toolReadControl|syscall.FILE_LIST_DIRECTORY)
		if err != nil {
			return err
		}
		defer syscall.CloseHandle(parent)
		current, err := sandboxSnapshot(parent)
		if err != nil {
			return err
		}
		if current.fingerprint() != maintained.fingerprint() {
			return sandboxCheckFailure(sandboxRuleDrift, errors.New("daily log directory changed before rollover"))
		}
		return sandboxRotateDailyLog(parent, activePath, user, group, *rollover, readers...)
	}
	return nil
}

// Native elevated setup cannot create this sibling beneath the original user's
// private Home. Prepare only the directory; native code owns helper contents and
// its protected RX sandbox policy. Never traverse or change binary descendants.
func sandboxPrepareBin(home, user string) (failure error) {
	defer func() { failure = sandboxMetadataFailure(sandboxObjectBin, failure) }()
	target := filepath.Join(home, ".sandbox-bin")
	if _, err := createSandboxDirectory(target, user); err != nil {
		return err
	}
	handle, err := sandboxOpen(target, sandboxMaximumAllowed)
	if err != nil {
		return err
	}
	defer syscall.CloseHandle(handle)
	before, err := sandboxSnapshot(handle)
	if err != nil {
		return err
	}
	acl, err := sandboxBinACL(before, user)
	if err != nil {
		return err
	}
	return sandboxMetadataWrite(handle, before, acl, true)
}

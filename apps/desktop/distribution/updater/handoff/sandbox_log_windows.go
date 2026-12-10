//go:build windows

package handoff

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"syscall"
	"unsafe"
)

// Both the original and the replacement remain pinned. FileRenameInfo binds
// the source by handle and ReplaceIfExists stays false, including on rollback.
func sandboxRenameLog(handle syscall.Handle, destination string) error {
	name, err := syscall.UTF16FromString(destination)
	if err != nil {
		return err
	}
	type renameInfo struct {
		flags  uint32
		root   syscall.Handle
		length uint32
		name   uint16
	}
	var header renameInfo
	offset := int(unsafe.Offsetof(header.name))
	data := make([]byte, offset+len(name)*2)
	(*renameInfo)(unsafe.Pointer(&data[0])).length = uint32((len(name) - 1) * 2)
	for i, c := range name {
		binary.LittleEndian.PutUint16(data[offset+2*i:], c)
	}
	const fileRenameInfo = 3
	ok, _, callErr := kernel.NewProc("SetFileInformationByHandle").Call(uintptr(handle), fileRenameInfo, uintptr(unsafe.Pointer(&data[0])), uintptr(len(data)))
	if ok == 0 {
		return callErr
	}
	return nil
}

func sandboxRotateDailyLog(dir syscall.Handle, path, user, group string, old sandboxMetadataChange, readers ...string) (failure error) {
	parent, err := sandboxSnapshot(dir)
	if err != nil {
		return err
	}
	plan, err := sandboxMetadataACL(parent, user, group, true, readers...)
	if err != nil {
		return err
	}
	if !bytes.Equal(plan, parent.acl) {
		return sandboxCheckFailure(sandboxRuleDrift, errors.New("daily log directory requires new maintenance"))
	}
	suffix := rand.Text()
	name, err := syscall.UTF16PtrFromString(path + ".pending-" + suffix + ".tmp")
	if err != nil {
		return err
	}
	// Assign the original user at creation even under their elevated token.
	// Inherit normal native log permissions from the qualified directory.
	owner, err := syscall.UTF16PtrFromString("O:" + user)
	if err != nil {
		return err
	}
	var descriptor unsafe.Pointer
	ok, _, callErr := security.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW").Call(uintptr(unsafe.Pointer(owner)), toolDescriptorRevision, uintptr(unsafe.Pointer(&descriptor)), 0)
	if ok == 0 {
		return callErr
	}
	defer kernel.NewProc("LocalFree").Call(uintptr(descriptor))
	attrs := syscall.SecurityAttributes{Length: uint32(unsafe.Sizeof(syscall.SecurityAttributes{})), SecurityDescriptor: uintptr(descriptor)}
	fresh, err := syscall.CreateFile(name, sandboxMaximumAllowed, 0, &attrs, syscall.CREATE_NEW, syscall.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return err
	}
	defer syscall.CloseHandle(fresh)
	defer func() {
		if failure != nil {
			remove := byte(1)
			ok, _, err := kernel.NewProc("SetFileInformationByHandle").Call(uintptr(fresh), applicationDisposition, uintptr(unsafe.Pointer(&remove)), 1)
			if ok == 0 {
				failure = errors.Join(failure, err)
			}
		}
	}()
	before, err := sandboxObjectSnapshot(fresh, false)
	if err != nil {
		return err
	}
	if before.owner != user {
		return sandboxCheckFailure(sandboxRuleOwner, errors.New("unexpected new daily log owner"))
	}
	acl, err := sandboxMetadataACL(before, user, group, false, readers...)
	if err != nil {
		return err
	}
	if err := sandboxMetadataWrite(fresh, before, acl, false); err != nil {
		return err
	}
	current, err := sandboxObjectSnapshot(old.handle, false)
	if err != nil {
		return err
	}
	if current.fingerprint() != old.before.fingerprint() {
		return sandboxCheckFailure(sandboxRuleDrift, errors.New("daily log changed before rollover"))
	}
	now, err := sandboxSnapshot(dir)
	if err != nil {
		return err
	}
	if now.fingerprint() != parent.fingerprint() {
		return sandboxCheckFailure(sandboxRuleDrift, errors.New("daily log directory changed before rollover"))
	}
	// Keep the archive eligible for native retention (sandbox prefix, log
	// suffix), without colliding with a date the writer can append to.
	if err := sandboxRenameLog(old.handle, path+".recovered-"+suffix+".log"); err != nil {
		return err
	}
	if err := sandboxRenameLog(fresh, path); err != nil {
		return errors.Join(err, sandboxRenameLog(old.handle, path))
	}
	return nil
}

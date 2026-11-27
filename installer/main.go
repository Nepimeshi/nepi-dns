package main

import (
	_ "embed"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

//go:embed payload.zip
var payloadZip []byte

//go:embed wizard.ps1
var wizardScript []byte

var (
	shell32      = syscall.NewLazyDLL("shell32.dll")
	shellExecW   = shell32.NewProc("ShellExecuteW")
)

func isAdmin() bool {
	cmd := exec.Command("net", "session")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd.Run() == nil
}

func relaunchAsAdmin() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	verb, _ := syscall.UTF16PtrFromString("runas")
	file, _ := syscall.UTF16PtrFromString(exe)
	cwd, _ := os.Getwd()
	dir, _ := syscall.UTF16PtrFromString(cwd)
	shellExecW.Call(
		0,
		uintptr(unsafe.Pointer(verb)),
		uintptr(unsafe.Pointer(file)),
		0,
		uintptr(unsafe.Pointer(dir)),
		1, // SW_SHOWNORMAL
	)
}

func main() {
	if !isAdmin() {
		relaunchAsAdmin()
		return
	}

	tmpDir, err := os.MkdirTemp("", "nepi-dns-setup-*")
	if err != nil {
		return
	}
	defer os.RemoveAll(tmpDir)

	zipPath := filepath.Join(tmpDir, "payload.zip")
	psPath := filepath.Join(tmpDir, "wizard.ps1")

	if err := os.WriteFile(zipPath, payloadZip, 0600); err != nil {
		return
	}
	if err := os.WriteFile(psPath, wizardScript, 0600); err != nil {
		return
	}

	cmd := exec.Command(
		"powershell.exe",
		"-NoProfile",
		"-ExecutionPolicy", "Bypass",
		"-WindowStyle", "Hidden",
		"-File", psPath,
		"-PayloadZip", zipPath,
	)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	_ = cmd.Run()
}

package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/command"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	code := command.Run(ctx, os.Args[1:], os.Stdin, os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}

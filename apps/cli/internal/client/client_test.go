package client

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/catalog"
)

func server(t *testing.T, handler http.HandlerFunc) Grant {
	t.Helper()
	grant := Grant{SessionID: "test-turn", Token: "test-token"}
	network, address := "tcp", "127.0.0.1:0"
	if runtime.GOOS == "darwin" {
		directory, err := os.MkdirTemp("/tmp", "ss-cli-")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { os.RemoveAll(directory) })
		network, address = "unix", filepath.Join(directory, "api.sock")
		grant.Socket = address
	}
	listener, err := net.Listen(network, address)
	if err != nil {
		t.Fatal(err)
	}
	if network == "tcp" {
		grant.BaseURL = "http://" + listener.Addr().String()
	}
	service := &http.Server{Handler: handler}
	go service.Serve(listener)
	t.Cleanup(func() { service.Close() })
	return grant
}

func TestReceiptAndSingleDispatch(t *testing.T) {
	wire := catalog.Load().Wire
	op := catalog.Operation{Route: "/receipt", Timeout: 1}
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	t.Setenv("ALL_PROXY", "http://127.0.0.1:1")
	var count atomic.Int32
	grant := server(t, func(response http.ResponseWriter, request *http.Request) {
		count.Add(1)
		if request.Method != "POST" || request.URL.Path != op.Route ||
			request.Header.Get(wire.SessionHeader) != "test-turn" ||
			request.Header.Get(wire.TokenHeader) != "test-token" ||
			request.Header.Get(wire.InvocationHeader) != "call-id" {
			t.Error("wrong wire request")
		}
		body, _ := io.ReadAll(request.Body)
		if string(body) != `{"explicit":null}` {
			t.Errorf("input changed: %s", body)
		}
		response.WriteHeader(http.StatusConflict)
		io.WriteString(response, `{"ok":false,"error":"revision_conflict","status":"partial","retry_files":[{"path":"report.md"}],"expected_revision":9007199254740993}`)
	})
	result, err := Execute(context.Background(), wire, grant, op, []byte(`{"explicit":null}`), "call-id", false)
	if err != nil || string(result["expected_revision"]) != "9007199254740993" ||
		string(result["retry_files"]) != `[{"path":"report.md"}]` || count.Load() != 1 {
		t.Fatalf("outcome changed: %v, %v, %d requests", result, err, count.Load())
	}
}

func TestBlockingWaitAndCancellation(t *testing.T) {
	wire := catalog.Load().Wire
	op := catalog.Operation{Route: "/confirmation", Timeout: 1}
	grant := server(t, func(response http.ResponseWriter, request *http.Request) {
		select {
		case <-request.Context().Done():
		case <-time.After(1150 * time.Millisecond):
			io.WriteString(response, `{"ok":true}`)
		}
	})
	_, err := Execute(context.Background(), wire, grant, op, []byte("{}"), "one", false)
	var failure Failure
	if !errors.As(err, &failure) || failure.Code != "bridge_transport_timeout" {
		t.Fatalf("ordinary request did not time out: %v", err)
	}
	result, err := Execute(context.Background(), wire, grant, op, []byte("{}"), "two", true)
	if err != nil || string(result["ok"]) != "true" {
		t.Fatalf("confirmation was cut short: %v %v", result, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, err = Execute(ctx, wire, grant, op, []byte("{}"), "three", true); err == nil {
		t.Fatal("blocking call ignored context cancellation")
	}
}

func TestRejectsRedirect(t *testing.T) {
	wire := catalog.Load().Wire
	op := catalog.Operation{Route: "/redirect", Timeout: 1}
	grant := server(t, func(response http.ResponseWriter, request *http.Request) {
		if request.URL.Path != op.Route {
			t.Error("followed redirect")
			return
		}
		http.Redirect(response, request, "/should-not-run", http.StatusTemporaryRedirect)
	})
	_, err := Execute(context.Background(), wire, grant, op, []byte("{}"), "id", false)
	var failure Failure
	if !errors.As(err, &failure) || failure.Code != "bridge_response_invalid" {
		t.Errorf("redirect got %v", err)
	}
}

func TestReadsLargeReceipt(t *testing.T) {
	wire := catalog.Load().Wire
	op := catalog.Operation{Route: "/receipt", Timeout: 1}
	text := strings.Repeat("文", 23_000)
	grant := server(t, func(response http.ResponseWriter, request *http.Request) {
		if err := json.NewEncoder(response).Encode(map[string]any{"ok": true, "text": text}); err != nil {
			t.Errorf("write receipt: %v", err)
		}
	})
	result, err := Execute(context.Background(), wire, grant, op, []byte("{}"), "id", false)
	if err != nil {
		t.Fatal(err)
	}
	var decoded string
	if err := json.Unmarshal(result["text"], &decoded); err != nil || decoded != text {
		t.Fatalf("receipt text was not preserved: got %d bytes, %v", len(decoded), err)
	}
}

func TestObservationUsesOnlyDedicatedContextAndHeader(t *testing.T) {
	registry := catalog.Load()
	var op catalog.Operation
	for _, candidate := range registry.Operations {
		if candidate.Capability == "task" && candidate.Name == "observe" {
			op = candidate
		}
	}
	if op.ContextEnv == "" || op.TokenHeader == "" {
		t.Fatal("missing dedicated observation transport")
	}
	var count atomic.Int32
	grant := server(t, func(response http.ResponseWriter, request *http.Request) {
		count.Add(1)
		if request.URL.Path != op.Route || request.Header.Get(op.TokenHeader) != "test-token" || request.Header.Get(registry.Wire.TokenHeader) != "" {
			t.Error("observation leaked generic authority or used wrong endpoint")
		}
		io.WriteString(response, `{"ok":true}`)
	})
	if _, err := Execute(context.Background(), registry.Wire, grant, op, []byte("{}"), "id", false); !errors.Is(err, ContextUnavailable) {
		t.Fatalf("generic context authorized observation: %v", err)
	}
	if count.Load() != 0 {
		t.Fatal("generic context reached server")
	}
	grant.ContextEnv = op.ContextEnv
	if _, err := Execute(context.Background(), registry.Wire, grant, op, []byte("{}"), "id", false); err != nil {
		t.Fatal(err)
	}
	if count.Load() != 1 {
		t.Fatal("dedicated context did not dispatch once")
	}
}

package client

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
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

func TestRedirectAndResponseLimit(t *testing.T) {
	wire := catalog.Load().Wire
	wire.ResponseLimit = 32
	grant := server(t, func(response http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/redirect":
			http.Redirect(response, request, "/should-not-run", http.StatusTemporaryRedirect)
		case "/large":
			io.WriteString(response, `{"ok":true,"overflow":"12345678901"}`)
		default:
			t.Error("followed redirect")
		}
	})
	for path, code := range map[string]string{"/redirect": "bridge_response_invalid", "/large": "bridge_response_too_large"} {
		_, err := Execute(context.Background(), wire, grant, catalog.Operation{Route: path, Timeout: 1}, []byte("{}"), "id", false)
		var failure Failure
		if !errors.As(err, &failure) || failure.Code != code {
			t.Errorf("%s got %v", path, err)
		}
	}
}

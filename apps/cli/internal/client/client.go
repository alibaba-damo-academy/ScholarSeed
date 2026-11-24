// Package client uses one live turn grant for one local Serve request.
package client

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/catalog"
	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/files"
)

type Failure struct {
	Code string
	Next string
}

func (failure Failure) Error() string { return failure.Code }

var ContextUnavailable = Failure{
	"bridge_context_unavailable",
	"Use a current ScholarSeed turn. If you pass --context-file, give the absolute path to that turn's host-issued context file. Start a new turn if the previous turn ended.",
}

type Grant struct {
	ContextEnv string `json:"context_env"`
	Version    int    `json:"version"`
	SessionID  string `json:"session_id"`
	Token      string `json:"token"`
	BaseURL    string `json:"base_url"`
	Socket     string `json:"socket"`
	Workdir    string `json:"workdir"`
}

func ReadGrant(wire catalog.Wire, path string) (Grant, error) {
	var grant Grant
	if !filepath.IsAbs(path) {
		return grant, ContextUnavailable
	}
	raw, err := files.Private(path, wire.ContextLimit)
	if err != nil || json.Unmarshal(raw, &grant) != nil || grant.Version != wire.ContextVersion ||
		grant.SessionID == "" || grant.Token == "" || !filepath.IsAbs(grant.Workdir) {
		return Grant{}, ContextUnavailable
	}
	return grant, nil
}

type timedConnection struct {
	net.Conn
	timeout  time.Duration
	blocking bool
}

func (c timedConnection) Read(buf []byte) (int, error) {
	if !c.blocking {
		if err := c.SetReadDeadline(time.Now().Add(c.timeout)); err != nil {
			return 0, err
		}
	}
	return c.Conn.Read(buf)
}

func (c timedConnection) Write(buf []byte) (int, error) {
	if err := c.SetWriteDeadline(time.Now().Add(c.timeout)); err != nil {
		return 0, err
	}
	return c.Conn.Write(buf)
}

func endpoint(wire catalog.Wire, grant Grant) (base, network, destination string, err error) {
	invalid := Failure{"bridge_address_invalid", ContextUnavailable.Next}
	if grant.Socket != "" {
		if runtime.GOOS == "windows" || !filepath.IsAbs(grant.Socket) {
			return "", "", "", invalid
		}
		return wire.UnixBaseURL, "unix", grant.Socket, nil
	}
	if runtime.GOOS == "darwin" {
		return "", "", "", invalid
	}
	base = strings.TrimRight(grant.BaseURL, "/")
	address, parseErr := url.Parse(base)
	if parseErr != nil || address.Scheme != "http" || address.User != nil || address.Path != "" ||
		address.RawQuery != "" || address.ForceQuery || strings.Contains(base, "#") {
		return "", "", "", invalid
	}
	host := address.Hostname()
	switch host {
	case "localhost":
		host = "127.0.0.1"
	case "127.0.0.1", "::1":
	default:
		return "", "", "", Failure{"bridge_secure_transport_required", ContextUnavailable.Next}
	}
	port := address.Port()
	if port == "" {
		port = "80"
	}
	return base, "tcp", net.JoinHostPort(host, port), nil
}

func Execute(ctx context.Context, wire catalog.Wire, grant Grant, op catalog.Operation, body []byte, callID string, blocking bool) (map[string]json.RawMessage, error) {
	if op.ContextEnv != "" && grant.ContextEnv != op.ContextEnv {
		return nil, ContextUnavailable
	}
	base, network, destination, err := endpoint(wire, grant)
	if err != nil {
		return nil, err
	}
	timeout := time.Duration(op.Timeout) * time.Second
	dialer := net.Dialer{Timeout: timeout}
	transport := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			conn, err := dialer.DialContext(ctx, network, destination)
			if err != nil {
				return nil, err
			}
			return timedConnection{conn, timeout, blocking}, nil
		},
	}
	httpClient := &http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, base+op.Route, bytes.NewReader(body))
	if err != nil {
		return nil, Failure{"bridge_address_invalid", ContextUnavailable.Next}
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set(wire.SessionHeader, grant.SessionID)
	tokenHeader := wire.TokenHeader
	if op.TokenHeader != "" {
		tokenHeader = op.TokenHeader
	}
	request.Header.Set(tokenHeader, grant.Token)
	request.Header.Set(wire.InvocationHeader, callID)
	recovery := "Check the operation's existing receipt or read current product state. If you cannot verify the outcome, report it as unknown before deciding whether to retry."
	response, err := httpClient.Do(request)
	if err != nil {
		var netError net.Error
		switch {
		case errors.Is(err, context.Canceled):
			return nil, Failure{"bridge_request_cancelled", recovery}
		case errors.As(err, &netError) && netError.Timeout():
			return nil, Failure{"bridge_transport_timeout", recovery}
		default:
			return nil, Failure{"bridge_transport_failed", recovery}
		}
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	if err != nil {
		var netError net.Error
		if errors.As(err, &netError) && netError.Timeout() {
			return nil, Failure{"bridge_transport_timeout", recovery}
		}
		return nil, Failure{"bridge_transport_failed", recovery}
	}
	var result map[string]json.RawMessage
	if response.StatusCode >= 300 && response.StatusCode < 400 ||
		json.Unmarshal(raw, &result) != nil || result == nil {
		return nil, Failure{"bridge_response_invalid", recovery}
	}
	return result, nil
}

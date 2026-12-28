package main

import (
	"context"
	"errors"
	"net"
	"strings"
	"time"

	"github.com/nic-southern/lockhaven/apps/lockhaven-app/core/tunnel"
)

// dial keeps trying while the hub opens the port.
func dial(ctx context.Context, t *tunnel.Tunnel, address string, port int) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, connectTimeout)
	defer cancel()
	for {
		attempt, done := context.WithTimeout(ctx, dialTimeout)
		conn, err := t.Dial(attempt, address, port)
		done()
		if err == nil {
			return conn, nil
		}
		if errors.Is(err, tunnel.ErrAddress) {
			return nil, err
		}
		if strings.Contains(err.Error(), "refused") {
			// The hub drops what it blocks, so this came from the device.
			return nil, errRefused
		}
		select {
		case <-ctx.Done():
			if ctx.Err() == context.Canceled {
				return nil, context.Canceled
			}
			if t.LastHandshake().IsZero() {
				return nil, errNoHub
			}
			return nil, errNoAnswer
		case <-time.After(300 * time.Millisecond):
		}
	}
}

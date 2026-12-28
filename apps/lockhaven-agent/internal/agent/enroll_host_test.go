package agent

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/collect"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/hub"
)

func TestEnrollHostTellsRefusalFromOutage(t *testing.T) {
	for _, test := range []struct {
		status  int
		body    string
		refused bool
	}{
		{http.StatusConflict, `{"error":"This device changed after it was approved."}`, true},
		{http.StatusBadGateway, `bad gateway`, false},
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(test.status)
			_, _ = w.Write([]byte(test.body))
		}))
		_, _, refused, err := enrollHost(hub.New(server.URL), "token", collect.HostIdentity{}, nil)
		server.Close()
		if err == nil || refused != test.refused {
			t.Errorf("%d: refused %v, err %v", test.status, refused, err)
		}
	}
}

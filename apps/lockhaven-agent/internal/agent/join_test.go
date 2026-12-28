package agent

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/hub"
)

// fakeHub answers each status request with the next entry; the last repeats.
func fakeHub(t *testing.T, answers ...string) (*hub.Client, *[]string) {
	t.Helper()
	t.Setenv("LOCKHAVEN_STATE_DIR", t.TempDir())
	t.Setenv("LOCKHAVEN_RUN_DIR", t.TempDir())
	before := joinPoll
	joinPoll = time.Millisecond
	t.Cleanup(func() { joinPoll = before })
	var secrets []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch r.URL.Path {
		case "/api/agent/join":
			secrets = append(secrets, body["secret"].(string))
			_, _ = w.Write([]byte(`{"code":"BCDF-GHJK"}`))
		case "/api/agent/join/status":
			answer := answers[0]
			if len(answers) > 1 {
				answers = answers[1:]
			}
			if answer == "down" {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			_, _ = w.Write([]byte(`{"status":"` + answer + `"}`))
		}
	}))
	t.Cleanup(server.Close)
	return hub.New(server.URL), &secrets
}

func TestJoinKeepsItsCodeWhenHubIsUnreachable(t *testing.T) {
	client, secrets := fakeHub(t, "pending", "down", "pending", "expired")
	problem := ""
	if _, err := joinOnce(nil, client, &problem, func(string) {}); err == nil {
		t.Fatal("an unreachable Hub must be reported")
	}
	status, _ := readStatus()
	if status.State != StateWaiting || status.Code != "BCDF-GHJK" {
		t.Fatalf("status %+v", status)
	}
	if !strings.Contains(status.text(), "/add-device?code=BCDF-GHJK") {
		t.Fatal(status.text())
	}
	if _, err := joinOnce(nil, client, &problem, func(string) {}); err != nil {
		t.Fatal(err)
	}
	if (*secrets)[0] != (*secrets)[1] {
		t.Fatal("the same request must be continued")
	}
	if _, err := os.Stat(secretFile()); !os.IsNotExist(err) {
		t.Fatal("an expired request must not be reused")
	}
}

func TestDeclinedDeviceStopsAsking(t *testing.T) {
	client, secrets := fakeHub(t, "declined")
	stop := make(chan struct{})
	time.AfterFunc(50*time.Millisecond, func() { close(stop) })
	problem := ""
	if done, err := joinOnce(stop, client, &problem, func(string) {}); done || err != nil {
		t.Fatal(done, err)
	}
	status, _ := readStatus()
	if status.State != StateDeclined || len(*secrets) != 1 {
		t.Fatalf("status %+v after %d requests", status, len(*secrets))
	}
}

func TestHubURL(t *testing.T) {
	t.Setenv("LOCKHAVEN_STATE_DIR", t.TempDir())
	if HubURL() != "" {
		t.Fatal("no address was saved")
	}
	if _, err := saveHubURL("ftp://hub.example"); err == nil {
		t.Fatal("ftp was accepted")
	}
	if _, err := saveHubURL("https://hub.example/"); err != nil {
		t.Fatal(err)
	}
	if got := HubURL(); got != "https://hub.example" {
		t.Fatal(got)
	}
}

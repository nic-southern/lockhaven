package agent

import (
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/service"
)

func Install(opts BindOptions) (string, string, error) {
	path, _, err := AttachOrEnroll(opts)
	if err != nil && opts.Token == "" && opts.BaseURL != "" {
		// Without a token the service asks to join and shows a code.
		path, err = saveHubURL(opts.BaseURL)
	}
	if err != nil {
		return "", "", err
	}
	unit, err := service.Install()
	if err != nil {
		return path, "", err
	}
	return path, unit, nil
}

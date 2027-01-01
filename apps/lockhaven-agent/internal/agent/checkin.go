package agent

import (
	"strconv"

	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/collect"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/commands"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/config"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/hub"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/screen"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/sshcert"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/version"
)

type CheckInResult struct {
	Accepted int
	Refused  int
}

func toHubResults(rows []config.CommandResult) []hub.CommandResult {
	out := make([]hub.CommandResult, 0, len(rows))
	for _, row := range rows {
		out = append(out, hub.CommandResult{ID: row.ID, Status: row.Status, Detail: row.Detail})
	}
	return out
}

func fromCommandResults(rows []commands.Result) []config.CommandResult {
	out := make([]config.CommandResult, 0, len(rows))
	for _, row := range rows {
		out = append(out, config.CommandResult{ID: row.ID, Status: row.Status, Detail: row.Detail})
	}
	return out
}

// titlesPayload keeps the `titles` key out of the request when no watch list
// exists. A typed-nil *collect.Titles stored in an `any` field is not empty
// to encoding/json, so it would otherwise serialize as `"titles": null`.
func titlesPayload(titles *collect.Titles) any {
	if titles == nil {
		return nil
	}
	return titles
}

func CheckIn(state *config.State) (CheckInResult, error) {
	if state == nil {
		loaded, _, err := config.Load()
		if err != nil {
			return CheckInResult{}, err
		}
		state = loaded
	}
	host := collect.Host()
	vpn := collect.CollectVPN(state.TunnelName, state.VpnIPv4)
	services := collect.CollectServices(host.OSFamily)
	metrics := collect.CollectMetrics(state.TunnelName)
	packages := collect.CollectPackages()
	titles := collect.CollectTitles()
	moduleReports := collect.CollectModules(state.AssignedModules)

	client := hub.New(state.BaseURL)
	req := hub.CheckInRequest{
		DeviceID:       state.DeviceID,
		CheckInSecret:  state.CheckInSecret,
		AgentVersion:   version.Version,
		Hostname:       state.Hostname,
		OSFamily:       host.OSFamily,
		OSVersion:      host.OSVersion,
		Architecture:   host.Architecture,
		Manufacturer:   host.Manufacturer,
		Model:          host.Model,
		VPN:            vpn,
		Services:       services,
		Metrics:        metrics,
		Packages:       packages,
		Titles:         titlesPayload(titles),
		Modules:        moduleReports,
		CommandResults: toHubResults(state.PendingCommandResults),
	}
	// Only upload a real chassis serial; omit placeholders and empty values.
	if serial := collect.HardwareSerial(); serial != "" {
		req.SerialNumber = serial
	}
	if ssh := state.SSHCertificates; ssh != nil && ssh.Status != "" {
		req.SSHCertificates = &hub.SSHCertificateReport{
			Status: ssh.Status, Detail: ssh.Detail, Screen: screenReport(state),
		}
	}
	response, err := client.CheckIn(req)
	if err != nil {
		return CheckInResult{}, err
	}

	accepted, refused := commands.ResolveAll(response.Commands)
	results := append([]commands.Result{}, refused...)
	var later []commands.Command
	rt := commands.DefaultRuntime()
	rt.Update = &commands.UpdateOffer{
		BaseURL:      state.BaseURL,
		DownloadURL:  response.DownloadURL,
		SHA256:       response.SHA256,
		Version:      response.DesiredAgentVersion,
		Signature:    response.ReleaseSignature,
		DeferRestart: true,
	}
	rt.Services = servicesFromHub(response.AssignedServices)
	restartAfterUpdate := false
	for _, command := range accepted {
		if command.Kind == "reboot" || command.Kind == "restart" || commands.DeferOwnServiceRestart(command, rt) {
			later = append(later, command)
			results = append(results, commands.Result{ID: command.ID, Status: "succeeded"})
			continue
		}
		result := commands.Execute(command, rt)
		results = append(results, result)
		if command.Kind == "update" && result.Status == "succeeded" {
			restartAfterUpdate = true
		}
	}

	next := *state
	next.PendingCommandResults = fromCommandResults(results)
	next.AssignedModules = assignedModulesFromHub(response.Modules)
	if _, err := config.Save(next); err != nil {
		return CheckInResult{}, err
	}

	// After an update the new agent picks this up on its first check-in.
	if response.SSHCertificates != nil && host.OSFamily == "linux" && !restartAfterUpdate {
		next.SSHCertificates = applySSHCertificates(client, *state, *response.SSHCertificates)
		// The screen leaves the network only while SSH can reach it. The
		// sharing service reads this and switches by itself.
		next.ScreenLocal = response.SSHCertificates.Screen == "local" &&
			next.SSHCertificates != nil && next.SSHCertificates.Screen
		if _, err := config.Save(next); err != nil {
			return CheckInResult{}, err
		}
	}

	if restartAfterUpdate {
		spec := commands.RestartSpec(rt.GOOS)
		_ = rt.SpawnDetached(spec.File, spec.Args)
	}
	for _, command := range later {
		_ = commands.Execute(command, rt)
	}

	return CheckInResult{Accepted: len(accepted), Refused: len(refused)}, nil
}

func applySSHCertificates(client *hub.Client, state config.State, settings hub.SSHCertificateSettings) *sshcert.State {
	manager := sshcert.NewManager(state.DeviceID, func(publicKey string) (string, error) {
		return client.SSHTestCertificate(state.DeviceID, state.CheckInSecret, publicKey)
	})
	return manager.Apply(sshcert.Settings{
		Enabled:     settings.Enabled,
		TrustedKeys: settings.TrustedKeys,
		LoginUsers:  settings.LoginUsers,
		Screen:      settings.Screen == "tunnel" || settings.Screen == "local",
	}, state.SSHCertificates)
}

func screenReport(state *config.State) *hub.ScreenReport {
	ssh := state.SSHCertificates
	if ssh == nil || !ssh.Screen {
		return nil
	}
	port, err := strconv.Atoi(ssh.Port)
	if err != nil {
		return nil
	}
	localOnly := screen.LocalOnly()
	return &hub.ScreenReport{
		Port: port, HostKeys: ssh.HostKeys, LocalOnly: localOnly,
		NoPassword: localOnly && state.ScreenLocal && screen.NeedsNoPassword(),
	}
}

// AcceptNewSSHKeys lets the next check-in replace the signing keys this device
// trusts for SSH logins.
func AcceptNewSSHKeys() error {
	state, _, err := config.Load()
	if err != nil {
		return err
	}
	if state.SSHCertificates == nil {
		state.SSHCertificates = &sshcert.State{}
	}
	state.SSHCertificates.AcceptNewKeys = true
	_, err = config.Save(*state)
	return err
}

func servicesFromHub(rows []hub.AssignedService) []commands.ServiceAllow {
	out := make([]commands.ServiceAllow, 0, len(rows))
	for _, row := range rows {
		if row.Name == "" || row.Target == "" {
			continue
		}
		out = append(out, commands.ServiceAllow{Name: row.Name, Target: row.Target})
	}
	return out
}

func assignedModulesFromHub(rows []hub.ModuleDefinition) []config.AssignedModule {
	out := make([]config.AssignedModule, 0, len(rows))
	for _, row := range rows {
		if row.ID == "" || row.Kind != "observations" {
			continue
		}
		module := config.AssignedModule{
			ID:   row.ID,
			Kind: row.Kind,
			Name: row.Name,
		}
		for _, collector := range row.Collectors {
			module.Collectors = append(module.Collectors, config.AssignedCollector{
				ID:      collector.ID,
				Type:    collector.Type,
				Process: collector.Process,
				Path:    collector.Path,
			})
		}
		if len(module.Collectors) == 0 {
			continue
		}
		out = append(out, module)
	}
	return out
}

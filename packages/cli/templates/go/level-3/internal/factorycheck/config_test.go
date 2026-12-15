package factorycheck

import (
	"encoding/json"
	"os"
	"testing"
)

// {{citation}}TestPreset checks the project's factory configuration.
func TestPreset(t *testing.T) {
	data, err := os.ReadFile("../../factory.config.json")
	if err != nil {
		t.Fatal(err)
	}
	var config struct {
		Preset string `json:"preset"`
	}
	if err := json.Unmarshal(data, &config); err != nil {
		t.Fatal(err)
	}
	if config.Preset != "go" {
		t.Errorf("expected go preset, got %q", config.Preset)
	}
}
